import { createHash } from "node:crypto";
import { link, lstat, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, normalize } from "node:path";
import type { WsErrorCode } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { HostSpawner, PersonHostSpec } from "./spawner";

export interface CommandResult {
	/** The process exit code, or null when the command could not be launched. */
	exitCode: number | null;
	stdout: string;
	stderr: string;
}

/** Runs one argv to completion; never a shell string. */
export type CommandRunner = (argv: readonly string[]) => Promise<CommandResult>;

export interface SpawnerFileStat {
	uid: number;
	mode: number;
	isSocket: boolean;
}

export interface SpawnerFs {
	/** lstat: a symlink is reported as itself, never followed. */
	stat(path: string): Promise<SpawnerFileStat | null>;
	/** Unlinks a file; an absent one is not an error. */
	remove(path: string): Promise<void>;
	/** Hard-links whatever `path` is, a symlink as itself, at `name`; an absent `path` is not an error. */
	link(path: string, name: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
}

export interface OsUserSpawnerOptions {
	run: CommandRunner;
	thinkrailBinary: string;
	platform?: NodeJS.Platform;
	fs?: SpawnerFs;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}

interface OsAccount {
	readonly user: string;
	readonly uid: number;
	readonly home: string;
}

export const OS_USER_PATTERN = /^tr-[a-z0-9_-]{1,29}$/;
const RUNTIME_ROOT = "/run/thinkrail";
export const GATEWAY_SECRET_NAME = "gateway-secret";
export const SOCKET_TIMEOUT_MS = 15_000;

const SOCKET_POLL_MS = 100;
const KILL_ATTEMPTS = 50;
const NO_PROCESS_MATCHED = 1;
const NO_LOGIN_SHELL = "/usr/sbin/nologin";
const HOST_SHELL = "/bin/bash";
const SYSTEMD_BOOTED = "/run/systemd/system";
const DATA_DIR_ENV = "THINKRAIL_DATA_DIR";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RUNNING_STATES = new Set(["active", "activating", "reloading"]);
const ENDED_STATES = new Set(["inactive", "failed"]);
const GETENT_NOT_FOUND = 2;

export const nodeSpawnerFs: SpawnerFs = {
	async stat(path) {
		try {
			const stat = await lstat(path);
			return { uid: stat.uid, mode: stat.mode & 0o7777, isSocket: stat.isSocket() };
		} catch {
			return null;
		}
	},
	async remove(path) {
		try {
			await unlink(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	},
	async link(path, name) {
		try {
			await link(path, name);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	},
	rename,
};

export function refuse(code: WsErrorCode, message: string): never {
	throw new CodedError(code, message);
}

/** The OS user a person's host runs as: `tr-` and 96 bits of the id's SHA-256, so ids never collide. */
export function osUserForPerson(personId: string): string {
	if (!personId) refuse("SPAWNER_INVALID_SPEC", "a person id is required");
	return `tr-${createHash("sha256").update(personId).digest("hex").slice(0, 24)}`;
}

export function runtimeDirFor(osUser: string): string {
	return `${RUNTIME_ROOT}/${osUser}`;
}

/** Where a person's host reads its gateway link: beside their directory, where only root can write. */
export function gatewaySecretDirFor(personDir: string): string {
	return `${personDir}.gateway`;
}

/** Commands that put the person's own 0600 copy of their gateway link in a root-owned directory. */
export function installGatewaySecret(source: string, personDir: string, owner: string): string[][] {
	const dir = gatewaySecretDirFor(personDir);
	const target = `${dir}/${GATEWAY_SECRET_NAME}`;
	return [
		["install", "-d", "-m", "0755", dir],
		["install", "-m", "0600", "-o", owner, "-g", owner, source, target],
	];
}

/** The gateway's own name for a person's socket: beside their directory, where only root can write. */
export function heldSocketFor(personDir: string): string {
	return `${personDir}.sock`;
}

/** Points `held` at the socket the person's host bound at `path`; false while that is not their 0600 socket. */
export async function holdSocket(
	fs: SpawnerFs,
	path: string,
	held: string,
	uid: number,
): Promise<boolean> {
	const candidate = `${held}.new`;
	try {
		await fs.remove(candidate);
		await fs.link(path, candidate);
		const stat = await fs.stat(candidate);
		const own = stat?.isSocket === true && stat.uid === uid && (stat.mode & 0o077) === 0;
		if (own) await fs.rename(candidate, held);
		await fs.remove(candidate);
		return own;
	} catch {
		return refuse("SPAWNER_COMMAND_FAILED", "the person's socket could not be linked");
	}
}

function unitFor(osUser: string): string {
	return `thinkrail-host-${osUser}`;
}

export function isCanonicalAbsolute(path: string): boolean {
	return isAbsolute(path) && normalize(path) === path && !path.endsWith("/");
}

function validateSpec(spec: PersonHostSpec): void {
	const user = osUserForPerson(spec.personId);
	if (!OS_USER_PATTERN.test(spec.osUser) || spec.osUser !== user) {
		refuse("SPAWNER_INVALID_SPEC", "the OS user is not the one derived for this person");
	}
	if (!isCanonicalAbsolute(spec.socketPath) || dirname(spec.socketPath) !== runtimeDirFor(user)) {
		refuse(
			"SPAWNER_INVALID_SPEC",
			"the socket must sit directly in the person's runtime directory",
		);
	}
	if (!isCanonicalAbsolute(spec.dataDir)) {
		refuse("SPAWNER_INVALID_SPEC", "the data directory must be an absolute, normalized path");
	}
	if (!isCanonicalAbsolute(spec.gatewaySecretFile)) {
		refuse("SPAWNER_INVALID_SPEC", "the gateway secret file must be an absolute, normalized path");
	}
	validateEnv(spec.env);
}

export function validateEnv(env: Record<string, string>): void {
	for (const [name, value] of Object.entries(env)) {
		if (!ENV_NAME.test(name) || name === DATA_DIR_ENV || /[\0\n]/.test(value)) {
			refuse("SPAWNER_INVALID_SPEC", "an environment entry is not allowed");
		}
	}
}

/** The spec's environment as sorted `name=value` entries, the data directory last. */
export function envEntries(spec: PersonHostSpec): string[] {
	return [
		...Object.entries(spec.env)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, value]) => `${name}=${value}`),
		`${DATA_DIR_ENV}=${spec.dataDir}`,
	];
}

const SUPPORT_RECHECK_MS = 1_000;

/** Remembers a successful support check for good; a failed one is asked again, at most once per `SUPPORT_RECHECK_MS`. */
export function supportCheck(
	detect: () => Promise<boolean>,
	now: () => number,
): () => Promise<boolean> {
	let supported = false;
	let failedAt = Number.NEGATIVE_INFINITY;
	let pending: Promise<boolean> | null = null;
	return async () => {
		if (supported) return true;
		if (pending) return pending;
		if (now() - failedAt < SUPPORT_RECHECK_MS) return false;
		pending = detect()
			.then((result) => {
				supported = result;
				if (!result) failedAt = now();
				return result;
			})
			.finally(() => {
				pending = null;
			});
		return pending;
	};
}

/** Runs each person's tasks one after another, so concurrent calls for one person never interleave. */
export function personQueue(): <T>(personId: string, task: () => Promise<T>) => Promise<T> {
	const queues = new Map<string, Promise<void>>();
	return (personId, task) => {
		const next = (queues.get(personId) ?? Promise.resolve()).then(task);
		const settled = next.then(
			() => undefined,
			() => undefined,
		);
		queues.set(personId, settled);
		void settled.then(() => {
			if (queues.get(personId) === settled) queues.delete(personId);
		});
		return next;
	};
}

export function describeFailure(argv: readonly string[], result: CommandResult): string {
	const command = argv.slice(0, 2).join(" ");
	if (result.exitCode === null) return `${command} could not be launched`;
	const detail = result.stderr.trim().split("\n")[0]?.slice(0, 200);
	return `${command} exited ${result.exitCode}${detail ? `: ${detail}` : ""}`;
}

/** One host per person under its own Linux user, started as a transient systemd unit. */
export function createOsUserSpawner(options: OsUserSpawnerOptions): HostSpawner {
	const { run, thinkrailBinary } = options;
	const platform = options.platform ?? process.platform;
	const fs = options.fs ?? nodeSpawnerFs;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	if (!isCanonicalAbsolute(thinkrailBinary)) {
		refuse("SPAWNER_INVALID_SPEC", "the thinkrail binary must be an absolute path");
	}

	const serial = personQueue();

	async function detectSupport(): Promise<boolean> {
		if (platform !== "linux" || (await fs.stat(SYSTEMD_BOOTED)) === null) return false;
		return (await run(["systemd-run", "--version"])).exitCode === 0;
	}

	const supported = supportCheck(detectSupport, now);

	async function requireSupport(): Promise<void> {
		if (!(await supported())) {
			refuse("SPAWNER_UNSUPPORTED", "per-person hosts need Linux with systemd and systemd-run");
		}
	}

	async function must(argv: string[]): Promise<CommandResult> {
		const result = await run(argv);
		if (result.exitCode !== 0) refuse("SPAWNER_COMMAND_FAILED", describeFailure(argv, result));
		return result;
	}

	async function lookupAccount(user: string): Promise<OsAccount | null> {
		const argv = ["getent", "passwd", user];
		const result = await run(argv);
		if (result.exitCode === GETENT_NOT_FOUND) return null;
		if (result.exitCode !== 0) refuse("SPAWNER_COMMAND_FAILED", describeFailure(argv, result));
		const fields = result.stdout.trim().split(":");
		const uid = Number(fields[2]);
		const home = fields[5] ?? "";
		if (
			fields[0] !== user ||
			fields[2] === "" ||
			!Number.isSafeInteger(uid) ||
			!isCanonicalAbsolute(home)
		) {
			refuse("SPAWNER_COMMAND_FAILED", "getent passwd answered an unexpected entry");
		}
		if (uid === 0) refuse("SPAWNER_INVALID_SPEC", "the person's OS user resolves to uid 0");
		return { user, uid, home };
	}

	async function activeState(user: string): Promise<string> {
		const { stdout } = await must(["systemctl", "show", unitFor(user), "--property=ActiveState"]);
		return /^ActiveState=(.*)$/m.exec(stdout)?.[1]?.trim() ?? "";
	}

	const unitState = async (user: string): Promise<"running" | "stopped"> =>
		RUNNING_STATES.has(await activeState(user)) ? "running" : "stopped";

	async function ensureUser(user: string): Promise<OsAccount> {
		const existing = await lookupAccount(user);
		if (existing) return existing;
		await must(["useradd", "--create-home", "--shell", NO_LOGIN_SHELL, "--user-group", user]);
		return (
			(await lookupAccount(user)) ??
			refuse("SPAWNER_COMMAND_FAILED", "useradd succeeded but the user does not resolve")
		);
	}

	/** Runs as the person, so a link in their home leads root nowhere. */
	const asPerson = (user: string, ...argv: string[]): string[] => [
		"setpriv",
		`--reuid=${user}`,
		`--regid=${user}`,
		"--clear-groups",
		...argv,
	];

	async function closeFolders({ user, home }: OsAccount, dataDir: string): Promise<void> {
		const argv = asPerson(user, "install", "-d", "-m", "0700", "--", home, dataDir);
		const result = await run(argv);
		if (result.exitCode !== 0) refuse("SPAWNER_HOME_OPEN", describeFailure(argv, result));
	}

	async function socketHeld(path: string, held: string, uid: number): Promise<boolean> {
		const deadline = now() + SOCKET_TIMEOUT_MS;
		for (;;) {
			if (await holdSocket(fs, path, held, uid)) return true;
			if (now() >= deadline) return false;
			await sleep(SOCKET_POLL_MS);
		}
	}

	async function start(spec: PersonHostSpec): Promise<void> {
		try {
			await fs.remove(spec.socketPath);
		} catch {
			refuse("SPAWNER_COMMAND_FAILED", "a stale socket could not be removed");
		}
		await must([
			"systemd-run",
			`--uid=${spec.osUser}`,
			`--gid=${spec.osUser}`,
			`--unit=${unitFor(spec.osUser)}`,
			"--collect",
			"--property=Restart=on-failure",
			`--setenv=SHELL=${HOST_SHELL}`,
			...envEntries(spec).map((entry) => `--setenv=${entry}`),
			"--",
			thinkrailBinary,
			"serve",
			"--port",
			"0",
			"--socket",
			spec.socketPath,
			"--gateway-secret-file",
			`${gatewaySecretDirFor(runtimeDirFor(spec.osUser))}/${GATEWAY_SECRET_NAME}`,
		]);
	}

	async function ensure(spec: PersonHostSpec): Promise<{ socketPath: string }> {
		validateSpec(spec);
		await requireSupport();
		const user = spec.osUser;
		const account = await ensureUser(user);
		await closeFolders(account, spec.dataDir);
		await must(["install", "-d", "-m", "0755", RUNTIME_ROOT]);
		await must(["install", "-d", "-m", "0700", "-o", user, "-g", user, runtimeDirFor(user)]);
		for (const argv of installGatewaySecret(spec.gatewaySecretFile, runtimeDirFor(user), user)) {
			await must(argv);
		}
		if ((await unitState(user)) === "stopped") await start(spec);
		const held = heldSocketFor(runtimeDirFor(user));
		if (!(await socketHeld(spec.socketPath, held, account.uid))) {
			await run(["systemctl", "stop", unitFor(user)]);
			refuse("SPAWNER_START_TIMEOUT", "the person's host did not open its socket in time");
		}
		return { socketPath: held };
	}

	async function stop(user: string): Promise<void> {
		if (ENDED_STATES.has(await activeState(user))) return;
		await must(["systemctl", "stop", unitFor(user)]);
	}

	async function killAll(user: string): Promise<void> {
		const argv = ["pkill", "--signal", "KILL", "--uid", user];
		for (let attempt = 0; attempt < KILL_ATTEMPTS; attempt += 1) {
			const result = await run(argv);
			if (result.exitCode === NO_PROCESS_MATCHED) return;
			if (result.exitCode !== 0) refuse("SPAWNER_COMMAND_FAILED", describeFailure(argv, result));
			await sleep(SOCKET_POLL_MS);
		}
		refuse("SPAWNER_COMMAND_FAILED", "a removed person's processes keep running");
	}

	async function removeCrontab(user: string): Promise<void> {
		if ((await run(["crontab", "-u", user, "-l"])).exitCode === 0) {
			await must(["crontab", "-u", user, "-r"]);
		}
	}

	const removeSshKeys = ({ user, home }: OsAccount): Promise<CommandResult> =>
		must(
			asPerson(
				user,
				"rm",
				"-f",
				"--",
				`${home}/.ssh/authorized_keys`,
				`${home}/.ssh/authorized_keys2`,
			),
		);

	async function retire(user: string): Promise<void> {
		const account = await lookupAccount(user);
		if (!account) return;
		const steps: (() => Promise<unknown>)[] = [
			() => must(["usermod", "--expiredate", "1", user]),
			() => stop(user),
			() => run(["loginctl", "disable-linger", user]),
			() => run(["loginctl", "terminate-user", user]),
			() => killAll(user),
			() => removeCrontab(user),
			() => removeSshKeys(account),
		];
		const failures: unknown[] = [];
		for (const step of steps) await step().catch((error: unknown) => failures.push(error));
		if (failures.length > 0) throw failures[0];
	}

	return {
		kind: "os-user",
		ensure: (spec) => serial(spec.personId, () => ensure(spec)),
		stop: (personId) =>
			serial(personId, async () => {
				await requireSupport();
				await stop(osUserForPerson(personId));
			}),
		retire: (personId) =>
			serial(personId, async () => {
				await requireSupport();
				await retire(osUserForPerson(personId));
			}),
		async status(personId) {
			await requireSupport();
			const user = osUserForPerson(personId);
			if ((await lookupAccount(user)) === null) return "missing";
			return unitState(user);
		},
	};
}
