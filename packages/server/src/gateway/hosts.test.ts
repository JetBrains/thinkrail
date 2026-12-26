import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayHostError, GatewaySpawnerSetting } from "@thinkrail/contracts";
import { CodedError, errorCodeOf } from "@thinkrail/shared/codedError";
import type { PeopleState } from "../people";
import type { HostSpawner } from "../spawner";
import { PersonHosts } from "./hosts";
import type { HostBackend } from "./spawnerSetting";
import { GatewayStore } from "./store";

const dir = mkdtempSync(join(tmpdir(), "trgh-"));
const servers: { stop(force: boolean): unknown }[] = [];
afterAll(() => {
	for (const server of servers) server.stop(true);
	rmSync(dir, { recursive: true, force: true });
});

function listen(answer: () => Response): string {
	const unix = join(dir, `${servers.length}.sock`);
	servers.push(Bun.serve({ unix, fetch: answer }));
	return unix;
}

const CONTAINERS: GatewaySpawnerSetting = {
	kind: "container",
	engine: "docker",
	image: "host:1",
};
const OS_USERS: GatewaySpawnerSetting = { kind: "os-user" };
const people = () => ({ store: { person: () => ({ name: "Ada" }) } }) as unknown as PeopleState;
let stores = 0;

/** A backend and a choice whose methods need their own object, as a class's do. */
class ClassBackend implements HostBackend {
	readonly #path = "";
	readonly spawner: HostSpawner;
	constructor(spawner: HostSpawner) {
		this.spawner = spawner;
	}
	personSocket() {
		return this.#path;
	}
	personDataDir() {
		return this.#path;
	}
}
class ClassChoice {
	readonly #make: (setting: GatewaySpawnerSetting) => HostBackend;
	constructor(make: (setting: GatewaySpawnerSetting) => HostBackend) {
		this.#make = make;
	}
	build(setting: GatewaySpawnerSetting) {
		return this.#make(setting);
	}
}

const removing = new Set<string>();

function hostsOver(
	sockets: string[],
	spawner: Partial<HostSpawner> = {},
	modelOrigin: () => Promise<string> = async () => "",
): PersonHosts {
	const store = new GatewayStore(join(dir, `store-${stores++}`));
	store.isBeingRemoved = (personId) => removing.has(personId);
	return new PersonHosts({
		backend: {
			setting: CONTAINERS,
			backend: {
				spawner: {
					kind: "test",
					ensure: async () => ({ socketPath: sockets.shift() ?? "" }),
					stop: async () => undefined,
					status: async () => "running",
					...spawner,
				},
				personSocket: () => "",
				personDataDir: () => "",
			},
		},
		store,
		people,
		env: {},
		modelOrigin,
		answerTimeoutMs: 200,
	});
}

test("a guest is refused, and nobody else is asked, when the owner's host redirects the question", async () => {
	const asked: string[] = [];
	const internal = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(req) {
			asked.push(req.url);
			return Response.json({ granted: true, invited: true });
		},
	});
	servers.push(internal);
	const hosts = hostsOver([listen(() => Response.redirect(internal.url.href, 302))]);

	expect(await hosts.guestOf("owner", "guest")).toEqual({ granted: false, invited: false });
	expect(asked).toEqual([]);
});

test("a guest finds the owner's host again after it restarted on a new socket", async () => {
	const restarted = listen(() => Response.json({ granted: true }));
	const hosts = hostsOver([join(dir, "gone.sock"), restarted]);

	expect((await hosts.guestOf("owner", "guest")).granted).toBe(true);
});

test("a guest question is asked again once on a dead socket, and never after a refusal or silence", async () => {
	let ensured = 0;
	const asking = async (socketPath: string) => {
		ensured = 0;
		const hosts = hostsOver([], {
			ensure: async () => {
				ensured += 1;
				return { socketPath };
			},
		});
		expect((await hosts.guestOf("owner", "guest")).granted).toBe(false);
		return ensured;
	};
	let asked = 0;
	const refusing = listen(() => {
		asked += 1;
		return new Response(null, { status: 403 });
	});
	expect(await asking(join(dir, "gone.sock"))).toBe(2);
	expect(await asking(refusing)).toBe(1);
	const silent = join(dir, "silent-guest.sock");
	servers.push(Bun.serve({ unix: silent, fetch: () => new Promise<Response>(() => {}) }));
	expect(await asking(silent)).toBe(1);
	expect(asked).toBeGreaterThan(0);
});

test("a start under way when a removal begins is refused, also when the removal went no further", async () => {
	const { promise: launching, resolve: launch } = Promise.withResolvers<void>();
	const { promise: opened, resolve: open } = Promise.withResolvers<void>();
	const pushed: string[] = [];
	const socketPath = listen(() => {
		pushed.push("models");
		return new Response();
	});
	const hosts = hostsOver([], {
		ensure: async () => {
			launch();
			await opened;
			return { socketPath };
		},
	});
	const starting = hosts.reach("p_uma");
	await launching;
	removing.add("p_uma");
	open();
	await expect(starting).rejects.toThrow("gone");
	expect(pushed).toEqual([]);
	expect(hosts.running("p_uma")).toBeUndefined();
});

test("a removal that begins while the backend is asked launches nothing", async () => {
	const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
	const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
	const calls: string[] = [];
	const hosts = hostsOver([], {
		status: async () => {
			ask();
			await answered;
			return "stopped";
		},
		ensure: async () => {
			calls.push("ensure");
			return { socketPath: join(dir, "none.sock") };
		},
	});
	const starting = hosts.reach("p_noa");
	await asked;
	removing.add("p_noa");
	answer();
	await expect(starting).rejects.toThrow("gone");
	expect(calls).toEqual([]);
});

test("a guest question cut off by a Stop is refused and does not start the host again", async () => {
	const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
	const calls: string[] = [];
	const socketPath = join(dir, "cut-off.sock");
	const server = Bun.serve({
		unix: socketPath,
		fetch: (req) => {
			if (req.method === "PUT") return new Response();
			ask();
			return new Promise<Response>(() => {});
		},
	});
	const hosts = hostsOver([], {
		ensure: async () => {
			calls.push("ensure");
			return { socketPath };
		},
		stop: async () => {
			calls.push("stop");
			await server.stop(true);
		},
	});
	const asking = hosts.guestOf("p_kai", "guest");
	await asked;
	await hosts.act("p_kai", "stop");
	expect((await asking).granted).toBe(false);
	expect(calls).toEqual(["ensure", "stop"]);
});

test("a removal that begins while the models are handed over leaves no host to reach", async () => {
	const socketPath = listen(() => {
		removing.add("p_zoe");
		return new Response();
	});
	const hosts = hostsOver([socketPath]);
	await expect(hosts.reach("p_zoe")).rejects.toThrow("gone");
	expect(hosts.running("p_zoe")).toBeUndefined();
});

test("removing a person closes their account where the spawner has one, and a failure is not hidden", async () => {
	const asked: string[] = [];
	const spawner = {
		stop: async (personId: string) => void asked.push(`stop ${personId}`),
		retire: async (personId: string) => void asked.push(`retire ${personId}`),
	};
	await hostsOver([], spawner).retire("p_dana");
	await hostsOver([], { stop: spawner.stop }).retire("p_lev");
	expect(asked).toEqual(["retire p_dana", "stop p_lev"]);

	const failing = hostsOver([], { retire: () => Promise.reject(new Error("usermod failed")) });
	await expect(failing.retire("p_dana")).rejects.toThrow("usermod failed");
});

test("a start under way when a person is removed is closed where it began, and is nobody's host", async () => {
	const asked: string[] = [];
	const { promise: launching, resolve: launch } = Promise.withResolvers<void>();
	const { promise: opened, resolve: open } = Promise.withResolvers<void>();
	const hosts = hostsOver([], {
		ensure: async () => {
			launch();
			await opened;
			return { socketPath: join(dir, "late.sock") };
		},
		retire: async (personId) => void asked.push(`retire ${personId}`),
	});
	const starting = hosts.reach("p_dana");
	await launching;
	hosts.use({
		setting: OS_USERS,
		backend: {
			spawner: {
				kind: "other",
				ensure: () => Promise.reject(new Error("started again")),
				stop: async () => void asked.push("the wrong backend"),
				status: async () => "stopped",
			},
			personSocket: () => "",
			personDataDir: () => "",
		},
	});
	removing.add("p_dana");
	const retired = hosts.retire("p_dana");
	open();
	await retired;
	await expect(starting).rejects.toThrow("gone");
	await expect(hosts.reach("p_dana")).rejects.toThrow("gone");
	expect(asked).toEqual(["retire p_dana"]);
});

test("a removal that begins once the host runs, before it is ready, still leaves nobody connected to it", async () => {
	const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
	const { promise: origin, resolve: answer } = Promise.withResolvers<string>();
	const hosts = hostsOver([join(dir, "closing.sock")], { retire: async () => undefined }, () => {
		ask();
		return origin;
	});
	const starting = hosts.reach("p_eve");
	await asked;
	removing.add("p_eve");
	await hosts.retire("p_eve");
	answer("");
	await expect(starting).rejects.toThrow("gone");
	await expect(hosts.reach("p_eve")).rejects.toThrow("gone");
});

test("a Stop ends the Start before it, also once its host runs, and it holds until an admin's Start", async () => {
	const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
	const { promise: origin, resolve: answer } = Promise.withResolvers<string>();
	const calls: string[] = [];
	const hosts = hostsOver(
		[],
		{
			ensure: async () => {
				calls.push("ensure");
				return { socketPath: join(dir, "ended.sock") };
			},
			stop: async () => void calls.push("stop"),
			status: async () => "stopped",
		},
		() => {
			ask();
			return origin;
		},
	);
	const starting = hosts.act("p_ira", "start").catch(String);
	await asked;
	await hosts.act("p_ira", "stop");
	answer("");
	expect(await starting).toContain("stopped");
	expect(calls).toEqual(["ensure", "stop"]);
	expect(await hosts.statusOf("p_ira")).toEqual({
		personId: "p_ira",
		status: "stopped",
		held: true,
	});

	await expect(hosts.reach("p_ira")).rejects.toThrow("stopped");
	expect((await hosts.guestOf("p_ira", "guest")).granted).toBe(false);
	expect(calls).toEqual(["ensure", "stop"]);
	await hosts.act("p_ira", "start");
	expect(await hosts.statusOf("p_ira")).toEqual({ personId: "p_ira", status: "stopped" });
	await hosts.reach("p_ira");
	expect(calls).toEqual(["ensure", "stop", "ensure"]);
});

test("a Stop that failed still holds, and the admin's list says so, also when its backend does not answer", async () => {
	let status: () => Promise<"running"> = async () => "running";
	const hosts = hostsOver([], {
		stop: () => Promise.reject(new Error("no engine")),
		status: () => status(),
	});
	await expect(hosts.act("p_lea", "stop")).rejects.toThrow("no engine");
	await expect(hosts.reach("p_lea")).rejects.toThrow("stopped");
	expect(await hosts.statusOf("p_lea")).toMatchObject({ status: "running", held: true });
	status = () => Promise.reject(new Error("no engine"));
	expect(await hosts.statusOf("p_lea")).toMatchObject({ status: null, held: true });
});

test.each([
	["at once", async () => {}],
	["after the admin page saw it stopped", (hosts: PersonHosts) => hosts.statusOf("p_finn")],
	["after an admin Stop", (hosts: PersonHosts) => hosts.act("p_finn", "stop")],
] as const)(
	"a removal that failed is tried again where the host ran, whatever new hosts start under by then: %s",
	async (_when, meanwhile) => {
		removing.delete("p_finn");
		const asked: string[] = [];
		const hosts = hostsOver([join(dir, "stays.sock")], {
			status: async () => (asked.length > 0 ? "stopped" : "running"),
			retire: async () => {
				asked.push("its own backend");
				if (asked.length === 1) throw new Error("usermod failed");
			},
		});
		await hosts.reach("p_finn");
		hosts.use({
			setting: OS_USERS,
			backend: {
				spawner: {
					kind: "other",
					ensure: () => Promise.reject(new Error("started again")),
					stop: async () => void asked.push("the wrong backend"),
					status: async () => "missing",
				},
				personSocket: () => "",
				personDataDir: () => "",
			},
		});
		removing.add("p_finn");
		await expect(hosts.retire("p_finn")).rejects.toThrow("usermod failed");
		await meanwhile(hosts);
		await hosts.retire("p_finn");
		expect(asked).toEqual(["its own backend", "its own backend"]);
	},
);

test("a start that failed while the engine was down stops counting once it answers; other failures stay", async () => {
	const failsWith = (code: GatewayHostError) =>
		hostsOver([], {
			ensure: () => Promise.reject(new CodedError(code, "not started")),
			status: async () => "missing",
		});
	const down = failsWith("SPAWNER_UNSUPPORTED");
	await expect(down.reach("p_gil")).rejects.toThrow("not started");
	expect(await down.statusOf("p_gil")).toEqual({ personId: "p_gil", status: "missing" });

	const slow = failsWith("SPAWNER_START_TIMEOUT");
	await expect(slow.reach("p_gil")).rejects.toThrow("not started");
	expect(await slow.statusOf("p_gil")).toMatchObject({ error: "SPAWNER_START_TIMEOUT" });
});

test("a host that never answers holds up neither its own start nor the admin's changes", async () => {
	const unix = join(dir, "silent.sock");
	servers.push(Bun.serve({ unix, fetch: () => new Promise<Response>(() => {}) }));
	const hosts = hostsOver([unix, unix]);

	await hosts.reach("p_hana");
	await hosts.pushAll();
	expect(await hosts.guestOf("p_hana", "guest")).toEqual({ granted: false, invited: false });
});

describe("the backend a person's host runs under", () => {
	const OLD = CONTAINERS;
	const NEW = OS_USERS;
	type Name = "old" | "new";

	/** One machine whose old and new backends note what they are asked; `boot` is a new gateway process on the same folder. */
	function machine() {
		const asked: string[] = [];
		const running = new Set<string>();
		const accounts = new Set<string>();
		const down = new Set<Name>();
		const unbuildable = new Set<Name>();
		const state = { closing: true };
		let launched = Promise.resolve();
		let stopped = Promise.resolve();
		const stateDir = join(dir, `machine-${stores++}`);
		const answering = (name: Name) => {
			if (down.has(name)) throw new CodedError("SPAWNER_UNSUPPORTED", "no engine");
		};
		const build = (setting: GatewaySpawnerSetting): HostBackend => {
			const name = setting.kind === "container" ? "old" : "new";
			if (unbuildable.has(name)) throw new CodedError("SPAWNER_INVALID_SPEC", "no binary");
			const stop = async (personId: string) => {
				answering(name);
				asked.push(`${name} stop`);
				await stopped;
				if (!state.closing) throw new CodedError("SPAWNER_COMMAND_FAILED", "not closed");
				running.delete(`${name} ${personId}`);
			};
			return new ClassBackend({
				kind: setting.kind,
				ensure: async ({ personId }) => {
					answering(name);
					asked.push(`${name} ensure`);
					if (setting.kind === "os-user") accounts.add(personId);
					running.add(`${name} ${personId}`);
					await launched;
					return { socketPath: join(dir, "none.sock") };
				},
				stop,
				status: async (personId) => {
					answering(name);
					return running.has(`${name} ${personId}`) ? "running" : "stopped";
				},
				...(setting.kind === "os-user"
					? {
							retire: async (personId: string) => {
								await stop(personId);
								accounts.delete(personId);
							},
						}
					: {}),
			});
		};
		const boot = (setting: GatewaySpawnerSetting) => {
			const store = new GatewayStore(stateDir);
			const hosts = new PersonHosts({
				backend: { backend: build(setting), setting },
				choice: new ClassChoice(build),
				store,
				people,
				env: {},
				modelOrigin: async () => "",
			});
			asked.length = 0;
			return {
				hosts,
				store,
				use: (next: GatewaySpawnerSetting) => hosts.use({ backend: build(next), setting: next }),
			};
		};
		const hold = (assign: (wait: Promise<void>) => void) => () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			assign(promise);
			return resolve;
		};
		return {
			asked,
			running,
			accounts,
			down,
			unbuildable,
			state,
			stateDir,
			boot,
			holdLaunches: hold((wait) => {
				launched = wait;
			}),
			holdStops: hold((wait) => {
				stopped = wait;
			}),
		};
	}

	test("shows, restarts and removes a host still running from before a gateway restart", async () => {
		const { asked, running, down, boot } = machine();
		const before = boot(OLD);
		await before.hosts.reach("p_ada");
		await before.hosts.reach("p_bo");

		const { hosts } = boot(NEW);
		expect(await hosts.statusOf("p_ada")).toEqual({
			personId: "p_ada",
			status: "running",
			outdated: OLD,
		});
		down.add("old");
		expect(await hosts.statusOf("p_ada")).toEqual({
			personId: "p_ada",
			status: null,
			error: "SPAWNER_UNSUPPORTED",
			outdated: OLD,
		});
		down.clear();
		await hosts.retire("p_bo");
		expect(asked).toEqual(["old stop"]);
		await hosts.act("p_ada", "restart");
		expect(asked).toEqual(["old stop", "old stop", "new ensure"]);
		expect([...running]).toEqual(["new p_ada"]);
		expect(await hosts.statusOf("p_ada")).toEqual({ personId: "p_ada", status: "running" });
	});

	test("a host that stopped meanwhile starts under the new setting", async () => {
		const { asked, running, boot } = machine();
		await boot(OLD).hosts.reach("p_ada");
		running.clear();

		const { hosts } = boot(NEW);
		await hosts.reach("p_ada");
		expect(asked).toEqual(["old stop", "new ensure"]);
	});

	test.each([
		["does not answer", "down", "SPAWNER_UNSUPPORTED"],
		["cannot be built", "unbuildable", "SPAWNER_INVALID_SPEC"],
	] as const)(
		"while the one it ran under %s, nothing is started or removed elsewhere",
		async (_case, fault, code) => {
			const world = machine();
			const { asked, running, boot } = world;
			await boot(OLD).hosts.reach("p_ada");
			world[fault].add("old");

			const { hosts } = boot(NEW);
			expect(await hosts.statusOf("p_ada")).toEqual({
				personId: "p_ada",
				status: null,
				error: code,
				outdated: OLD,
			});
			for (const attempt of [
				() => hosts.reach("p_ada"),
				() => hosts.act("p_ada", "stop"),
				() => hosts.act("p_ada", "restart"),
				() => hosts.retire("p_ada"),
			]) {
				expect(errorCodeOf(await attempt().catch((error: unknown) => error))).toBe(code);
			}
			expect(asked).toEqual([]);

			world[fault].clear();
			await hosts.reach("p_ada");
			expect(asked).toEqual(["old ensure"]);
			await hosts.retire("p_ada");
			expect([...running]).toEqual([]);
		},
	);

	test("is on disk before the launch, and a status read meanwhile does not drop it", async () => {
		const { asked, running, holdLaunches, boot } = machine();
		const finish = holdLaunches();
		const before = boot(OLD);
		const starting = before.hosts.reach("p_ada");
		while (asked.length === 0) await Bun.sleep(1);
		running.clear();
		before.use(NEW);
		await before.hosts.statusOf("p_ada");
		running.add("old p_ada");

		const { hosts } = boot(NEW);
		expect(await hosts.statusOf("p_ada")).toMatchObject({ status: "running", outdated: OLD });
		finish();
		await hosts.reach("p_ada");
		expect(asked).toEqual(["old ensure"]);
		await starting;
	});

	test("nothing is launched while it cannot be written, and a retry writes it again", async () => {
		const { asked, stateDir, boot } = machine();
		const { hosts } = boot(OLD);
		const record = join(stateDir, "host-spawners.json");
		mkdirSync(join(record, "in-the-way"), { recursive: true });
		await expect(hosts.reach("p_ada")).rejects.toThrow();
		expect(asked).toEqual([]);

		rmSync(record, { recursive: true });
		await hosts.reach("p_ada");
		expect(asked).toEqual(["old ensure"]);
		expect(readFileSync(record, "utf8")).toContain("p_ada");
	});

	test("a request during a restart waits for the stop and shares the start under the new setting", async () => {
		const { asked, running, holdStops, boot } = machine();
		const { hosts, use } = boot(OLD);
		await hosts.reach("p_ada");
		use(NEW);
		const finish = holdStops();
		const restarted = hosts.act("p_ada", "restart");
		const waiting = hosts.reach("p_ada");
		await Bun.sleep(5);
		expect(asked).toEqual(["old ensure", "old stop"]);
		finish();
		await Promise.all([restarted, waiting]);
		expect(asked).toEqual(["old ensure", "old stop", "new ensure"]);
		expect([...running]).toEqual(["new p_ada"]);
		expect(await hosts.statusOf("p_ada")).toEqual({ personId: "p_ada", status: "running" });
	});

	test("a request whose start a restart overtakes gets the host the restart started", async () => {
		const { asked, running, holdLaunches, boot } = machine();
		const { hosts, use } = boot(OLD);
		const finish = holdLaunches();
		const waiting = hosts.reach("p_ada");
		while (asked.length === 0) await Bun.sleep(1);
		use(NEW);
		const restarted = hosts.act("p_ada", "restart");
		finish();
		await Promise.all([waiting, restarted]);
		expect(asked).toEqual(["old ensure", "old stop", "new ensure"]);
		expect([...running]).toEqual(["new p_ada"]);
	});

	test("a restart whose stop fails says so and leaves the host where it is", async () => {
		const { asked, running, state, boot } = machine();
		const { hosts, use } = boot(OLD);
		await hosts.reach("p_ada");
		use(NEW);
		state.closing = false;
		const restarted = hosts.act("p_ada", "restart");
		const waiting = hosts.reach("p_ada");
		await expect(restarted).rejects.toThrow("not closed");
		await expect(waiting).rejects.toThrow("not closed");
		expect(asked).toEqual(["old ensure", "old stop"]);
		await hosts.reach("p_ada");
		expect(asked).toEqual(["old ensure", "old stop", "old ensure"]);
		expect([...running]).toEqual(["old p_ada"]);
	});

	test("one that never answered is not recorded, so switching back starts hosts again", async () => {
		const { asked, down, stateDir, boot } = machine();
		const { hosts, use } = boot(OLD);
		down.add("old");
		await expect(hosts.reach("p_ada")).rejects.toThrow("no engine");
		expect(existsSync(join(stateDir, "host-spawners.json"))).toBe(false);
		use(NEW);
		await hosts.reach("p_ada");
		expect(asked).toEqual(["new ensure"]);
	});

	test("a status read asks its backend for nothing else and writes nothing; an admin Stop lets it go", async () => {
		const { asked, running, down, stateDir, boot } = machine();
		await boot(OLD).hosts.reach("p_ada");
		running.clear();
		const record = () => readFileSync(join(stateDir, "host-spawners.json"), "utf8");
		const before = record();
		const { hosts } = boot(NEW);
		for (let page = 0; page < 3; page += 1) {
			expect(await hosts.statusOf("p_ada")).toEqual({ personId: "p_ada", status: "stopped" });
			await Bun.sleep(1);
		}
		expect(asked).toEqual([]);
		expect(record()).toBe(before);

		await hosts.act("p_ada", "stop");
		expect(asked).toEqual(["old stop"]);
		down.add("old");
		await expect(boot(NEW).hosts.reach("p_ada")).rejects.toThrow("stopped");
		await hosts.act("p_ada", "start");
		expect([...running]).toEqual(["new p_ada"]);
	});

	test("a removal also closes the account an earlier setting left, and keeps trying until it is closed", async () => {
		const { accounts, running, state, boot } = machine();
		const before = boot(NEW);
		await before.hosts.reach("p_ada");
		before.use(OLD);
		await before.hosts.act("p_ada", "restart");
		expect([...running]).toEqual(["old p_ada"]);
		before.store.beginRemoval("p_ada");
		state.closing = false;
		await expect(before.hosts.retire("p_ada")).rejects.toThrow("not closed");
		state.closing = true;

		await boot(OLD).hosts.retire("p_ada");
		expect([...running, ...accounts]).toEqual([]);
	});

	test("a removal that failed is still tried again under the backend it began on", async () => {
		const { asked, running, state, boot } = machine();
		const before = boot(OLD);
		await before.hosts.reach("p_ada");
		before.store.beginRemoval("p_ada");
		state.closing = false;
		await expect(before.hosts.retire("p_ada")).rejects.toThrow("not closed");
		running.clear();
		state.closing = true;

		await boot(NEW).hosts.retire("p_ada");
		expect(asked).toEqual(["old stop"]);
	});

	test("a record that cannot be read stops the gateway instead of counting as no host", () => {
		const { stateDir, boot } = machine();
		mkdirSync(stateDir, { recursive: true });
		for (const [file, text] of [
			["host-spawners.json", '{"people":'],
			["host-spawners.json", '{"people":{"p_ada":{"host":{"kind":"vm"},"accounts":[]}}}'],
			["removals.json", "{}"],
			["held-hosts.json", "{}"],
		] as const) {
			writeFileSync(join(stateDir, file), text);
			let refused: unknown;
			try {
				boot(NEW);
			} catch (error) {
				refused = error;
			}
			expect(errorCodeOf(refused)).toBe("GATEWAY_STATE_UNREADABLE");
			rmSync(join(stateDir, file));
		}
	});
});
