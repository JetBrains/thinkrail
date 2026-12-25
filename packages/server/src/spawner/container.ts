import { isIP } from "node:net";
import { basename, dirname } from "node:path";
import type { GatewayContainerEngine } from "@thinkrail/contracts";
import {
	type CommandResult,
	type CommandRunner,
	describeFailure,
	envEntries,
	GATEWAY_SECRET_NAME,
	gatewaySecretDirFor,
	heldSocketFor,
	holdSocket,
	installGatewaySecret,
	isCanonicalAbsolute,
	nodeSpawnerFs,
	OS_USER_PATTERN,
	osUserForPerson,
	personQueue,
	refuse,
	SOCKET_TIMEOUT_MS,
	type SpawnerFs,
	supportCheck,
	validateEnv,
} from "./osUser";
import type { HostSpawner, PersonHostSpec, PersonHostStatus } from "./spawner";

export type ContainerEngine = GatewayContainerEngine;

export interface ContainerSpawnerOptions {
	engine: ContainerEngine;
	/** The host image built from `packages/server/spawner/Dockerfile`, at the gateway's own version. */
	image: string;
	run: CommandRunner;
	/** Host directory holding one socket directory per person; created root-only. */
	socketRoot: string;
	/** CPUs one person's host may use (default 2). */
	cpus?: number;
	/** Memory, swap included, one person's host may use, in MiB (default 4096). */
	memoryMiB?: number;
	/** Processes one person's host may run (default 1024). */
	pidsLimit?: number;
	/** The network the container joins (default: the engine's own NAT network); never `host`. */
	network?: string;
	/** The host uid the container's user owns files as: 1000, unless the engine remaps it. */
	hostUid?: number;
	/** Podman only: a user namespace of its own per container, with idmapped mounts (default on). */
	userNamespace?: boolean;
	platform?: NodeJS.Platform;
	fs?: SpawnerFs;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}

/** The image's own user; the container never runs as root. */
export const CONTAINER_UID = 1000;
/** The person's home inside the container, on their named volume; their data directory lives under it. */
export const CONTAINER_HOME = "/home/thinkrail";
/** Where the person's socket directory is mounted inside the container. */
export const CONTAINER_SOCKET_DIR = "/run/thinkrail";
export const CONTAINER_LABEL = "ai.thinkrail.host";
/** Where the root-owned directory with the person's gateway link is mounted, read-only. */
const CONTAINER_GATEWAY_DIR = "/run/thinkrail-gateway";

const ENGINES: ReadonlySet<string> = new Set(["docker", "podman"]);
const IMAGE =
	/^[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*(?::[0-9]{1,5})?(?:\/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SAFE_PATH = /^\/[A-Za-z0-9._/-]+$/;
const SOCKET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NO_SUCH = /no such (?:container|volume|object)\b/i;
const RUNNING_STATES: ReadonlySet<string> = new Set(["running", "restarting"]);
const CLOSING_STATES: ReadonlySet<string> = new Set(["stopping", "removing"]);
const STOPPED_STATES: ReadonlySet<string> = new Set([
	"created",
	"configured",
	"initialized",
	"exited",
	"stopped",
	"dead",
]);
const SOCKET_POLL_MS = 100;
const STOP_GRACE_SECONDS = 30;
const DEFAULTS = { cpus: 2, memoryMiB: 4096, pidsLimit: 1024, hostUid: CONTAINER_UID };

const DEFAULT_NETWORK: { readonly [E in ContainerEngine]: string } = {
	docker: "bridge",
	podman: "podman",
};
const GATEWAY_FORMAT: { readonly [E in ContainerEngine]: string } = {
	docker: "{{range .IPAM.Config}}{{.Gateway}} {{end}}",
	podman: "{{range .Subnets}}{{.Gateway}} {{end}}",
};
const UNSPECIFIED: ReadonlySet<string> = new Set(["0.0.0.0", "::", "0:0:0:0:0:0:0:0"]);

/** The host side of a container network from `network inspect`: its first IPv4 gateway, else an IPv6 one; never an unspecified or link-local address. */
export function parseNetworkGateway(stdout: string): string {
	const usable = stdout
		.split(/\s+/)
		.filter((value) => isIP(value) !== 0 && !UNSPECIFIED.has(value))
		.filter((value) => !value.toLowerCase().startsWith("fe80:"));
	const address = usable.find((value) => isIP(value) === 4) ?? usable[0];
	return (
		address ?? refuse("SPAWNER_COMMAND_FAILED", "the container network names no gateway address")
	);
}

export const containerNameFor = (osUser: string): string => `thinkrail-host-${osUser}`;
export const volumeNameFor = (osUser: string): string => `thinkrail-home-${osUser}`;

export type ContainerState = "running" | "paused" | "closing" | "stopped";

/** What `container inspect --format {{.State.Status}}` says; only `stopped` means that nothing in it is alive. */
export function parseContainerState(stdout: string): ContainerState {
	const state = stdout.trim().toLowerCase();
	if (RUNNING_STATES.has(state)) return "running";
	if (state === "paused") return "paused";
	if (CLOSING_STATES.has(state)) return "closing";
	if (STOPPED_STATES.has(state)) return "stopped";
	return refuse("SPAWNER_COMMAND_FAILED", `the engine reported an unknown container state`);
}

function validateOptions(options: ContainerSpawnerOptions): void {
	const invalid = (message: string): never => refuse("SPAWNER_INVALID_SPEC", message);
	if (!ENGINES.has(options.engine)) invalid("the engine must be docker or podman");
	if (!IMAGE.test(options.image)) invalid("the image is not a valid image reference");
	const root = options.socketRoot;
	if (!isCanonicalAbsolute(root) || !SAFE_PATH.test(root) || root === "/") {
		invalid("the socket root must be an absolute, normalized path of plain characters");
	}
	const { cpus, memoryMiB, pidsLimit, hostUid, network } = options;
	if (cpus !== undefined && !(Number.isFinite(cpus) && cpus > 0 && cpus <= 1024)) {
		invalid("cpus must be a positive number");
	}
	if (memoryMiB !== undefined && !(Number.isSafeInteger(memoryMiB) && memoryMiB >= 256)) {
		invalid("memoryMiB must be an integer of at least 256");
	}
	if (pidsLimit !== undefined && !(Number.isSafeInteger(pidsLimit) && pidsLimit >= 64)) {
		invalid("pidsLimit must be an integer of at least 64");
	}
	if (
		hostUid !== undefined &&
		!(Number.isSafeInteger(hostUid) && hostUid > 0 && hostUid < 2 ** 31)
	) {
		invalid("hostUid must be a positive uid other than root");
	}
	if (network !== undefined && (!NETWORK.test(network) || network === "host")) {
		invalid("the network must be a plain network name other than host");
	}
}

function validateSpec(spec: PersonHostSpec, socketRoot: string): void {
	const user = osUserForPerson(spec.personId);
	if (!OS_USER_PATTERN.test(spec.osUser) || spec.osUser !== user) {
		refuse("SPAWNER_INVALID_SPEC", "the host name is not the one derived for this person");
	}
	if (
		!isCanonicalAbsolute(spec.socketPath) ||
		dirname(spec.socketPath) !== `${socketRoot}/${user}` ||
		!SOCKET_NAME.test(basename(spec.socketPath))
	) {
		refuse("SPAWNER_INVALID_SPEC", "the socket must sit directly in the person's socket directory");
	}
	if (
		!isCanonicalAbsolute(spec.dataDir) ||
		(spec.dataDir !== CONTAINER_HOME && !spec.dataDir.startsWith(`${CONTAINER_HOME}/`))
	) {
		refuse("SPAWNER_INVALID_SPEC", "the data directory must be inside the container's home");
	}
	if (!isCanonicalAbsolute(spec.gatewaySecretFile)) {
		refuse("SPAWNER_INVALID_SPEC", "the gateway secret file must be an absolute, normalized path");
	}
	validateEnv(spec.env);
}

/** One host per person in a Docker or Podman container, with its own volume and socket directory. */
export function createContainerSpawner(options: ContainerSpawnerOptions): HostSpawner {
	validateOptions(options);
	const { engine, image, run, socketRoot } = options;
	const cpus = options.cpus ?? DEFAULTS.cpus;
	const memoryMiB = options.memoryMiB ?? DEFAULTS.memoryMiB;
	const pidsLimit = options.pidsLimit ?? DEFAULTS.pidsLimit;
	const hostUid = options.hostUid ?? DEFAULTS.hostUid;
	const userNamespace = engine === "podman" && options.userNamespace !== false;
	const platform = options.platform ?? process.platform;
	const fs = options.fs ?? nodeSpawnerFs;
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	const serial = personQueue();
	const supported = supportCheck(
		async () => platform === "linux" && (await run([engine, "version"])).exitCode === 0,
		now,
	);

	async function requireSupport(): Promise<void> {
		if (!(await supported())) {
			refuse("SPAWNER_UNSUPPORTED", `per-person containers need Linux and a reachable ${engine}`);
		}
	}

	async function must(argv: string[]): Promise<CommandResult> {
		const result = await run(argv);
		if (result.exitCode !== 0) refuse("SPAWNER_COMMAND_FAILED", describeFailure(argv, result));
		return result;
	}

	async function inspect(argv: string[]): Promise<string | null> {
		const result = await run(argv);
		if (result.exitCode === 0) return result.stdout;
		if (result.exitCode !== null && NO_SUCH.test(result.stderr)) return null;
		return refuse("SPAWNER_COMMAND_FAILED", describeFailure(argv, result));
	}

	async function containerState(user: string): Promise<ContainerState | null> {
		const stdout = await inspect([
			engine,
			"container",
			"inspect",
			"--format",
			"{{.State.Status}}",
			containerNameFor(user),
		]);
		return stdout === null ? null : parseContainerState(stdout);
	}

	const volumeExists = async (user: string): Promise<boolean> =>
		(await inspect([engine, "volume", "inspect", "--format", "{{.Name}}", volumeNameFor(user)])) !==
		null;

	function runArgv(spec: PersonHostSpec): string[] {
		const user = spec.osUser;
		const idmap = userNamespace ? ":idmap" : "";
		return [
			engine,
			"run",
			"--detach",
			"--name",
			containerNameFor(user),
			"--label",
			`${CONTAINER_LABEL}=${user}`,
			"--user",
			`${CONTAINER_UID}:${CONTAINER_UID}`,
			"--read-only",
			"--tmpfs",
			"/tmp:rw,nosuid,nodev,size=1g",
			"--tmpfs",
			"/var/tmp:rw,nosuid,nodev,size=256m",
			"--cap-drop",
			"ALL",
			"--security-opt",
			"no-new-privileges",
			`--cpus=${cpus}`,
			`--memory=${memoryMiB}m`,
			`--memory-swap=${memoryMiB}m`,
			`--pids-limit=${pidsLimit}`,
			"--restart",
			"on-failure",
			...(options.network ? ["--network", options.network] : []),
			...(userNamespace ? ["--userns=auto"] : []),
			"--volume",
			`${volumeNameFor(user)}:${CONTAINER_HOME}${idmap}`,
			"--volume",
			`${dirname(spec.socketPath)}:${CONTAINER_SOCKET_DIR}${idmap}`,
			"--volume",
			`${gatewaySecretDirFor(dirname(spec.socketPath))}:${CONTAINER_GATEWAY_DIR}:ro${userNamespace ? ",idmap" : ""}`,
			...envEntries(spec).flatMap((entry) => ["--env", entry]),
			image,
			"serve",
			"--port",
			"0",
			"--socket",
			`${CONTAINER_SOCKET_DIR}/${basename(spec.socketPath)}`,
			"--gateway-secret-file",
			`${CONTAINER_GATEWAY_DIR}/${GATEWAY_SECRET_NAME}`,
		];
	}

	async function socketHeld(path: string, held: string): Promise<boolean> {
		const deadline = now() + SOCKET_TIMEOUT_MS;
		for (;;) {
			if (await holdSocket(fs, path, held, hostUid)) return true;
			if (now() >= deadline) return false;
			await sleep(SOCKET_POLL_MS);
		}
	}

	/** Gives what is still alive in it time to shut down, then removes the container. */
	async function close(user: string, state: ContainerState): Promise<void> {
		const name = containerNameFor(user);
		if (state === "paused") await run([engine, "unpause", name]);
		if (state !== "stopped") await run([engine, "stop", "-t", String(STOP_GRACE_SECONDS), name]);
		await must([engine, "rm", "--force", name]);
	}

	async function ensure(spec: PersonHostSpec): Promise<{ socketPath: string }> {
		validateSpec(spec, socketRoot);
		await requireSupport();
		const user = spec.osUser;
		const uid = String(hostUid);
		await must(["install", "-d", "-m", "0700", socketRoot]);
		await must(["install", "-d", "-m", "0700", "-o", uid, "-g", uid, dirname(spec.socketPath)]);
		for (const argv of installGatewaySecret(
			spec.gatewaySecretFile,
			dirname(spec.socketPath),
			uid,
		)) {
			await must(argv);
		}
		if (!(await volumeExists(user))) {
			await must([
				engine,
				"volume",
				"create",
				"--label",
				`${CONTAINER_LABEL}=${user}`,
				volumeNameFor(user),
			]);
		}
		const state = await containerState(user);
		if (state === "paused") {
			await must([engine, "unpause", containerNameFor(user)]);
		} else if (state !== "running") {
			if (state !== null) await close(user, state);
			try {
				await fs.remove(spec.socketPath);
			} catch {
				refuse("SPAWNER_COMMAND_FAILED", "a stale socket could not be removed");
			}
			await must(runArgv(spec));
		}
		const held = heldSocketFor(dirname(spec.socketPath));
		if (!(await socketHeld(spec.socketPath, held))) {
			await run([engine, "rm", "--force", containerNameFor(user)]);
			refuse("SPAWNER_START_TIMEOUT", "the person's host did not open its socket in time");
		}
		return { socketPath: held };
	}

	async function status(personId: string): Promise<PersonHostStatus> {
		await requireSupport();
		const user = osUserForPerson(personId);
		const state = await containerState(user);
		if (state !== null) return state === "stopped" ? "stopped" : "running";
		return (await volumeExists(user)) ? "stopped" : "missing";
	}

	let address: Promise<string> | null = null;
	async function hostAddress(): Promise<string> {
		await requireSupport();
		const network = options.network ?? DEFAULT_NETWORK[engine];
		const argv = [engine, "network", "inspect", "--format", GATEWAY_FORMAT[engine], network];
		address ??= must(argv).then((result) => parseNetworkGateway(result.stdout));
		return address.catch((error: unknown) => {
			address = null;
			throw error;
		});
	}

	return {
		kind: "container",
		hostAddress,
		ensure: (spec) => serial(spec.personId, () => ensure(spec)),
		stop: (personId) =>
			serial(personId, async () => {
				await requireSupport();
				const user = osUserForPerson(personId);
				const state = await containerState(user);
				if (state !== null) await close(user, state);
			}),
		status,
	};
}
