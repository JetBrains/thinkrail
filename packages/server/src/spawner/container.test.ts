import { describe, expect, test } from "bun:test";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import {
	CONTAINER_HOME,
	type ContainerSpawnerOptions,
	containerNameFor,
	createContainerSpawner,
	parseContainerState,
	parseNetworkGateway,
	volumeNameFor,
} from "./container";
import {
	type CommandResult,
	type CommandRunner,
	osUserForPerson,
	SOCKET_TIMEOUT_MS,
	type SpawnerFileStat,
	type SpawnerFs,
} from "./osUser";
import { createSpawner, isSpawnerKind } from "./select";
import type { PersonHostSpec } from "./spawner";

const IMAGE = "ghcr.io/jetbrains/thinkrail-host:1.2.3";
const ROOT = "/run/thinkrail-containers";
const PERSON = "person-olya";
const USER = osUserForPerson(PERSON);
const NAME = containerNameFor(USER);
const VOLUME = volumeNameFor(USER);
const SOCKET = `${ROOT}/${USER}/host.sock`;
const HELD = `${ROOT}/${USER}.sock`;

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });
const noSuch = (what: string): CommandResult => ({
	exitCode: 1,
	stdout: "",
	stderr: `Error: No such ${what}: x\n`,
});

interface WorldOptions {
	engine?: "docker" | "podman";
	platform?: NodeJS.Platform;
	engineUp?: boolean;
	hostOpensSocket?: SpawnerFileStat | null;
	containers?: Record<string, string>;
	volumes?: string[];
	stopFails?: boolean;
	files?: Record<string, SpawnerFileStat>;
	/** `network inspect`'s answer per network name. */
	networks?: Record<string, string>;
	options?: Partial<ContainerSpawnerOptions>;
}

function world(options: WorldOptions = {}) {
	const engine = options.engine ?? "docker";
	const containers = new Map<string, string>(Object.entries(options.containers ?? {}));
	const volumes = new Set<string>(options.volumes ?? []);
	const files = new Map<string, SpawnerFileStat>(Object.entries(options.files ?? {}));
	const calls: string[][] = [];
	let clock = 0;
	let engineUp = options.engineUp !== false;
	const opens =
		options.hostOpensSocket === undefined
			? { uid: 1000, mode: 0o600, isSocket: true }
			: options.hostOpensSocket;

	const run: CommandRunner = async (argv) => {
		calls.push([...argv]);
		const [command, ...args] = argv;
		if (command === "install") return ok();
		if (command !== engine) return { exitCode: null, stdout: "", stderr: "" };
		const [verb, sub] = args;
		if (verb === "version") {
			return !engineUp
				? { exitCode: 1, stdout: "", stderr: "Cannot connect to the daemon" }
				: ok("24.0.7\n");
		}
		if (verb === "container" && sub === "inspect") {
			const state = containers.get(argv.at(-1) ?? "");
			return state === undefined ? noSuch("container") : ok(`${state}\n`);
		}
		if (verb === "volume" && sub === "inspect") {
			const name = argv.at(-1) ?? "";
			return volumes.has(name) ? ok(`${name}\n`) : noSuch("volume");
		}
		if (verb === "network" && sub === "inspect") {
			const answer = options.networks?.[argv.at(-1) ?? ""];
			return answer === undefined ? noSuch("network") : ok(answer);
		}
		if (verb === "volume" && sub === "create") {
			volumes.add(argv.at(-1) ?? "");
			return ok();
		}
		if (verb === "stop") {
			const name = argv.at(-1) ?? "";
			if (options.stopFails) return { exitCode: 1, stdout: "", stderr: "cannot stop container" };
			containers.set(name, "exited");
			return ok();
		}
		if (verb === "unpause") {
			containers.set(argv.at(-1) ?? "", "running");
			return ok();
		}
		if (verb === "rm") {
			containers.delete(argv.at(-1) ?? "");
			return ok();
		}
		if (verb === "run") {
			containers.set(args[args.indexOf("--name") + 1] ?? "", "running");
			if (opens) files.set(SOCKET, opens);
			return ok("c0ffee\n");
		}
		return { exitCode: 1, stdout: "", stderr: "unexpected" };
	};

	const fs: SpawnerFs = {
		stat: async (path) => files.get(path) ?? null,
		remove: async (path) => {
			files.delete(path);
		},
		link: async (path, name) => {
			const file = files.get(path);
			if (file) files.set(name, file);
		},
		rename: async (from, to) => {
			const file = files.get(from);
			if (file) files.set(to, file);
			files.delete(from);
		},
	};

	const spawner = createContainerSpawner({
		engine,
		image: IMAGE,
		run,
		socketRoot: ROOT,
		platform: options.platform ?? "linux",
		fs,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
		...options.options,
	});
	return {
		spawner,
		calls,
		containers,
		volumes,
		files,
		clock: () => clock,
		advance: (ms: number) => {
			clock += ms;
		},
		setEngineUp: (up: boolean) => {
			engineUp = up;
		},
	};
}

const spec = (overrides: Partial<PersonHostSpec> = {}): PersonHostSpec => ({
	personId: PERSON,
	osUser: USER,
	socketPath: SOCKET,
	dataDir: `${CONTAINER_HOME}/.thinkrail`,
	gatewaySecretFile: `/var/lib/thinkrail/gateway/links/${USER}.json`,
	env: {},
	...overrides,
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
	try {
		await work;
		return undefined;
	} catch (error) {
		return errorCodeOf(error);
	}
}

function codeOfSync(work: () => unknown): string | undefined {
	try {
		work();
		return undefined;
	} catch (error) {
		return errorCodeOf(error);
	}
}

const runCall = (calls: string[][]) => calls.find((argv) => argv[1] === "run");

describe("ensure", () => {
	test("provisions the socket directory and volume, then runs a locked-down container", async () => {
		const { spawner, calls } = world();
		expect(
			await spawner.ensure(spec({ env: { ZED: "z", API_URL: "https://gw.example/llm" } })),
		).toEqual({ socketPath: HELD });
		expect(calls.slice(0, 8)).toEqual([
			["docker", "version"],
			["install", "-d", "-m", "0700", ROOT],
			["install", "-d", "-m", "0700", "-o", "1000", "-g", "1000", `${ROOT}/${USER}`],
			["install", "-d", "-m", "0755", `${ROOT}/${USER}.gateway`],
			[
				"install",
				"-m",
				"0600",
				"-o",
				"1000",
				"-g",
				"1000",
				`/var/lib/thinkrail/gateway/links/${USER}.json`,
				`${ROOT}/${USER}.gateway/gateway-secret`,
			],
			["docker", "volume", "inspect", "--format", "{{.Name}}", VOLUME],
			["docker", "volume", "create", "--label", `ai.thinkrail.host=${USER}`, VOLUME],
			["docker", "container", "inspect", "--format", "{{.State.Status}}", NAME],
		]);
		expect(runCall(calls)).toEqual([
			"docker",
			"run",
			"--detach",
			"--name",
			NAME,
			"--label",
			`ai.thinkrail.host=${USER}`,
			"--user",
			"1000:1000",
			"--read-only",
			"--tmpfs",
			"/tmp:rw,nosuid,nodev,size=1g",
			"--tmpfs",
			"/var/tmp:rw,nosuid,nodev,size=256m",
			"--cap-drop",
			"ALL",
			"--security-opt",
			"no-new-privileges",
			"--cpus=2",
			"--memory=4096m",
			"--memory-swap=4096m",
			"--pids-limit=1024",
			"--restart",
			"on-failure",
			"--volume",
			`${VOLUME}:${CONTAINER_HOME}`,
			"--volume",
			`${ROOT}/${USER}:/run/thinkrail`,
			"--volume",
			`${ROOT}/${USER}.gateway:/run/thinkrail-gateway:ro`,
			"--env",
			"API_URL=https://gw.example/llm",
			"--env",
			"ZED=z",
			"--env",
			`THINKRAIL_DATA_DIR=${CONTAINER_HOME}/.thinkrail`,
			IMAGE,
			"serve",
			"--port",
			"0",
			"--socket",
			"/run/thinkrail/host.sock",
			"--gateway-secret-file",
			"/run/thinkrail-gateway/gateway-secret",
		]);
		expect(calls.flat()).not.toContain("--network=host");
		expect(calls.flat()).not.toContain("--privileged");
	});

	test("podman gets a user namespace of its own and idmapped mounts, unless turned off", async () => {
		const podman = world({ engine: "podman" });
		await podman.spawner.ensure(spec());
		const argv = runCall(podman.calls) ?? [];
		expect(argv).toContain("--userns=auto");
		expect(argv).toContain(`${VOLUME}:${CONTAINER_HOME}:idmap`);
		expect(argv).toContain(`${ROOT}/${USER}:/run/thinkrail:idmap`);
		expect(argv).toContain(`${ROOT}/${USER}.gateway:/run/thinkrail-gateway:ro,idmap`);

		const plain = world({ engine: "podman", options: { userNamespace: false } });
		await plain.spawner.ensure(spec());
		expect(runCall(plain.calls)).not.toContain("--userns=auto");
		expect(world().spawner.kind).toBe("container");
	});

	test("limits and the network come from the options", async () => {
		const { spawner, calls } = world({
			options: { cpus: 1.5, memoryMiB: 2048, pidsLimit: 256, network: "thinkrail-people" },
		});
		await spawner.ensure(spec());
		const argv = runCall(calls) ?? [];
		expect(argv).toContain("--cpus=1.5");
		expect(argv).toContain("--memory=2048m");
		expect(argv).toContain("--memory-swap=2048m");
		expect(argv).toContain("--pids-limit=256");
		expect(argv.slice(argv.indexOf("--network"), argv.indexOf("--network") + 2)).toEqual([
			"--network",
			"thinkrail-people",
		]);
	});

	test("is idempotent: a running container and an existing volume are left as they are", async () => {
		const { spawner, calls } = world();
		await spawner.ensure(spec());
		calls.length = 0;
		await spawner.ensure(spec());
		expect(calls.some((argv) => argv[1] === "run" || argv[1] === "rm")).toBe(false);
		expect(calls.some((argv) => argv[2] === "create")).toBe(false);
	});

	test("a stopped container is replaced by a fresh one from the current image", async () => {
		const { spawner, calls, files } = world({
			containers: { [NAME]: "exited" },
			volumes: [VOLUME],
		});
		files.set(SOCKET, { uid: 1000, mode: 0o600, isSocket: true });
		await spawner.ensure(spec());
		const verbs = calls.map((argv) => argv.slice(0, 3).join(" "));
		expect(verbs.indexOf("docker rm --force")).toBeLessThan(
			verbs.findIndex((verb) => verb.startsWith("docker run")),
		);
		expect(calls.some((argv) => argv[2] === "create")).toBe(false);
	});

	test("concurrent calls for one person run once", async () => {
		const { spawner, calls } = world();
		await Promise.all([spawner.ensure(spec()), spawner.ensure(spec())]);
		expect(calls.filter((argv) => argv[1] === "run")).toHaveLength(1);
	});

	test("waits for a socket the container's user owns with no group or other bits", async () => {
		const loose = world({ hostOpensSocket: { uid: 1000, mode: 0o666, isSocket: true } });
		expect(await codeOf(loose.spawner.ensure(spec()))).toBe("SPAWNER_START_TIMEOUT");
		expect(loose.clock()).toBeGreaterThanOrEqual(SOCKET_TIMEOUT_MS);
		expect(loose.calls.at(-1)).toEqual(["docker", "rm", "--force", NAME]);

		const foreign = world({ hostOpensSocket: { uid: 0, mode: 0o600, isSocket: true } });
		expect(await codeOf(foreign.spawner.ensure(spec()))).toBe("SPAWNER_START_TIMEOUT");
		expect([...foreign.files.keys()]).toEqual([SOCKET]);

		const remapped = world({
			hostOpensSocket: { uid: 101_000, mode: 0o600, isSocket: true },
			options: { hostUid: 101_000 },
		});
		await remapped.spawner.ensure(spec());
		expect(remapped.calls[2]).toEqual([
			"install",
			"-d",
			"-m",
			"0700",
			"-o",
			"101000",
			"-g",
			"101000",
			`${ROOT}/${USER}`,
		]);
	});

	test("a failing engine command names itself", async () => {
		const { spawner } = world({
			options: {
				run: async (argv) =>
					argv[1] === "version"
						? ok()
						: argv[0] === "install"
							? { exitCode: 1, stdout: "", stderr: "install: cannot change owner\n" }
							: ok(),
			},
		});
		try {
			await spawner.ensure(spec());
			throw new Error("ensure resolved");
		} catch (error) {
			expect(errorCodeOf(error)).toBe("SPAWNER_COMMAND_FAILED");
			expect((error as Error).message).toBe("install -d exited 1: install: cannot change owner");
		}
	});
});

describe("validation", () => {
	test.each([
		["an OS user that is not the derived one", { osUser: "tr-0123456789abcdef01234567" }],
		["an injected OS user", { osUser: `${USER} --privileged` }],
		["a socket outside the person's directory", { socketPath: `${ROOT}/host.sock` }],
		["another person's socket directory", { socketPath: `${ROOT}/tr-aaaa/host.sock` }],
		["a traversing socket path", { socketPath: `${ROOT}/${USER}/../x/host.sock` }],
		["a socket name that reads as a flag", { socketPath: `${ROOT}/${USER}/-v` }],
		["a data directory outside the home", { dataDir: "/var/lib/thinkrail" }],
		["a home-prefixed sibling", { dataDir: `${CONTAINER_HOME}2/data` }],
		["a relative data directory", { dataDir: "home/thinkrail" }],
		["a relative gateway secret file", { gatewaySecretFile: "links/olya.json" }],
		["an env name with a flag", { env: { "--privileged": "1" } }],
		["an env value with a newline", { env: { A: "1\n--privileged" } }],
		["the data directory as env", { env: { THINKRAIL_DATA_DIR: "/" } }],
	])("refuses %s before any command", async (_name, overrides) => {
		const { spawner, calls } = world();
		expect(await codeOf(spawner.ensure(spec(overrides as Partial<PersonHostSpec>)))).toBe(
			"SPAWNER_INVALID_SPEC",
		);
		expect(calls).toEqual([]);
	});

	test.each([
		["an engine other than docker or podman", { engine: "sh" }],
		["an image that reads as a flag", { image: "--privileged" }],
		["an image with a space", { image: "alpine sh" }],
		["an image with shell syntax", { image: "alpine;rm" }],
		["a relative socket root", { socketRoot: "run/thinkrail" }],
		["the filesystem root", { socketRoot: "/" }],
		["a socket root with a colon", { socketRoot: "/run/a:b" }],
		["a socket root with a comma", { socketRoot: "/run/a,b" }],
		["the host network", { network: "host" }],
		["another container's network", { network: "container:abc" }],
		["zero CPUs", { cpus: 0 }],
		["too little memory", { memoryMiB: 16 }],
		["a fractional process limit", { pidsLimit: 100.5 }],
		["root as the host uid", { hostUid: 0 }],
	])("refuses %s at construction", (_name, overrides) => {
		expect(
			codeOfSync(() =>
				createContainerSpawner({
					engine: "docker",
					image: IMAGE,
					run: async () => ok(),
					socketRoot: ROOT,
					...(overrides as Partial<ContainerSpawnerOptions>),
				}),
			),
		).toBe("SPAWNER_INVALID_SPEC");
	});

	test("accepts registries with ports, digests and nested paths", () => {
		for (const image of [
			"thinkrail-host:1.2.3-nightly.4",
			"localhost:5000/team/thinkrail-host:1.2.3",
			`registry.example.com/thinkrail@sha256:${"a".repeat(64)}`,
		]) {
			expect(() =>
				createContainerSpawner({
					engine: "podman",
					image,
					run: async () => ok(),
					socketRoot: ROOT,
				}),
			).not.toThrow();
		}
	});
});

describe("status and stop", () => {
	test("status reads the container, then the volume", async () => {
		expect(await world().spawner.status(PERSON)).toBe("missing");
		expect(await world({ volumes: [VOLUME] }).spawner.status(PERSON)).toBe("stopped");
		expect(await world({ containers: { [NAME]: "running" } }).spawner.status(PERSON)).toBe(
			"running",
		);
		expect(await world({ containers: { [NAME]: "exited" } }).spawner.status(PERSON)).toBe(
			"stopped",
		);
	});

	test("parses the engines' container states", () => {
		expect(parseContainerState("running\n")).toBe("running");
		expect(parseContainerState("restarting")).toBe("running");
		for (const state of ["created", "exited", "dead", "configured", "stopped"]) {
			expect(parseContainerState(state)).toBe("stopped");
		}
		expect(parseContainerState("paused")).toBe("paused");
		expect(parseContainerState("stopping")).toBe("closing");
		expect(parseContainerState("removing")).toBe("closing");
		expect(codeOfSync(() => parseContainerState("<no value>"))).toBe("SPAWNER_COMMAND_FAILED");
	});

	test("an inspect failure that is not a missing object is a command failure", async () => {
		const { spawner } = world({
			options: {
				run: async (argv) =>
					argv[1] === "version"
						? ok()
						: { exitCode: 1, stdout: "", stderr: "permission denied while connecting" },
			},
		});
		expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_COMMAND_FAILED");
	});

	test("an engine that went away is a command failure, not a missing container", async () => {
		const answering = (stderr: string) =>
			world({
				options: {
					run: async (argv) => (argv[1] === "version" ? ok() : { exitCode: 1, stdout: "", stderr }),
				},
			}).spawner;
		const gone = answering(
			"failed to connect to the docker API at unix:///var/run/docker.sock: dial unix /var/run/docker.sock: connect: no such file or directory",
		);
		expect(await codeOf(gone.status(PERSON))).toBe("SPAWNER_COMMAND_FAILED");
		expect(await codeOf(gone.stop(PERSON))).toBe("SPAWNER_COMMAND_FAILED");
		for (const missing of [
			"Error response from daemon: No such container: x",
			"Error response from daemon: get x: no such volume",
			"Error: inspecting object: no such container x",
			"Error: no such object: x",
		]) {
			expect(await answering(missing).status(PERSON)).toBe("missing");
		}
	});

	test("stop lets a running host shut down, then removes its container; one that will not stop is removed anyway", async () => {
		for (const stopFails of [false, true]) {
			const { spawner, calls, containers } = world({
				containers: { [NAME]: "running" },
				stopFails,
			});
			await spawner.stop(PERSON);
			expect(calls.slice(-2)).toEqual([
				["docker", "stop", "-t", "30", NAME],
				["docker", "rm", "--force", NAME],
			]);
			expect(containers.has(NAME)).toBe(false);
		}
		const exited = world({ containers: { [NAME]: "exited" } });
		await exited.spawner.stop(PERSON);
		expect(exited.calls.some((argv) => argv[1] === "stop")).toBe(false);
	});

	test("a paused host still counts as running: a start resumes it, a stop lets it shut down", async () => {
		const paused = () => world({ containers: { [NAME]: "paused" }, volumes: [VOLUME] });
		const changes = ({ calls }: ReturnType<typeof world>) =>
			calls.map((argv) => argv[1]).filter((verb) => /^(unpause|stop|rm|run)$/.test(verb ?? ""));

		const read = paused();
		expect(await read.spawner.status(PERSON)).toBe("running");
		expect(changes(read)).toEqual([]);

		const started = world({
			containers: { [NAME]: "paused" },
			volumes: [VOLUME],
			files: { [SOCKET]: { uid: 1000, mode: 0o600, isSocket: true } },
		});
		await started.spawner.ensure(spec());
		expect(changes(started)).toEqual(["unpause"]);

		const stopped = paused();
		await stopped.spawner.stop(PERSON);
		expect(changes(stopped)).toEqual(["unpause", "stop", "rm"]);
	});

	test("a host that is shutting down is not stopped yet: a start waits for its end", async () => {
		const { spawner, calls } = world({ containers: { [NAME]: "stopping" }, volumes: [VOLUME] });
		expect(await spawner.status(PERSON)).toBe("running");
		await spawner.ensure(spec());
		expect(
			calls.map((argv) => argv[1]).filter((verb) => /^(stop|rm|run)$/.test(verb ?? "")),
		).toEqual(["stop", "rm", "run"]);
	});

	test("stop removes the container and keeps the volume", async () => {
		const { spawner, calls, volumes } = world({
			containers: { [NAME]: "running" },
			volumes: [VOLUME],
		});
		await spawner.stop(PERSON);
		expect(calls.at(-1)).toEqual(["docker", "rm", "--force", NAME]);
		expect(volumes.has(VOLUME)).toBe(true);
		calls.length = 0;
		await spawner.stop(PERSON);
		expect(calls.some((argv) => argv[1] === "rm")).toBe(false);
	});

	test("outside Linux, or with the engine unreachable, every method is unsupported", async () => {
		for (const spawner of [
			world({ platform: "darwin" }).spawner,
			world({ engineUp: false }).spawner,
		]) {
			expect(await codeOf(spawner.ensure(spec()))).toBe("SPAWNER_UNSUPPORTED");
			expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
			expect(await codeOf(spawner.stop(PERSON))).toBe("SPAWNER_UNSUPPORTED");
		}
	});
});

describe("the support check", () => {
	test("a failed check is asked again after a short pause, so an engine that comes up late is used", async () => {
		const { spawner, calls, advance, setEngineUp } = world({ engineUp: false });
		const versions = () => calls.filter((argv) => argv[1] === "version").length;
		expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
		expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
		expect(versions()).toBe(1);
		setEngineUp(true);
		advance(1_000);
		expect(await spawner.status(PERSON)).toBe("missing");
		expect(versions()).toBe(2);
		await spawner.status(PERSON);
		expect(versions()).toBe(2);
	});
});

describe("the host side of the container network", () => {
	test("is the engine's own network's gateway, asked once with an argv format", async () => {
		const { spawner, calls } = world({ networks: { bridge: "172.17.0.1 \n" } });
		expect(await spawner.hostAddress?.()).toBe("172.17.0.1");
		expect(await spawner.hostAddress?.()).toBe("172.17.0.1");
		const inspects = calls.filter((argv) => argv[1] === "network");
		expect(inspects).toEqual([
			[
				"docker",
				"network",
				"inspect",
				"--format",
				"{{range .IPAM.Config}}{{.Gateway}} {{end}}",
				"bridge",
			],
		]);
	});

	test("podman's network, or the one the admin names, in that engine's format", async () => {
		const podman = world({ engine: "podman", networks: { podman: "10.88.0.1 " } });
		expect(await podman.spawner.hostAddress?.()).toBe("10.88.0.1");
		expect(podman.calls.find((argv) => argv[1] === "network")?.slice(3, 5)).toEqual([
			"--format",
			"{{range .Subnets}}{{.Gateway}} {{end}}",
		]);
		const named = world({
			networks: { "tr-hosts": "fd00::1 10.10.0.1 " },
			options: { network: "tr-hosts" },
		});
		expect(await named.spawner.hostAddress?.()).toBe("10.10.0.1");
	});

	test("never an unspecified, link-local or missing address; a failure is asked again", async () => {
		expect(parseNetworkGateway("fd00::1")).toBe("fd00::1");
		for (const answer of ["", "0.0.0.0 ::", "fe80::1", "not-an-ip"]) {
			expect(codeOfSync(() => parseNetworkGateway(answer))).toBe("SPAWNER_COMMAND_FAILED");
		}
		const networks: Record<string, string> = {};
		const { spawner } = world({ networks });
		expect(await codeOf(spawner.hostAddress?.() ?? Promise.resolve())).toBe(
			"SPAWNER_COMMAND_FAILED",
		);
		networks.bridge = "172.18.0.1";
		expect(await spawner.hostAddress?.()).toBe("172.18.0.1");
		expect(
			await codeOf(world({ platform: "darwin" }).spawner.hostAddress?.() ?? Promise.resolve()),
		).toBe("SPAWNER_UNSUPPORTED");
	});
});

describe("createSpawner", () => {
	test("builds the backend the setting names", () => {
		const run = async () => ok();
		expect(
			createSpawner("container", { engine: "docker", image: IMAGE, run, socketRoot: ROOT }).kind,
		).toBe("container");
		expect(
			createSpawner("os-user", { run, thinkrailBinary: "/opt/thinkrail/bin/thinkrail" }).kind,
		).toBe("os-user");
		expect(isSpawnerKind("container")).toBe(true);
		expect(isSpawnerKind("vm")).toBe(false);
	});
});
