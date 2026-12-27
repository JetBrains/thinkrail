export const DEFAULT_PORT = 24242;
export const DEFAULT_HOST = "127.0.0.1";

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

const SUBCOMMANDS = ["update", "uninstall"] as const;

export type Subcommand = (typeof SUBCOMMANDS)[number];

export function parseSubcommand(argv: readonly string[]): Subcommand | undefined {
	return SUBCOMMANDS.find((name) => name === argv[0]);
}

export const USAGE = `Usage: thinkrail [options] [project-dir]
       thinkrail update [--channel stable|nightly] [--version X.Y.Z|X.Y.Z-nightly.N|latest]
       thinkrail uninstall [--remove-data|--keep-data] [-y]

Boots the ThinkRail engine host in-process and opens the browser to the app.
The \`update\` subcommand re-downloads + installs the latest build for your channel;
\`uninstall\` removes ThinkRail from this machine (your app state, ~/.thinkrail or
THINKRAIL_DATA_DIR, is kept unless you ask for it to go). Both take \`--help\`.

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

function readFlagValue(arg: string, next: string | undefined): { value: string; consumed: number } {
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
