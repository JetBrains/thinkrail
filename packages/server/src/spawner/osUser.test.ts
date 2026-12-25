import { afterEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import {
	type CommandResult,
	type CommandRunner,
	createOsUserSpawner,
	heldSocketFor,
	holdSocket,
	nodeSpawnerFs,
	OS_USER_PATTERN,
	osUserForPerson,
	runtimeDirFor,
	SOCKET_TIMEOUT_MS,
	type SpawnerFileStat,
	type SpawnerFs,
} from "./osUser";
import type { PersonHostSpec } from "./spawner";

const BINARY = "/opt/thinkrail/bin/thinkrail";
const PERSON = "person-olya";
const USER = osUserForPerson(PERSON);
const UNIT = `thinkrail-host-${USER}`;
const SOCKET = `${runtimeDirFor(USER)}/host.sock`;
const HELD = `/run/thinkrail/${USER}.sock`;
const LINK = `/var/lib/thinkrail-gateway/links/${USER}.json`;

const installed = async (args: string[]): Promise<CommandResult> => {
	const done = Bun.spawnSync(["install", ...args]);
	return { exitCode: done.exitCode, stdout: "", stderr: done.stderr.toString() };
};

const ok = (stdout = ""): CommandResult => ({ exitCode: 0, stdout, stderr: "" });

interface WorldOptions {
	platform?: NodeJS.Platform;
	systemd?: boolean;
	systemdRun?: boolean;
	hostOpensSocket?: (uid: number) => SpawnerFileStat | null;
	useraddFails?: string;
	uids?: Record<string, number>;
	/** How many rounds of KILL the person's processes take. */
	kills?: number;
	usermodFails?: boolean;
	/** Runs the command that closes a person's folders for real, below a directory of the test's own. */
	closeFolders?: (args: string[]) => Promise<CommandResult>;
	/** Runs `install` for real, below a directory of the test's own. */
	install?: (args: string[]) => Promise<CommandResult>;
}

function world(options: WorldOptions = {}) {
	const users = new Map<string, number>(Object.entries(options.uids ?? {}));
	const units = new Map<string, string>();
	const files = new Map<string, SpawnerFileStat>();
	const calls: string[][] = [];
	let clock = 0;
	let systemdRun = options.systemdRun !== false;
	let nextUid = 1001;
	let kills = options.kills ?? 1;
	const opens = options.hostOpensSocket ?? ((uid) => ({ uid, mode: 0o600, isSocket: true }));

	const flag = (argv: readonly string[], name: string) =>
		argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";

	const run: CommandRunner = async (argv) => {
		calls.push([...argv]);
		const [command, ...args] = argv;
		if (command === "systemd-run") {
			if (!systemdRun) return { exitCode: null, stdout: "", stderr: "" };
			if (args[0] === "--version") return ok("systemd 255 (255.4-1)\n");
			units.set(flag(argv, "unit"), "active");
			const socket = argv[argv.indexOf("--socket") + 1] ?? "";
			const opened = opens(users.get(flag(argv, "uid")) ?? -1);
			if (opened) files.set(socket, opened);
			return ok();
		}
		if (command === "getent") {
			const name = args[1] ?? "";
			const uid = users.get(name);
			if (uid === undefined) return { exitCode: 2, stdout: "", stderr: "" };
			return ok(`${name}:x:${uid}:${uid}::/home/${name}:/bin/bash\n`);
		}
		if (command === "useradd") {
			if (options.useraddFails) return { exitCode: 9, stdout: "", stderr: options.useraddFails };
			users.set(args.at(-1) ?? "", nextUid++);
			return ok();
		}
		if (command === "install") return options.install?.(args) ?? ok();
		if (command === "usermod" && options.usermodFails) {
			return { exitCode: 10, stdout: "", stderr: "usermod: cannot lock /etc/shadow" };
		}
		if (command === "pkill") {
			kills -= 1;
			return { exitCode: kills >= 0 ? 0 : 1, stdout: "", stderr: "" };
		}
		if (command === "setpriv" && args.includes("install")) {
			return options.closeFolders?.(args.slice(args.indexOf("install") + 1)) ?? ok();
		}
		if (["usermod", "loginctl", "crontab", "setpriv"].includes(command ?? "")) return ok();
		if (command === "systemctl") {
			const unit = args[1] ?? "";
			if (args[0] === "show") return ok(`ActiveState=${units.get(unit) ?? "inactive"}\n`);
			if (args[0] === "stop") {
				units.set(unit, "inactive");
				return ok();
			}
		}
		return { exitCode: null, stdout: "", stderr: "" };
	};

	const fs: SpawnerFs = {
		stat: async (path) =>
			path === "/run/systemd/system" && options.systemd !== false
				? { uid: 0, mode: 0o755, isSocket: false }
				: (files.get(path) ?? null),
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

	const spawner = createOsUserSpawner({
		run,
		thinkrailBinary: BINARY,
		platform: options.platform ?? "linux",
		fs,
		now: () => clock,
		sleep: async (ms) => {
			clock += ms;
		},
	});
	return {
		spawner,
		calls,
		users,
		units,
		files,
		clock: () => clock,
		advance: (ms: number) => {
			clock += ms;
		},
		setSystemdRun: (up: boolean) => {
			systemdRun = up;
		},
	};
}

const spec = (overrides: Partial<PersonHostSpec> = {}): PersonHostSpec => ({
	personId: PERSON,
	osUser: USER,
	socketPath: SOCKET,
	dataDir: `/home/${USER}/.thinkrail`,
	gatewaySecretFile: LINK,
	env: {},
	...overrides,
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
	try {
		await work;
		return undefined;
	} catch (error) {
		return errorCodeOf(error) ?? String(error);
	}
}

const startArgv = (env: string[] = []) => [
	"systemd-run",
	`--uid=${USER}`,
	`--gid=${USER}`,
	`--unit=${UNIT}`,
	"--collect",
	"--property=Restart=on-failure",
	"--setenv=SHELL=/bin/bash",
	...env,
	`--setenv=THINKRAIL_DATA_DIR=/home/${USER}/.thinkrail`,
	"--",
	BINARY,
	"serve",
	"--port",
	"0",
	"--socket",
	SOCKET,
	"--gateway-secret-file",
	`/run/thinkrail/${USER}.gateway/gateway-secret`,
];

const closeFolders = [
	"setpriv",
	`--reuid=${USER}`,
	`--regid=${USER}`,
	"--clear-groups",
	"install",
	"-d",
	"-m",
	"0700",
	"--",
	`/home/${USER}`,
	`/home/${USER}/.thinkrail`,
];

const installLink = [
	["install", "-d", "-m", "0755", `/run/thinkrail/${USER}.gateway`],
	[
		"install",
		"-m",
		"0600",
		"-o",
		USER,
		"-g",
		USER,
		LINK,
		`/run/thinkrail/${USER}.gateway/gateway-secret`,
	],
];

describe("osUserForPerson", () => {
	test("derives a valid, collision-free tr- user name from any id", () => {
		const names = ["olya", "Olya", "a;rm -rf /", "x".repeat(500), "😀"].map(osUserForPerson);
		for (const name of names) expect(name).toMatch(OS_USER_PATTERN);
		expect(new Set(names).size).toBe(names.length);
		expect(osUserForPerson("olya")).toBe(osUserForPerson("olya"));
		expect(osUserForPerson("olya")).toHaveLength(27);
	});

	test("refuses an empty id", () => {
		expect(() => osUserForPerson("")).toThrow();
	});
});

describe("createOsUserSpawner", () => {
	test("provisions a new person: user, runtime dir, transient unit, socket", async () => {
		const { spawner, calls } = world();

		expect(await spawner.ensure(spec())).toEqual({ socketPath: HELD });
		expect(calls).toEqual([
			["systemd-run", "--version"],
			["getent", "passwd", USER],
			["useradd", "--create-home", "--shell", "/usr/sbin/nologin", "--user-group", USER],
			["getent", "passwd", USER],
			closeFolders,
			["install", "-d", "-m", "0755", "/run/thinkrail"],
			["install", "-d", "-m", "0700", "-o", USER, "-g", USER, `/run/thinkrail/${USER}`],
			...installLink,
			["systemctl", "show", UNIT, "--property=ActiveState"],
			startArgv(),
		]);
		expect(spawner.kind).toBe("os-user");
	});

	test("ensure is idempotent: a running host is neither re-created nor restarted", async () => {
		const { spawner, calls } = world();
		await spawner.ensure(spec());
		calls.length = 0;

		expect(await spawner.ensure(spec())).toEqual({ socketPath: HELD });
		expect(calls).toEqual([
			["getent", "passwd", USER],
			closeFolders,
			["install", "-d", "-m", "0755", "/run/thinkrail"],
			["install", "-d", "-m", "0700", "-o", USER, "-g", USER, `/run/thinkrail/${USER}`],
			...installLink,
			["systemctl", "show", UNIT, "--property=ActiveState"],
		]);
	});

	test("restarts a stopped host after removing its stale socket", async () => {
		const { spawner, calls, files } = world();
		await spawner.ensure(spec());
		await spawner.stop(PERSON);
		files.set(SOCKET, { uid: 9999, mode: 0o666, isSocket: true });
		calls.length = 0;

		await spawner.ensure(spec());
		expect(calls.filter(([command]) => command === "systemd-run")).toEqual([startArgv()]);
		expect(files.get(SOCKET)?.uid).toBe(1001);
		expect(files.get(HELD)?.uid).toBe(1001);
	});

	test("concurrent ensures for one person provision it once", async () => {
		const { spawner, calls } = world();

		await Promise.all([spawner.ensure(spec()), spawner.ensure(spec())]);
		expect(calls.filter(([command]) => command === "useradd")).toHaveLength(1);
		expect(
			calls.filter(([command, flag]) => command === "systemd-run" && flag !== "--version"),
		).toHaveLength(1);
	});

	test("passes the environment as sorted argv entries, verbatim", async () => {
		const { spawner, calls } = world();

		await spawner.ensure(
			spec({ env: { ZED: "a b; $(id)", ANTHROPIC_BASE_URL: "http://gw/models" } }),
		);
		expect(calls.at(-1)).toEqual(
			startArgv(["--setenv=ANTHROPIC_BASE_URL=http://gw/models", "--setenv=ZED=a b; $(id)"]),
		);
	});

	test("refuses a forged or unsafe spec before running anything", async () => {
		const { spawner, calls } = world();
		const bad: Partial<PersonHostSpec>[] = [
			{ osUser: "a;rm -rf" },
			{ osUser: `${USER};rm -rf /` },
			{ osUser: "root" },
			{ osUser: USER.toUpperCase() },
			{ osUser: osUserForPerson("someone-else") },
			{ personId: "" },
			{ socketPath: "/tmp/host.sock" },
			{ socketPath: `/run/thinkrail/${USER}/../${osUserForPerson("x")}/host.sock` },
			{ socketPath: `/run/thinkrail/${USER}/nested/host.sock` },
			{ socketPath: "host.sock" },
			{ dataDir: "relative/data" },
			{ dataDir: `/home/${USER}/../other` },
			{ gatewaySecretFile: "links/olya.json" },
			{ env: { "A=B": "x" } },
			{ env: { THINKRAIL_DATA_DIR: "/elsewhere" } },
			{ env: { OK: "line\nbreak" } },
		];

		for (const overrides of bad) {
			expect(await codeOf(spawner.ensure(spec(overrides)))).toBe("SPAWNER_INVALID_SPEC");
		}
		expect(calls).toEqual([]);
	});

	test("refuses a user that resolves to uid 0", async () => {
		const { spawner, calls } = world({ uids: { [USER]: 0 } });

		expect(await codeOf(spawner.ensure(spec()))).toBe("SPAWNER_INVALID_SPEC");
		expect(calls.some(([command]) => command === "install")).toBe(false);
	});

	test("reports unsupported instead of improvising", async () => {
		for (const options of [
			{ platform: "darwin" as const },
			{ platform: "win32" as const },
			{ systemd: false },
			{ systemdRun: false },
		]) {
			const { spawner, calls } = world(options);
			expect(await codeOf(spawner.ensure(spec()))).toBe("SPAWNER_UNSUPPORTED");
			expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
			expect(await codeOf(spawner.stop(PERSON))).toBe("SPAWNER_UNSUPPORTED");
			expect(
				calls.every(([command, flag]) => command === "systemd-run" && flag === "--version"),
			).toBe(true);
		}
	});

	test("a failed support check is asked again after a short pause", async () => {
		const { spawner, calls, advance, setSystemdRun } = world({ systemdRun: false });
		const checks = () => calls.filter(([command]) => command === "systemd-run").length;
		expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
		expect(await codeOf(spawner.status(PERSON))).toBe("SPAWNER_UNSUPPORTED");
		expect(checks()).toBe(1);
		setSystemdRun(true);
		advance(1_000);
		expect(await codeOf(spawner.status(PERSON))).toBeUndefined();
		expect(checks()).toBe(2);
		await spawner.status(PERSON);
		expect(checks()).toBe(2);
	});

	test("gives up after 15 s without a socket and stops the unit", async () => {
		const { spawner, calls, units, clock } = world({ hostOpensSocket: () => null });

		expect(await codeOf(spawner.ensure(spec()))).toBe("SPAWNER_START_TIMEOUT");
		expect(clock()).toBeGreaterThanOrEqual(SOCKET_TIMEOUT_MS);
		expect(clock()).toBeLessThan(SOCKET_TIMEOUT_MS + 1_000);
		expect(calls.at(-1)).toEqual(["systemctl", "stop", UNIT]);
		expect(units.get(UNIT)).toBe("inactive");
	});

	test("accepts only a 0600-style socket owned by the person", async () => {
		for (const opened of [
			(uid: number) => ({ uid, mode: 0o666, isSocket: true }),
			() => ({ uid: 4242, mode: 0o600, isSocket: true }),
			(uid: number) => ({ uid, mode: 0o600, isSocket: false }),
		]) {
			const { spawner, files } = world({ hostOpensSocket: opened });
			expect(await codeOf(spawner.ensure(spec()))).toBe("SPAWNER_START_TIMEOUT");
			expect([...files.keys()]).toEqual([SOCKET]);
		}
	});

	test("a failed command is a coded failure carrying its stderr", async () => {
		const { spawner } = world({
			useraddFails: "useradd: cannot lock /etc/passwd; try again later.",
		});

		const failure = spawner.ensure(spec());
		expect(await codeOf(failure)).toBe("SPAWNER_COMMAND_FAILED");
		await expect(failure).rejects.toThrow(
			"useradd --create-home exited 9: useradd: cannot lock /etc/passwd",
		);
	});

	test("a home that stays open to others is said as such, and its host is not started", async () => {
		const refused = { exitCode: 1, stdout: "", stderr: "install: cannot change permissions" };
		const { spawner, calls } = world({ closeFolders: async () => refused });

		const failure = spawner.ensure(spec());
		expect(await codeOf(failure)).toBe("SPAWNER_HOME_OPEN");
		await expect(failure).rejects.toThrow("cannot change permissions");
		expect(calls.at(-1)).toEqual(closeFolders);
	});

	test("status tells missing, stopped and running apart; stop only stops a running host", async () => {
		const { spawner, calls } = world();
		expect(await spawner.status(PERSON)).toBe("missing");
		await spawner.ensure(spec());
		expect(await spawner.status(PERSON)).toBe("running");

		await spawner.stop(PERSON);
		expect(await spawner.status(PERSON)).toBe("stopped");
		calls.length = 0;
		await spawner.stop(PERSON);
		expect(calls).toEqual([["systemctl", "show", UNIT, "--property=ActiveState"]]);
	});

	test("stop waits for a host that is still shutting down", async () => {
		const { spawner, units } = world();
		await spawner.ensure(spec());
		units.set(UNIT, "deactivating");
		await spawner.stop(PERSON);
		expect(units.get(UNIT)).toBe("inactive");
	});

	const closing = [
		["loginctl", "disable-linger", USER],
		["loginctl", "terminate-user", USER],
		["pkill", "--signal", "KILL", "--uid", USER],
		["pkill", "--signal", "KILL", "--uid", USER],
		["crontab", "-u", USER, "-l"],
		["crontab", "-u", USER, "-r"],
		[
			"setpriv",
			`--reuid=${USER}`,
			`--regid=${USER}`,
			"--clear-groups",
			"rm",
			"-f",
			"--",
			`/home/${USER}/.ssh/authorized_keys`,
			`/home/${USER}/.ssh/authorized_keys2`,
		],
	];

	test("a removed person's account is closed: expired, no processes, timed jobs or SSH keys left", async () => {
		const { spawner, calls } = world();
		await spawner.ensure(spec());
		calls.length = 0;

		await spawner.retire?.(PERSON);
		expect(calls).toEqual([
			["getent", "passwd", USER],
			["usermod", "--expiredate", "1", USER],
			["systemctl", "show", UNIT, "--property=ActiveState"],
			["systemctl", "stop", UNIT],
			...closing,
		]);
	});

	test("closing an account goes on past a step that fails, and reports it", async () => {
		const { spawner, calls } = world({ usermodFails: true });
		await spawner.ensure(spec());

		expect(await codeOf(spawner.retire?.(PERSON) ?? Promise.resolve())).toBe(
			"SPAWNER_COMMAND_FAILED",
		);
		expect(calls.slice(-closing.length)).toEqual(closing);

		const stubborn = world({ kills: 1_000 });
		await stubborn.spawner.ensure(spec());
		expect(await codeOf(stubborn.spawner.retire?.(PERSON) ?? Promise.resolve())).toBe(
			"SPAWNER_COMMAND_FAILED",
		);
	});

	test("closing an account never touches root, nor a person who has no account", async () => {
		const root = world({ uids: { [USER]: 0 } });
		expect(await codeOf(root.spawner.retire?.(PERSON) ?? Promise.resolve())).toBe(
			"SPAWNER_INVALID_SPEC",
		);
		const none = world();
		await none.spawner.retire?.(PERSON);
		for (const { calls } of [root, none]) {
			expect(calls.map(([command]) => command)).toEqual(["systemd-run", "getent"]);
		}
	});

	test("refuses a relative thinkrail binary", () => {
		expect(() =>
			createOsUserSpawner({
				run: async () => ok(),
				thinkrailBinary: "thinkrail",
				platform: "linux",
			}),
		).toThrow();
	});
});

describe.skipIf(process.platform !== "linux")("a person's folders", () => {
	test("a home that was open to everybody is closed at the next start, its data folder too", async () => {
		const root = mkdtempSync(join(tmpdir(), "trsp-"));
		try {
			const home = join(root, "home", USER);
			const chats = join(home, ".thinkrail", "chats");
			mkdirSync(chats, { recursive: true });
			for (const dir of [home, join(home, ".thinkrail"), chats]) chmodSync(dir, 0o755);
			const { spawner } = world({
				uids: { [USER]: 1001 },
				closeFolders: (args) =>
					installed(args.map((arg) => (arg.startsWith("/") ? join(root, arg) : arg))),
			});
			await spawner.ensure(spec());

			const mode = (dir: string) => statSync(dir).mode & 0o777;
			expect(mode(home)).toBe(0o700);
			expect(mode(join(home, ".thinkrail"))).toBe(0o700);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe.skipIf(process.platform !== "linux")("the gateway link", () => {
	test("a link the person leaves in their own directory never redirects root's write", async () => {
		const root = mkdtempSync(join(tmpdir(), "trsp-"));
		try {
			const source = join(root, "link.json");
			writeFileSync(source, "secret");
			const person = join(root, runtimeDirFor(USER));
			const rootOnly = join(root, "root-only");
			for (const dir of [person, rootOnly]) mkdirSync(dir, { recursive: true });
			symlinkSync(rootOnly, join(person, "gateway-secret"));

			const written: string[] = [];
			const { spawner } = world({
				install: async (args) => {
					const plain = args.filter(
						(arg, i) => !/^-[og]$/.test(arg) && !/^-[og]$/.test(args[i - 1] ?? ""),
					);
					const target = join(root, plain.pop() ?? "");
					written.push(target);
					return installed([...plain, target]);
				},
			});
			await spawner.ensure(spec({ gatewaySecretFile: source }));

			expect(readdirSync(rootOnly)).toEqual([]);
			expect(written.filter((path) => path.startsWith(`${person}/`))).toEqual([]);
			expect(readFileSync(written.at(-1) ?? "", "utf8")).toBe("secret");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe.skipIf(process.platform === "win32")("nodeSpawnerFs", () => {
	let dir = "";
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("lstats a socket and removes it, ignoring an absent file", async () => {
		dir = mkdtempSync(join(tmpdir(), "trsp-"));
		const path = join(dir, "host.sock");
		const server = Bun.serve({ unix: path, fetch: () => new Response("") });
		try {
			expect(await nodeSpawnerFs.stat(path)).toMatchObject({
				uid: process.getuid?.(),
				isSocket: true,
			});
		} finally {
			server.stop(true);
		}
		await nodeSpawnerFs.remove(path);
		await nodeSpawnerFs.remove(path);
		expect(await nodeSpawnerFs.stat(path)).toBeNull();
	});
});

describe.skipIf(process.platform !== "linux")("holdSocket", () => {
	const uid = process.getuid?.() ?? -1;
	let dir = "";
	const servers: { stop(force: boolean): void }[] = [];
	const serve = (path: string, name: string) => {
		servers.push(Bun.serve({ unix: path, fetch: () => new Response(name) }));
		chmodSync(path, 0o600);
	};
	const ask = async (path: string) => (await fetch("http://localhost/", { unix: path })).text();
	const setUp = () => {
		dir = mkdtempSync(join(tmpdir(), "trsp-"));
		const path = join(dir, "host.sock");
		const other = join(dir, "other.sock");
		serve(path, "own");
		serve(other, "other");
		const swap = () => {
			unlinkSync(path);
			symlinkSync(other, path);
		};
		return { path, held: heldSocketFor(join(dir, "person")), swap };
	};
	afterEach(() => {
		for (const server of servers.splice(0)) server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	});

	test("refuses a link in the socket's place and keeps what it held", async () => {
		const { path, held, swap } = setUp();
		expect(await holdSocket(nodeSpawnerFs, path, held, uid)).toBe(true);
		swap();

		expect(await holdSocket(nodeSpawnerFs, path, held, uid)).toBe(false);
		expect(await ask(held)).toBe("own");
		expect(await nodeSpawnerFs.stat(`${held}.new`)).toBeNull();
	});

	test("holds what it checked when the path is swapped in between", async () => {
		const { path, held, swap } = setUp();
		const swapsAfterLink: SpawnerFs = {
			...nodeSpawnerFs,
			link: async (from, name) => {
				await nodeSpawnerFs.link(from, name);
				swap();
			},
		};

		expect(await holdSocket(swapsAfterLink, path, held, uid)).toBe(true);
		expect(await ask(held)).toBe("own");
	});

	test("refuses a socket that somebody else owns", async () => {
		const { path, held } = setUp();
		expect(await holdSocket(nodeSpawnerFs, path, held, uid + 1)).toBe(false);
		expect(await nodeSpawnerFs.stat(held)).toBeNull();
	});
});
