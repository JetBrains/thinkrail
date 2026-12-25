import { readFileSync } from "node:fs";
import { isAbsolute, join, parse, sep } from "node:path";
import type { ChannelRelease } from "@thinkrail/contracts";
import { olderRelease } from "./release";

/** The one installer, run on a server without ThinkRail, pinned to the desktop's own release. */
export const INSTALL_SCRIPT_URL = "https://install.thinkrail.ai";
/** `thinkrail serve`'s default port; without `--public` it listens on the server's loopback only. */
const REMOTE_HOST_PORT = 24242;
/** Where install.sh puts the binary, relative to the SSH user's home (the remote command's working directory). */
const REMOTE_BINARY = ".local/bin/thinkrail";
/** What install.sh records about its last install, wherever that put the binary. */
const INSTALL_RECORD = `"$HOME/.config/thinkrail/install.json"`;

const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,254}$/;
const RELEASE_VERSION = /^\d+\.\d+\.\d+(-nightly\.\d+)?$/;
const MAX_INCLUDE_DEPTH = 4;

export interface SshResult {
	readonly code: number;
	readonly stdout: string;
	readonly stderr: string;
}

export interface SshProcess {
	readonly exited: Promise<number>;
	kill(): void;
}

/** Runs the system `ssh`: every call is an argv array, never a local shell string. */
export interface SshRunner {
	run(argv: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<SshResult>;
	spawn(argv: readonly string[]): SshProcess;
}

export type SshFailure = "ssh-failed" | "install-failed" | "update-needed";

export class SshBootstrapError extends Error {
	readonly code: SshFailure;

	constructor(code: SshFailure, message: string) {
		super(message);
		this.name = "SshBootstrapError";
		this.code = code;
	}
}

/** Whether `alias` can name an SSH host as one argv element: no option, pattern or whitespace. */
export function isSshAlias(alias: string): boolean {
	return ALIAS.test(alias);
}

/** The words of a config line's arguments: quotes removed, and everything from a `#` that starts a word dropped. */
function configWords(text: string): string[] {
	const words: string[] = [];
	for (const [, double, single, bare] of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
		if (bare?.startsWith("#")) break;
		words.push(double ?? single ?? bare ?? "");
	}
	return words;
}

function hostAliases(line: string): string[] | null {
	const match = /^\s*host(?:\s*=\s*|\s+)(.+)$/i.exec(line);
	if (!match?.[1]) return null;
	return configWords(match[1]).filter(
		(word) => word !== "" && !/[*?!]/.test(word) && isSshAlias(word),
	);
}

function includePatterns(line: string): string[] | null {
	const match = /^\s*include(?:\s*=\s*|\s+)(.+)$/i.exec(line);
	if (!match?.[1]) return null;
	return configWords(match[1]).filter((word) => word !== "");
}

/** The concrete `Host` aliases of `~/.ssh/config` and the files it includes, in order, without patterns. */
export function sshConfigHosts(
	home: string,
	read: (path: string) => string | null = readConfig,
	expand: (pattern: string) => string[] = expandInclude,
): string[] {
	const sshDir = join(home, ".ssh");
	const hosts: string[] = [];
	const visit = (path: string, depth: number) => {
		const text = read(path);
		if (text === null) return;
		for (const line of text.split(/\r?\n/)) {
			const aliases = hostAliases(line);
			if (aliases) {
				for (const alias of aliases) if (!hosts.includes(alias)) hosts.push(alias);
				continue;
			}
			const includes = includePatterns(line);
			if (!includes || depth >= MAX_INCLUDE_DEPTH) continue;
			for (const pattern of includes) {
				const absolute = pattern.startsWith("~/")
					? join(home, pattern.slice(2))
					: isAbsolute(pattern)
						? pattern
						: join(sshDir, pattern);
				for (const file of expand(absolute)) visit(file, depth + 1);
			}
		}
	};
	visit(join(sshDir, "config"), 0);
	return hosts;
}

function readConfig(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

function expandInclude(pattern: string): string[] {
	if (!/[*?[]/.test(pattern)) return [pattern];
	const { root } = parse(pattern);
	const relative = pattern.slice(root.length).split(sep).join("/");
	try {
		return [...new Bun.Glob(relative).scanSync({ cwd: root, absolute: true })].sort();
	} catch {
		return [];
	}
}

function checkedAlias(alias: string): string {
	if (!isSshAlias(alias)) throw new Error(`not an SSH host alias: ${alias}`);
	return alias;
}

/** A connection of our own: one shared through `ControlMaster` takes over the tunnel, and its `ssh` exits at once. */
const OWN_CONNECTION = ["-o", "ControlMaster=no", "-o", "ControlPath=none"] as const;

/** `ssh` running one fixed remote command on `alias`, never prompting (keys or an agent only). */
export function remoteArgv(alias: string, command: readonly string[]): string[] {
	return [
		"ssh",
		...OWN_CONNECTION,
		"-o",
		"BatchMode=yes",
		"-o",
		"ConnectTimeout=15",
		"-T",
		"--",
		checkedAlias(alias),
		...command,
	];
}

/** The long-lived tunnel that is the host's route: this machine's loopback port to the server's. */
export function tunnelArgv(alias: string, localPort: number, remotePort: number): string[] {
	for (const port of [localPort, remotePort]) {
		if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error("not a port");
	}
	return [
		"ssh",
		"-N",
		"-T",
		...OWN_CONNECTION,
		"-o",
		"BatchMode=yes",
		"-o",
		"ExitOnForwardFailure=yes",
		"-o",
		"ServerAliveInterval=15",
		"-o",
		"ServerAliveCountMax=3",
		"-L",
		`127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
		"--",
		checkedAlias(alias),
	];
}

/** Whether install.sh can install exactly `version`; a development build has no release to install. */
export function isInstallableVersion(version: string): boolean {
	return RELEASE_VERSION.test(version);
}

/** `sh -c` over a constant script: the server's login shell (bash, zsh, fish) only unquotes it. */
function shScript(script: string): string[] {
	if (script.includes("'")) throw new Error("a remote script never carries a single quote");
	return ["sh", "-c", `'${script}'`];
}

/** Installs `version` with install.sh; the only values in the script are that validated version and its channel. */
export function installCommand(version: string): string[] {
	if (!isInstallableVersion(version)) throw new Error(`not a release version: ${version}`);
	const channel = version.includes("-nightly.") ? "nightly" : "stable";
	return shScript(
		`script=$(curl -fsSL ${INSTALL_SCRIPT_URL}) && printf %s "$script" | bash -s -- --channel ${channel} --version ${version} --no-modify-path`,
	);
}

/** What `thinkrail serve --install` wrote for this user: a systemd unit, or a launchd agent. */
const FIND_SERVICE = [
	`unit="\${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/thinkrail.service"`,
	`agent="$HOME/Library/LaunchAgents/ai.thinkrail.serve.plist"`,
].join("; ");
const HAS_SERVICE = `{ [ -e "$unit" ] || [ -e "$agent" ]; }`;
const TRACES = [`"$unit"`, `"$agent"`, INSTALL_RECORD, REMOTE_BINARY]
	.map((path) => `[ -e ${path} ] || [ -L ${path} ]`)
	.join(" || ");

/** The data directory a service file names, decoded from the escapes that file's format needs. */
const dataDirIn = (file: string, decode: string): string =>
	`sed -nE "s/.*THINKRAIL_DATA_DIR(=|<.key><string>)([^\\"<]*).*/\\2/p" "${file}" 2>/dev/null | sed "${decode}"`;
const SERVICE_DATA_DIR = [
	dataDirIn("$unit", "s/%%/%/g"),
	dataDirIn("$agent", "s/&lt;/</g; s/&gt;/>/g; s/&amp;/\\&/g"),
].join("; ");

/** Reads, and changes nothing: whether the server is bare, the installed version, the service, and a running host with its owner token. */
export const lookCommand = (): string[] =>
	shScript(
		[
			`[ -x ${REMOTE_BINARY} ] && echo "version=$(${REMOTE_BINARY} --version)"`,
			FIND_SERVICE,
			`${HAS_SERVICE} && echo service=yes`,
			`${TRACES} || command -v thinkrail >/dev/null || echo bare=yes`,
			`data=$({ ${SERVICE_DATA_DIR}; } | head -n 1)`,
			`data="\${data:-\${THINKRAIL_DATA_DIR:-$HOME/.thinkrail}}"`,
			`pid=$(sed -nE "s/.*pid.:([0-9]+).*/\\1/p" "$data/serve.json" 2>/dev/null)`,
			`[ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && echo "host=$(cat "$data/serve.json")" && echo "token=$(cat "$data/access/owner-token")"`,
			"true",
		].join("; "),
	);

/** Starts the service the server already has, as it is. */
export const startCommand = (): string[] =>
	shScript(
		`${FIND_SERVICE}; if [ -e "$unit" ]; then systemctl --user start thinkrail; else launchctl kickstart "gui/$(id -u)/ai.thinkrail.serve"; fi`,
	);

/** Installs and starts the user service of a server that has none; it listens on the server's loopback. */
export function serveCommand(port: number): string[] {
	if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error("not a port");
	return shScript(`${REMOTE_BINARY} serve --install --port ${port}`);
}

/**
 * systemd stops a user's services at their last logout unless they linger: turns lingering on where the
 * server lets them, else prints the command that needs an administrator.
 */
export const lingerCommand = (): string[] =>
	shScript(
		[
			"command -v loginctl >/dev/null || exit 0",
			"user=$(id -un)",
			`lingers() { [ "$(loginctl show-user "$user" -p Linger 2>/dev/null)" = Linger=yes ]; }`,
			`lingers || loginctl --no-ask-password enable-linger "$user" >/dev/null 2>&1`,
			`lingers || echo "sudo loginctl enable-linger $user"`,
		].join("; "),
	);

/**
 * Removes what one attempt put on a bare server, and nothing else. A service it did not install, or
 * could not stop, stays with everything it needs.
 */
export const undoCommand = (served: boolean): string[] =>
	shScript(
		[
			FIND_SERVICE,
			...(served
				? [
						`[ -e "$unit" ] && systemctl --user disable --now thinkrail >/dev/null 2>&1 && rm -f "$unit"`,
						`[ -e "$agent" ] && launchctl bootout "gui/$(id -u)/ai.thinkrail.serve" >/dev/null 2>&1 && rm -f "$agent"`,
						"systemctl --user daemon-reload >/dev/null 2>&1",
					]
				: []),
			`${HAS_SERVICE} || rm -f ${REMOTE_BINARY} ${INSTALL_RECORD}`,
		].join("; "),
	);

/** A host running on the server, as its `serve.json` names it. */
export interface RemoteHost {
	readonly protocol: "http:" | "https:";
	readonly port: number;
	/** The name its certificate is checked against, when it serves https. */
	readonly serverName?: string;
	readonly ownerToken: string;
}

export interface BootstrappedHost extends RemoteHost {
	/** What an administrator must run there, or the host stops when its user logs out. */
	readonly keepRunning?: string;
	/** Set when this attempt installed ThinkRail on a bare server: removes that again. */
	readonly undo?: () => Promise<void>;
}

interface RemoteState {
	/** The server said it has no trace of ThinkRail; only then may a cancel remove anything. */
	readonly bare: boolean;
	readonly version: string | null;
	readonly service: boolean;
	readonly host: RemoteHost | null;
}

function remoteHost(record: string | undefined, ownerToken: string | undefined): RemoteHost | null {
	if (!record || !ownerToken || !/^[A-Za-z0-9_-]{16,}$/.test(ownerToken)) return null;
	try {
		const { url, serverName }: { url?: unknown; serverName?: unknown } = JSON.parse(record);
		const { protocol, port } = new URL(String(url));
		if (protocol !== "http:" && protocol !== "https:") return null;
		return {
			protocol,
			port: Number(port) || (protocol === "https:" ? 443 : 80),
			...(protocol === "https:" && typeof serverName === "string" ? { serverName } : {}),
			ownerToken,
		};
	} catch {
		return null;
	}
}

/** What `lookCommand` printed; a login shell's own output around it is ignored. */
export function readLook(output: string): RemoteState {
	const line = (name: string) =>
		output
			.split(/\r?\n/)
			.find((one) => one.startsWith(`${name}=`))
			?.slice(name.length + 1)
			.trim();
	return {
		bare: line("bare") === "yes",
		version: line("version") || null,
		service: line("service") === "yes",
		host: remoteHost(line("host"), line("token")),
	};
}

export interface SshBootstrapOptions {
	readonly runner: SshRunner;
	readonly alias: string;
	/** The desktop's release, installed on a server that has no ThinkRail. */
	readonly release: ChannelRelease;
	/** The person agreed to replace an older ThinkRail that nothing runs. */
	readonly update?: boolean;
	readonly onStep?: (step: "connecting" | "installing" | "starting") => void;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly startAttempts?: number;
	/** Cancels the attempt and removes what it installed on a bare server (hosts SPEC § Add server). */
	readonly signal?: AbortSignal;
}

const CONNECT_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;

function failure(code: SshFailure, what: string, result: SshResult): SshBootstrapError {
	const detail = result.stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 500);
	return new SshBootstrapError(code, detail ? `${what}: ${detail}` : what);
}

/** The server's running host, started or installed only when there is none (hosts SPEC § Add server). */
export async function bootstrapOverSsh(options: SshBootstrapOptions): Promise<BootstrappedHost> {
	const { runner, alias, signal } = options;
	const made: MadeOnBareServer = { install: false, service: false };
	const undo = async () => {
		const command = undoCommand(made.service);
		await runner.run(remoteArgv(alias, command), CONNECT_TIMEOUT_MS).catch(() => {});
	};
	try {
		const host = await bootstrap(options, made);
		return made.install ? { ...host, undo } : host;
	} catch (error) {
		if (signal?.aborted && made.install) await undo();
		throw error;
	}
}

interface MadeOnBareServer {
	install: boolean;
	service: boolean;
}

async function runRemote(
	{ runner, alias, signal }: SshBootstrapOptions,
	command: readonly string[],
	timeoutMs: number,
	onSuccess?: () => void,
): Promise<SshResult> {
	signal?.throwIfAborted();
	const result = await runner.run(remoteArgv(alias, command), timeoutMs, signal);
	if (result.code === 0) onSuccess?.();
	signal?.throwIfAborted();
	return result;
}

/** Runs to its end even when cancelled: an undo beside it could miss the service it still writes. */
async function installService(
	options: SshBootstrapOptions,
	onSuccess: () => void,
): Promise<SshResult> {
	const { runner, alias, signal } = options;
	signal?.throwIfAborted();
	const argv = remoteArgv(alias, serveCommand(REMOTE_HOST_PORT));
	const result = await runner.run(argv, CONNECT_TIMEOUT_MS);
	if (result.code === 0) onSuccess();
	signal?.throwIfAborted();
	return result;
}

async function bootstrap(
	options: SshBootstrapOptions,
	made: MadeOnBareServer,
): Promise<BootstrappedHost> {
	const { alias } = options;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	const look = async (): Promise<RemoteState> => {
		const looked = await runRemote(options, lookCommand(), CONNECT_TIMEOUT_MS);
		if (looked.code !== 0) throw failure("ssh-failed", `ssh ${alias} failed`, looked);
		return readLook(looked.stdout);
	};
	options.onStep?.("connecting");
	const found = await look();
	if (found.host) return found.host;
	if (!found.service) {
		await installRelease(options, found.version, () => {
			made.install = found.bare;
		});
	}
	options.onStep?.("starting");
	const keepRunning = found.service ? undefined : await linger(options);
	const started = found.service
		? await runRemote(options, startCommand(), CONNECT_TIMEOUT_MS)
		: await installService(options, () => {
				made.service = found.bare;
			});
	if (started.code !== 0) throw failure("install-failed", "the service did not start", started);
	const attempts = options.startAttempts ?? 30;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		const { host } = await look();
		if (host) return keepRunning ? { ...host, keepRunning } : host;
		options.signal?.throwIfAborted();
		await sleep(500);
	}
	throw new SshBootstrapError("install-failed", "the host never started");
}

async function linger(options: SshBootstrapOptions): Promise<string | undefined> {
	const result = await runRemote(options, lingerCommand(), CONNECT_TIMEOUT_MS);
	if (result.code !== 0) {
		throw failure("ssh-failed", "could not check that the host keeps running after logout", result);
	}
	return /^sudo loginctl enable-linger \S+$/m.exec(result.stdout)?.[0];
}

/** Installs the desktop's release where there is none, or over an older one the person agreed to replace. */
async function installRelease(
	options: SshBootstrapOptions,
	installed: string | null,
	onInstalled: () => void,
): Promise<void> {
	const { release, update, onStep } = options;
	const { version } = release;
	if (installed !== null) {
		if (!olderRelease({ ...release, version: installed }, release)) return;
		if (!update) throw new SshBootstrapError("update-needed", `${installed} → ${version}`);
	}
	if (!isInstallableVersion(version)) {
		throw new SshBootstrapError(
			"install-failed",
			`this ThinkRail (${version}) is not a release, so the server cannot install the same one`,
		);
	}
	onStep?.("installing");
	const result = await runRemote(options, installCommand(version), INSTALL_TIMEOUT_MS, onInstalled);
	if (result.code !== 0) throw failure("install-failed", "install.sh failed", result);
}

async function text(stream: ReadableStream<Uint8Array> | null | undefined): Promise<string> {
	return stream ? new Response(stream).text() : "";
}

/** The system `ssh`, spawned with argv arrays and killed at its timeout. */
export const systemSshRunner: SshRunner = {
	async run(argv, timeoutMs, signal) {
		signal?.throwIfAborted();
		const child = Bun.spawn([...argv], {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
			...(signal ? { signal, killSignal: "SIGKILL" } : {}),
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		try {
			const [stdout, stderr, code] = await Promise.all([
				text(child.stdout),
				text(child.stderr),
				child.exited,
			]);
			return { code, stdout, stderr };
		} finally {
			clearTimeout(timer);
		}
	},
	spawn(argv) {
		const child = Bun.spawn([...argv], {
			stdin: "ignore",
			stdout: "ignore",
			stderr: "ignore",
			windowsHide: true,
		});
		return { exited: child.exited, kill: () => child.kill() };
	},
};
