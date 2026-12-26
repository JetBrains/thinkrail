import { isIP } from "node:net";
import {
	GATEWAY_CONTAINER_ENGINES,
	GATEWAY_SPAWNER_KINDS,
	type GatewayContainerEngine,
	type GatewaySpawnerKind,
	type GatewaySpawnerSetting,
} from "@thinkrail/contracts";
import { isLoopbackUrl } from "@thinkrail/shared/loopback";

export const DEFAULT_PORT = 24242;
export const DEFAULT_HOST = "127.0.0.1";
export const HTTPS_PORT = 443;
/** Answers the certificate check of a public host, relay or gateway, so nothing else can use it there. */
export const CHALLENGE_PORT = 80;

export interface CliOptions {
	port: number;
	host: string;
	open: boolean;
	noAnalytics: boolean;
	verbose: boolean;
	staticDir: string | undefined;
	projectDir: string | undefined;
	help: boolean;
	version: boolean;
}

export type ParseEnv = Record<string, string | undefined>;

const SUBCOMMANDS = [
	"update",
	"uninstall",
	"serve",
	"claim-link",
	"relay",
	"relay-token",
	"gateway",
	"attach",
] as const;

export type Subcommand = (typeof SUBCOMMANDS)[number];

export function parseSubcommand(argv: readonly string[]): Subcommand | undefined {
	return SUBCOMMANDS.find((name) => name === argv[0]);
}

/** Whether this command line boots the host, so the compiled entry stages its assets first. */
export function bootsHost(argv: readonly string[]): boolean {
	const subcommand = parseSubcommand(argv);
	if (subcommand === "serve") return !argv.includes("--install");
	return subcommand === undefined || subcommand === "gateway";
}

export const USAGE = `Usage: thinkrail [options] [project-dir]
       thinkrail serve [--public [--ip <address>] [--domain <name>] | --behind-proxy [--domain <name>]]
                       [--port <n>] [--socket <path>] [--relay] [--relay-url <url> [--relay-token <t>]]
                       [--install]
       thinkrail gateway [--public [--ip <address>] [--domain <name>] | --behind-proxy [--domain <name>]]
                         [--port <n>] [--host-ports <a>-<b>] [--llm-port <n>] [--binary <path>]
       thinkrail claim-link [--url <origin>]
       thinkrail relay [--ip <address>] [--domain <name>] [--port <n>] [--host-ports <a>-<b>]
       thinkrail relay-token
       thinkrail attach [<host> | --pair <link> | --url <origin>]
       thinkrail update [--channel stable|nightly] [--version X.Y.Z|X.Y.Z-nightly.N|latest]
       thinkrail uninstall [--remove-data|--keep-data] [-y]

Boots the ThinkRail engine host in-process and opens the browser to the app.
\`serve\` runs a headless host for other devices to reach; \`claim-link\` prints a new
link that claims it, or adds a device for its owner. \`relay\` runs a relay on your own server, through which a host
behind NAT is reachable; \`relay-token\` mints another token to pair a host with it;
\`gateway\` runs a team server that starts one host per person; \`attach\` drives a host's
chats from this terminal. The \`update\` subcommand re-downloads + installs the latest build
for your channel; \`uninstall\` removes ThinkRail from this machine (your app state,
~/.thinkrail or THINKRAIL_DATA_DIR, is kept unless you ask for it to go). Each takes \`--help\`.

Options:
  --port <n>     Listen port (default ${DEFAULT_PORT}; falls back to a free port if taken).
  --host <h>     Bind host (default ${DEFAULT_HOST}).
  --no-open      Don't open the browser (e.g. headless / remote host).
  --no-analytics Disable additional usage analytics this run.
                 The saved sharing preference lives in Settings → Privacy.
  --verbose      Debug-level logging (terminal + the rotated log files under
                 logs/ in the app state dir).
  -v, --version  Print the version and exit.
  -h, --help     Show this help.

Arguments:
  project-dir    A git repo to open as a project on launch (optional).

Env:
  THINKRAIL_PORT / THINKRAIL_HOST   Defaults for --port / --host.
  THINKRAIL_ALLOWED_HOSTS              Extra host names the app may be opened by, comma-separated
                                       (e.g. box.lan,.example.com; a leading dot adds subdomains).
                                       Loopback, IP addresses, the --host name and *.ts.net always
                                       work (read by the host).
  THINKRAIL_STATIC_DIR                 Override the built web app served by the host.
  THINKRAIL_DATA_DIR                   App state dir: projects, worktrees, logs, themes, fonts,
                                       locales (default ~/.thinkrail; read by the host).
  THINKRAIL_NO_ANALYTICS               Same as --no-analytics (any non-empty value; read by the host).
  THINKRAIL_LOG_LEVEL                  Log level: debug|info|warn|error (default info; read by the host).`;

const IPV4_LOOPBACK_BINDS: ReadonlySet<string> = new Set(["127.0.0.1", "0.0.0.0", "::"]);

/** The origin the launcher opens and prints: `127.0.0.1` whenever the bind serves it, never `localhost`. */
export function openOrigin(host: string, port: number): string {
	if (IPV4_LOOPBACK_BINDS.has(host)) return `http://127.0.0.1:${port}`;
	return host.includes(":") ? `http://[${host}]:${port}` : `http://${host}:${port}`;
}

export function readFlagValue(
	arg: string,
	next: string | undefined,
): { value: string; consumed: number } {
	const eq = arg.indexOf("=");
	if (eq !== -1) return { value: arg.slice(eq + 1), consumed: 1 };
	if (next === undefined) throw new Error(`Missing value for ${arg}`);
	return { value: next, consumed: 2 };
}

function parsePort(value: string): number | undefined {
	if (!/^\d+$/.test(value)) return undefined;
	const n = Number(value);
	return n <= 65535 ? n : undefined;
}

export function parseArgs(argv: readonly string[], env: ParseEnv = {}): CliOptions {
	let port: number | undefined;
	let host: string | undefined;
	let open = true;
	let noAnalytics = false;
	let verbose = false;
	let help = false;
	let version = false;
	let projectDir: string | undefined;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		if (arg === "--no-open") {
			open = false;
		} else if (arg === "--no-analytics") {
			noAnalytics = true;
		} else if (arg === "--verbose") {
			verbose = true;
		} else if (arg === "-h" || arg === "--help") {
			help = true;
		} else if (arg === "-v" || arg === "--version") {
			version = true;
		} else if (arg === "--port" || arg.startsWith("--port=")) {
			const { value, consumed } = readFlagValue(arg, argv[i + 1]);
			const parsed = parsePort(value);
			if (parsed === undefined) throw new Error(`Invalid --port: ${value}`);
			port = parsed;
			i += consumed - 1;
		} else if (arg === "--host" || arg.startsWith("--host=")) {
			const { value, consumed } = readFlagValue(arg, argv[i + 1]);
			if (value.trim() === "") throw new Error("Invalid --host: value is empty");
			host = value;
			i += consumed - 1;
		} else if (arg.startsWith("-")) {
			throw new Error(`Unknown option: ${arg}`);
		} else if (projectDir === undefined) {
			projectDir = arg;
		} else {
			throw new Error(`Unexpected argument: ${arg}`);
		}
	}

	const envPort = env.THINKRAIL_PORT === undefined ? undefined : parsePort(env.THINKRAIL_PORT);
	const resolvedPort = port ?? envPort ?? DEFAULT_PORT;
	const envHost = env.THINKRAIL_HOST?.trim() ? env.THINKRAIL_HOST : undefined;

	return {
		port: resolvedPort,
		host: host ?? envHost ?? DEFAULT_HOST,
		open,
		noAnalytics,
		verbose,
		staticDir: env.THINKRAIL_STATIC_DIR,
		projectDir,
		help,
		version,
	};
}

export type ServeMode = "local" | "public" | "proxy";

export interface ServeIdentifier {
	type: "ip" | "dns";
	value: string;
}

/** One port per host a relay pairs, for its browsers. */
export interface PortRange {
	first: number;
	last: number;
}

export interface ServeOptions {
	mode: ServeMode;
	port: number;
	/** `--ip` / `--domain`, in order; with `--public` and none given, the detected public IP is used. */
	identifiers: ServeIdentifier[];
	socket: string | undefined;
	/** A gateway-spawned host: the file naming its person and the key its gateway signs with. */
	gatewaySecretFile: string | undefined;
	/** `--relay`: also serve the relay role on these ports. */
	relay: { port: number; hostPorts: PortRange } | undefined;
	/** `--relay-url`: keep a link to this relay, pairing with `relayToken` the first time. */
	relayUrl: string | undefined;
	relayToken: string | undefined;
	install: boolean;
	/** `--service`, which `--install` writes: a service manager starts this host again when it ends. */
	service: boolean;
	noAnalytics: boolean;
	verbose: boolean;
	help: boolean;
}

/** \`thinkrail relay\`'s ports by default. */
export const RELAY_HOST_PORTS: PortRange = { first: 8443, last: 8542 };
/** \`serve --public --relay\` keeps 443 for the host itself. */
export const SERVE_RELAY_PORT = 8443;
export const SERVE_RELAY_HOST_PORTS: PortRange = { first: 8444, last: 8543 };

export const SERVE_USAGE = `Usage: thinkrail serve [options]

Runs a headless ThinkRail host that never opens a browser. It prints the host's
fingerprint, its public URLs and, while nobody owns it yet, a claim link and QR
code: open it on the device that will own the host.

Options:
  --public           Listen on 443 with a Let's Encrypt certificate, plus 80 for
                     its challenge and a redirect to https.
  --ip <address>     The public IP address to certify (with --public; repeatable).
                     Default: this machine's public address, when it has one.
  --domain <name>    A domain name pointing at this machine (with --public, certified;
                     with --behind-proxy, the origin your proxy serves). Repeatable.
  --behind-proxy     Listen on 127.0.0.1 only, behind your own reverse proxy, and trust
                     its X-Forwarded-Proto / -Host / -For headers.
  --port <n>         Listen port (default ${HTTPS_PORT} with --public, else ${DEFAULT_PORT}).
  --socket <path>    Also listen on a unix socket, created 0600.
  --relay            With --public, also relay for your hosts behind NAT, on
                     --relay-port (default ${SERVE_RELAY_PORT}) and one port per host from
                     --relay-host-ports (default ${SERVE_RELAY_HOST_PORTS.first}-${SERVE_RELAY_HOST_PORTS.last}).
  --relay-url <url>  Stay reachable through your relay (the wss://… URL \`thinkrail relay\`
                     printed); browsers and your devices reach this host through it.
  --relay-token <t>  The relay's one-time pairing token, needed the first time.
  --gateway-secret-file <path>
                     Run as a team gateway's host: trust the principal it signs with
                     this file's key, on the unix socket only (needs --socket).
  --install          Install a user service (systemd on Linux, launchd on macOS)
                     that runs \`thinkrail serve\` with the same options.
  --service          Set by --install: a service manager starts this host again when
                     it ends, so an update may restart it, and with --public it
                     waits for its first certificate.
  --no-analytics     Disable additional usage analytics this run.
  --verbose          Debug-level logging.
  -h, --help         Show this help.

Without --public or --behind-proxy the host listens on 127.0.0.1 (reach it through
an SSH tunnel). Behind a proxy without --domain, list the name it serves in
THINKRAIL_ALLOWED_HOSTS.

Env:
  THINKRAIL_ACME_DIRECTORY   ACME directory URL (default Let's Encrypt; e.g. its staging).`;

export const CLAIM_LINK_USAGE = `Usage: thinkrail claim-link [--url <origin>]

Asks the \`thinkrail serve\` running on this data dir for a new link and prints it with
a QR code. The link works once, for 10 minutes. While nobody owns the host, it makes
your device the owner's; after that, it adds one more device for the owner, so an
owner who lost their browser gets back in. Run it on the host itself.

On a team server, run it as root while \`thinkrail gateway\` runs, with the gateway's
data dir: the link then makes your device the admin's, or adds one more for the admin.

Options:
  --url <origin>   The host to ask, on this computer only (default: the running
                   \`thinkrail gateway\`, else the running \`thinkrail serve\`).
  -h, --help       Show this help.`;

export const RELAY_USAGE = `Usage: thinkrail relay [options]

Runs a relay on a server you own, through which your hosts behind NAT are
reachable: a host keeps a link to it, your installed clients reach the host
through it end to end, and browsers open the host at its own relay port, served
over https with a Let's Encrypt certificate. It prints the relay URL, its
fingerprint and a one-time pairing token; pass both to \`thinkrail serve --relay-url
<url> --relay-token <token>\` on the host, or paste them in its Settings → People &
devices → Remote access.

Options:
  --ip <address>          The public IP address to certify (repeatable).
                          Default: this machine's public address, when it has one.
  --domain <name>         A domain name pointing at this machine (repeatable).
  --port <n>              Port for hosts' links and installed clients (default ${HTTPS_PORT}).
  --host-ports <a>-<b>    One port per paired host, for its browsers
                          (default ${RELAY_HOST_PORTS.first}-${RELAY_HOST_PORTS.last}).
  --install               Install a user service that runs this relay with these
                          options (systemd on Linux, launchd on macOS) and start it.
  --service               Set by --install: a service manager starts this relay again
                          when it ends, so it waits for its first certificate.
  --verbose               Debug-level logging.
  -h, --help              Show this help.

Port 80 answers the certificate's challenge.

Env:
  THINKRAIL_ACME_DIRECTORY   ACME directory URL (default Let's Encrypt; e.g. its staging).`;

export const RELAY_TOKEN_USAGE = `Usage: thinkrail relay-token

Mints a new one-time token for pairing a host with the relay running on this data dir
(the last one stops working). It works for an hour.`;

export interface RelayOptions {
	port: number;
	hostPorts: PortRange;
	identifiers: ServeIdentifier[];
	install: boolean;
	/** `--service`, which `--install` writes: a service manager starts this relay again when it ends. */
	service: boolean;
	verbose: boolean;
	help: boolean;
}

function parsePortRange(flag: string, raw: string): PortRange {
	const match = /^(\d+)-(\d+)$/.exec(raw);
	const first = match?.[1] === undefined ? undefined : parsePort(match[1]);
	const last = match?.[2] === undefined ? undefined : parsePort(match[2]);
	if (first === undefined || last === undefined || first === 0 || last < first) {
		throw new Error(`Invalid ${flag}: ${raw} (expected <first>-<last>)`);
	}
	return { first, last };
}

/** A relay URL's shape (ws/wss/http/https with the relay key in its fragment); the host checks the rest. */
function relayUrlOf(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid --relay-url: ${raw}`);
	}
	if (!["wss:", "ws:", "https:", "http:"].includes(url.protocol) || url.hash.length < 2) {
		throw new Error(`Invalid --relay-url: ${raw} (expected the wss://…#… URL the relay printed)`);
	}
	return raw;
}

/** Refuses the ports a public listener cannot be reached at under its advertised https URL. */
function checkPublicPort(flag: string, port: number | undefined): void {
	if (port === 0 || port === CHALLENGE_PORT) {
		throw new Error(
			`Invalid ${flag}: ${port}. A public port must be fixed, and ${CHALLENGE_PORT} answers the certificate check; choose another.`,
		);
	}
}

const DOMAIN =
	/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function parseServeArgs(argv: readonly string[]): ServeOptions {
	let publicMode = false;
	let behindProxy = false;
	let port: number | undefined;
	let socket: string | undefined;
	let gatewaySecretFile: string | undefined;
	let install = false;
	let service = false;
	let noAnalytics = false;
	let verbose = false;
	let help = false;
	let relay = false;
	let relayPort: number | undefined;
	let relayHostPorts: PortRange | undefined;
	let relayUrl: string | undefined;
	let relayToken: string | undefined;
	const identifiers: ServeIdentifier[] = [];

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		const value = (): string => {
			const read = readFlagValue(arg, argv[i + 1]);
			i += read.consumed - 1;
			return read.value;
		};
		if (arg === "--public") publicMode = true;
		else if (arg === "--relay") relay = true;
		else if (arg === "--relay-port" || arg.startsWith("--relay-port=")) {
			const raw = value();
			relayPort = parsePort(raw);
			if (relayPort === undefined) throw new Error(`Invalid --relay-port: ${raw}`);
		} else if (arg === "--relay-host-ports" || arg.startsWith("--relay-host-ports=")) {
			relayHostPorts = parsePortRange("--relay-host-ports", value());
		} else if (arg === "--relay-url" || arg.startsWith("--relay-url=")) {
			relayUrl = relayUrlOf(value());
		} else if (arg === "--relay-token" || arg.startsWith("--relay-token=")) {
			relayToken = value();
			if (relayToken.trim() === "") throw new Error("Invalid --relay-token: value is empty");
		} else if (arg === "--behind-proxy") behindProxy = true;
		else if (arg === "--install") install = true;
		else if (arg === "--service") service = true;
		else if (arg === "--no-analytics") noAnalytics = true;
		else if (arg === "--verbose") verbose = true;
		else if (arg === "-h" || arg === "--help") help = true;
		else if (arg === "--port" || arg.startsWith("--port=")) {
			const raw = value();
			port = parsePort(raw);
			if (port === undefined) throw new Error(`Invalid --port: ${raw}`);
		} else if (arg === "--ip" || arg.startsWith("--ip=")) {
			const raw = value();
			if (isIP(raw) === 0) throw new Error(`Invalid --ip: ${raw}`);
			identifiers.push({ type: "ip", value: raw });
		} else if (arg === "--domain" || arg.startsWith("--domain=")) {
			const raw = value();
			if (!DOMAIN.test(raw)) throw new Error(`Invalid --domain: ${raw}`);
			identifiers.push({ type: "dns", value: raw.toLowerCase() });
		} else if (arg === "--socket" || arg.startsWith("--socket=")) {
			socket = value();
			if (socket.trim() === "") throw new Error("Invalid --socket: value is empty");
		} else if (arg === "--gateway-secret-file" || arg.startsWith("--gateway-secret-file=")) {
			gatewaySecretFile = value();
			if (gatewaySecretFile.trim() === "") {
				throw new Error("Invalid --gateway-secret-file: value is empty");
			}
		} else throw new Error(`Unknown option: ${arg}`);
	}
	if (gatewaySecretFile !== undefined && socket === undefined) {
		throw new Error("--gateway-secret-file needs --socket");
	}

	if (publicMode && behindProxy) throw new Error("--public and --behind-proxy exclude each other");
	if (!publicMode && identifiers.some((identifier) => identifier.type === "ip")) {
		throw new Error("--ip needs --public");
	}
	if (!publicMode && !behindProxy && identifiers.length > 0) {
		throw new Error("--domain needs --public or --behind-proxy");
	}
	if (publicMode) {
		checkPublicPort("--port", port);
		checkPublicPort("--relay-port", relayPort);
	}
	if (relay && !publicMode)
		throw new Error("--relay needs --public: browsers reach the relay over https");
	if (!relay && (relayPort !== undefined || relayHostPorts !== undefined)) {
		throw new Error("--relay-port and --relay-host-ports need --relay");
	}
	if (relayToken !== undefined && relayUrl === undefined) {
		throw new Error("--relay-token needs --relay-url");
	}
	const mode: ServeMode = publicMode ? "public" : behindProxy ? "proxy" : "local";
	return {
		mode,
		port: port ?? (mode === "public" ? HTTPS_PORT : DEFAULT_PORT),
		identifiers,
		socket,
		gatewaySecretFile,
		relay: relay
			? {
					port: relayPort ?? SERVE_RELAY_PORT,
					hostPorts: relayHostPorts ?? SERVE_RELAY_HOST_PORTS,
				}
			: undefined,
		relayUrl,
		relayToken,
		install,
		service,
		noAnalytics,
		verbose,
		help,
	};
}

/** The `https://` origin of each identifier; the default port is left out. */
export function publicUrlsOf(identifiers: readonly ServeIdentifier[], port: number): string[] {
	const suffix = port === HTTPS_PORT ? "" : `:${port}`;
	return identifiers.map(
		({ type, value }) =>
			`https://${type === "ip" && value.includes(":") ? `[${value}]` : value}${suffix}`,
	);
}

/** The same options as a command line, for a service that runs them. */
export function serveArgv(options: ServeOptions, socketPath: string | undefined): string[] {
	const flag = (identifier: ServeIdentifier): string[] =>
		identifier.type === "ip" ? ["--ip", identifier.value] : ["--domain", identifier.value];
	return [
		"serve",
		...(options.mode === "public"
			? ["--public"]
			: options.mode === "proxy"
				? ["--behind-proxy"]
				: []),
		...options.identifiers.flatMap(flag),
		"--port",
		String(options.port),
		...(socketPath ? ["--socket", socketPath] : []),
		...(options.relay
			? [
					"--relay",
					"--relay-port",
					String(options.relay.port),
					"--relay-host-ports",
					`${options.relay.hostPorts.first}-${options.relay.hostPorts.last}`,
				]
			: []),
		...(options.relayUrl ? ["--relay-url", options.relayUrl] : []),
		...(options.relayToken ? ["--relay-token", options.relayToken] : []),
		...(options.gatewaySecretFile ? ["--gateway-secret-file", options.gatewaySecretFile] : []),
		"--service",
		...(options.noAnalytics ? ["--no-analytics"] : []),
		...(options.verbose ? ["--verbose"] : []),
	];
}

export const DEFAULT_GATEWAY_PORT = 24240;
const SERVE_ONLY_FLAGS = [
	"--socket",
	"--install",
	"--service",
	"--no-analytics",
	"--gateway-secret-file",
	"--relay",
	"--relay-port",
	"--relay-host-ports",
	"--relay-url",
	"--relay-token",
];
export const DEFAULT_LLM_PORT = 24241;
/** One port per person, for their host's own origin on the gateway's name. */
export const DEFAULT_GATEWAY_HOST_PORTS = { first: 8443, last: 8942 } as const;

export interface GatewayCliOptions {
	mode: ServeMode;
	port: number;
	identifiers: ServeIdentifier[];
	hostPorts: { first: number; last: number };
	llmPort: number;
	/** The thinkrail executable each person's host runs; the running binary when compiled. */
	binary: string | undefined;
	/** `--spawner …`: the Spawner setting to keep and use; absent, the stored one. */
	spawner: GatewaySpawnerSetting | undefined;
	verbose: boolean;
	help: boolean;
}

export const GATEWAY_USAGE = `Usage: thinkrail gateway [options]

Runs a team server: people sign in to it, each gets their own ThinkRail host under
their own OS user, and admin-shared provider keys stay on the gateway. It prints a
claim link while nobody administers it; the claimer becomes its admin. An admin who
lost their browser gets back in with \`thinkrail claim-link\`, run as root on the
server. Runs as root on Linux with systemd.

Options:
  --public           Listen on 443 with a Let's Encrypt certificate, plus 80 for
                     its challenge and a redirect to https.
  --ip <address>     The public IP address to certify (with --public; repeatable).
  --domain <name>    A domain name pointing at this machine (with --public, certified;
                     with --behind-proxy, the origin your proxy serves). Repeatable.
  --behind-proxy     Listen on 127.0.0.1 only, behind your own reverse proxy.
  --port <n>         Listen port (default ${HTTPS_PORT} with --public, else ${DEFAULT_GATEWAY_PORT}).
  --host-ports <a>-<b>
                     One port per person, their host's own origin, kept for good
                     (default ${DEFAULT_GATEWAY_HOST_PORTS.first}-${DEFAULT_GATEWAY_HOST_PORTS.last}). Behind a proxy, forward each as itself.
  --llm-port <n>     Loopback port of the model proxy people's hosts call (default ${DEFAULT_LLM_PORT}).
  --binary <path>    The thinkrail executable people's hosts run (default: this binary).
                     Every user of this machine must be able to run it, so install it
                     outside your home, such as with --prefix /opt/thinkrail.
  --spawner <kind>   How people's hosts run, kept for later starts: os-user (each
                     under their own Linux user) or container (each in their own
                     Docker or Podman container). Default: the stored setting, else os-user.
                     Running hosts keep theirs until restarted.
  --container-engine <docker|podman>
                     With --spawner container (default docker).
  --container-image <ref>
                     With --spawner container: the host image at this release.
  --container-network <name>
                     With --spawner container: the network to join (default the engine's own).
  --verbose          Debug-level logging.
  -h, --help         Show this help.`;

const isEngine = (value: string): value is GatewayContainerEngine =>
	(GATEWAY_CONTAINER_ENGINES as readonly string[]).includes(value);
const isSpawner = (value: string): value is GatewaySpawnerKind =>
	(GATEWAY_SPAWNER_KINDS as readonly string[]).includes(value);

function spawnerSettingOf(
	kind: GatewaySpawnerKind | undefined,
	container: { engine?: GatewayContainerEngine; image?: string; network?: string },
): GatewaySpawnerSetting | undefined {
	const given = Object.keys(container).length > 0;
	if (kind !== "container") {
		if (given) {
			throw new Error(
				"--container-engine, --container-image and --container-network need --spawner container",
			);
		}
		return kind ? { kind } : undefined;
	}
	if (!container.image) throw new Error("--spawner container needs --container-image <ref>");
	return {
		kind,
		engine: container.engine ?? "docker",
		image: container.image,
		...(container.network ? { network: container.network } : {}),
	};
}

export function parseGatewayArgs(argv: readonly string[]): GatewayCliOptions {
	let llmPort = DEFAULT_LLM_PORT;
	let hostPorts: { first: number; last: number } = { ...DEFAULT_GATEWAY_HOST_PORTS };
	let binary: string | undefined;
	let spawner: GatewaySpawnerKind | undefined;
	const container: { engine?: GatewayContainerEngine; image?: string; network?: string } = {};
	let portGiven = false;
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		const value = (): string => {
			const read = readFlagValue(arg, argv[i + 1]);
			i += read.consumed - 1;
			return read.value;
		};
		if (arg === "--llm-port" || arg.startsWith("--llm-port=")) {
			const raw = value();
			const parsed = parsePort(raw);
			if (parsed === undefined) throw new Error(`Invalid --llm-port: ${raw}`);
			llmPort = parsed;
		} else if (arg === "--host-ports" || arg.startsWith("--host-ports=")) {
			hostPorts = parsePortRange("--host-ports", value());
		} else if (arg === "--binary" || arg.startsWith("--binary=")) {
			binary = value();
			if (!binary.startsWith("/")) throw new Error("Invalid --binary: it must be an absolute path");
		} else if (arg === "--spawner" || arg.startsWith("--spawner=")) {
			const raw = value();
			if (!isSpawner(raw))
				throw new Error(`Invalid --spawner: ${raw} (expected os-user or container)`);
			spawner = raw;
		} else if (arg === "--container-engine" || arg.startsWith("--container-engine=")) {
			const raw = value();
			if (!isEngine(raw)) {
				throw new Error(`Invalid --container-engine: ${raw} (expected docker or podman)`);
			}
			container.engine = raw;
		} else if (arg === "--container-image" || arg.startsWith("--container-image=")) {
			container.image = value();
			if (container.image.trim() === "")
				throw new Error("Invalid --container-image: value is empty");
		} else if (arg === "--container-network" || arg.startsWith("--container-network=")) {
			container.network = value();
			if (container.network.trim() === "") {
				throw new Error("Invalid --container-network: value is empty");
			}
		} else if (SERVE_ONLY_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))) {
			throw new Error(`Unknown option: ${arg}`);
		} else {
			if (arg === "--port" || arg.startsWith("--port=")) portGiven = true;
			rest.push(arg);
		}
	}
	const listen = parseServeArgs(rest);
	const port = portGiven || listen.mode === "public" ? listen.port : DEFAULT_GATEWAY_PORT;
	if (port === 0) throw new Error("Invalid --port: 0 (a team server's links need a fixed port)");
	return {
		mode: listen.mode,
		port,
		identifiers: listen.identifiers,
		hostPorts,
		llmPort,
		binary,
		spawner: spawnerSettingOf(spawner, container),
		verbose: listen.verbose,
		help: listen.help,
	};
}

export function parseRelayArgs(argv: readonly string[]): RelayOptions {
	let port: number | undefined;
	let hostPorts: PortRange | undefined;
	let install = false;
	let service = false;
	let verbose = false;
	let help = false;
	const identifiers: ServeIdentifier[] = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		const value = (): string => {
			const read = readFlagValue(arg, argv[i + 1]);
			i += read.consumed - 1;
			return read.value;
		};
		if (arg === "--verbose") verbose = true;
		else if (arg === "--install") install = true;
		else if (arg === "--service") service = true;
		else if (arg === "-h" || arg === "--help") help = true;
		else if (arg === "--port" || arg.startsWith("--port=")) {
			const raw = value();
			port = parsePort(raw);
			if (port === undefined) throw new Error(`Invalid --port: ${raw}`);
		} else if (arg === "--host-ports" || arg.startsWith("--host-ports=")) {
			hostPorts = parsePortRange("--host-ports", value());
		} else if (arg === "--ip" || arg.startsWith("--ip=")) {
			const raw = value();
			if (isIP(raw) === 0) throw new Error(`Invalid --ip: ${raw}`);
			identifiers.push({ type: "ip", value: raw });
		} else if (arg === "--domain" || arg.startsWith("--domain=")) {
			const raw = value();
			if (!DOMAIN.test(raw)) throw new Error(`Invalid --domain: ${raw}`);
			identifiers.push({ type: "dns", value: raw.toLowerCase() });
		} else throw new Error(`Unknown option: ${arg}`);
	}
	checkPublicPort("--port", port);
	return {
		port: port ?? HTTPS_PORT,
		hostPorts: hostPorts ?? RELAY_HOST_PORTS,
		identifiers,
		install,
		service,
		verbose,
		help,
	};
}

/** The same relay options as a command line, for a service that runs them. */
export function relayArgv(options: RelayOptions): string[] {
	return [
		"relay",
		...options.identifiers.flatMap((identifier) =>
			identifier.type === "ip" ? ["--ip", identifier.value] : ["--domain", identifier.value],
		),
		"--port",
		String(options.port),
		"--host-ports",
		`${options.hostPorts.first}-${options.hostPorts.last}`,
		"--service",
		...(options.verbose ? ["--verbose"] : []),
	];
}

/** The `--url` a command signs in at with the owner token, which may only go to this machine. */
export function localOriginOf(raw: string, elsewhere: string): string {
	const url = URL.canParse(raw) ? new URL(raw) : null;
	if (url?.protocol !== "http:" && url?.protocol !== "https:") {
		throw new Error(`Invalid --url: ${raw}`);
	}
	if (!isLoopbackUrl(url)) {
		throw new Error(
			`Invalid --url: ${url.host} is not this computer. This command signs in with this computer's owner secret, so --url only takes a local address like http://127.0.0.1:${DEFAULT_PORT}. ${elsewhere}`,
		);
	}
	return url.origin;
}

export function parseClaimLinkArgs(argv: readonly string[]): {
	url: string | undefined;
	help: boolean;
} {
	let url: string | undefined;
	let help = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		if (arg === "-h" || arg === "--help") help = true;
		else if (arg === "--url" || arg.startsWith("--url=")) {
			const read = readFlagValue(arg, argv[i + 1]);
			i += read.consumed - 1;
			url = localOriginOf(read.value, "On another machine, run `thinkrail claim-link` there.");
		} else throw new Error(`Unknown option: ${arg}`);
	}
	return { url, help };
}
