import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** The one installer, run on the server pinned to the desktop's own release. */
export const INSTALL_SCRIPT_URL =
	"https://raw.githubusercontent.com/JetBrains/thinkrail/main/install.sh";
/** `thinkrail serve`'s default port; without `--public` it listens on the server's loopback only. */
export const REMOTE_HOST_PORT = 24242;
/** Where install.sh puts the binary, relative to the SSH user's home (the remote command's working directory). */
const REMOTE_BINARY = ".local/bin/thinkrail";
const REMOTE_OWNER_TOKEN = ".thinkrail/access/owner-token";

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
	run(argv: readonly string[], timeoutMs: number): Promise<SshResult>;
	spawn(argv: readonly string[]): SshProcess;
}

export type SshFailure = "ssh-failed" | "install-failed";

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

function hostAliases(line: string): string[] | null {
	const match = /^\s*host(?:\s*=\s*|\s+)(.+)$/i.exec(line);
	if (!match?.[1]) return null;
	return match[1]
		.split(/\s+/)
		.map((word) => word.replace(/^"|"$/g, ""))
		.filter((word) => word !== "" && !/[*?!]/.test(word) && isSshAlias(word));
}

function includePatterns(line: string): string[] | null {
	const match = /^\s*include(?:\s*=\s*|\s+)(.+)$/i.exec(line);
	if (!match?.[1]) return null;
	return match[1].split(/\s+/).filter((word) => word !== "");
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
	const slash = pattern.lastIndexOf("/", pattern.search(/[*?[]/));
	const root = pattern.slice(0, slash) || "/";
	return [...new Bun.Glob(pattern.slice(slash + 1)).scanSync({ cwd: root, absolute: true })].sort();
}

function checkedAlias(alias: string): string {
	if (!isSshAlias(alias)) throw new Error(`not an SSH host alias: ${alias}`);
	return alias;
}

/** `ssh` running one fixed remote command on `alias`, never prompting (keys or an agent only). */
export function remoteArgv(alias: string, command: readonly string[]): string[] {
	return [
		"ssh",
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

export const versionCommand = (): string[] => [REMOTE_BINARY, "--version"];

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
		`curl -fsSL ${INSTALL_SCRIPT_URL} | bash -s -- --channel ${channel} --version ${version} --no-modify-path`,
	);
}

/** Installs the user service and restarts it, so a replaced binary runs; it listens on the server's loopback. */
export function serveCommand(port: number): string[] {
	if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error("not a port");
	return shScript(
		`${REMOTE_BINARY} serve --install --port ${port} && { systemctl --user restart thinkrail 2>/dev/null || true; }`,
	);
}

export const ownerTokenCommand = (): string[] => ["cat", REMOTE_OWNER_TOKEN];

export interface SshBootstrapOptions {
	readonly runner: SshRunner;
	readonly alias: string;
	/** The desktop's release version, which the server must run. */
	readonly version: string;
	readonly remotePort?: number;
	readonly onStep?: (step: "connecting" | "installing" | "starting") => void;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly tokenAttempts?: number;
}

const CONNECT_TIMEOUT_MS = 30_000;
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const SSH_FAILED = 255;

function failure(code: SshFailure, what: string, result: SshResult): SshBootstrapError {
	const detail = result.stderr.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 500);
	return new SshBootstrapError(code, detail ? `${what}: ${detail}` : what);
}

/** Serves this desktop's release on the server's loopback and reads its owner token (hosts SPEC § Add server). */
export async function bootstrapOverSsh(options: SshBootstrapOptions): Promise<string> {
	const { runner, alias, version } = options;
	const port = options.remotePort ?? REMOTE_HOST_PORT;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	options.onStep?.("connecting");
	const current = await runner.run(remoteArgv(alias, versionCommand()), CONNECT_TIMEOUT_MS);
	if (current.code === SSH_FAILED) throw failure("ssh-failed", `ssh ${alias} failed`, current);
	if (current.code !== 0 || current.stdout.trim() !== version) {
		if (!isInstallableVersion(version)) {
			throw new SshBootstrapError(
				"install-failed",
				`this ThinkRail (${version}) is not a release, so the server cannot install the same one`,
			);
		}
		options.onStep?.("installing");
		const installed = await runner.run(
			remoteArgv(alias, installCommand(version)),
			INSTALL_TIMEOUT_MS,
		);
		if (installed.code !== 0) throw failure("install-failed", "install.sh failed", installed);
	}
	options.onStep?.("starting");
	const served = await runner.run(remoteArgv(alias, serveCommand(port)), CONNECT_TIMEOUT_MS);
	if (served.code !== 0)
		throw failure("install-failed", "thinkrail serve --install failed", served);
	const attempts = options.tokenAttempts ?? 30;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		const token = await runner.run(remoteArgv(alias, ownerTokenCommand()), CONNECT_TIMEOUT_MS);
		const value = token.stdout.trim();
		if (token.code === 0 && /^[A-Za-z0-9_-]{16,}$/.test(value)) return value;
		if (token.code === SSH_FAILED) throw failure("ssh-failed", `ssh ${alias} failed`, token);
		await sleep(500);
	}
	throw new SshBootstrapError("install-failed", "the host never wrote its owner token");
}

async function text(stream: ReadableStream<Uint8Array> | null | undefined): Promise<string> {
	return stream ? new Response(stream).text() : "";
}

/** The system `ssh`, spawned with argv arrays and killed at its timeout. */
export const systemSshRunner: SshRunner = {
	async run(argv, timeoutMs) {
		const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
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
		const child = Bun.spawn([...argv], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
		return { exited: child.exited, kill: () => child.kill() };
	},
};
