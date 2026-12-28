import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PeopleState } from "../people";
import type { HostSpawner } from "../spawner";
import { PersonHosts } from "./hosts";
import type { GatewayStore } from "./store";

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

const removing = new Set<string>();

function hostsOver(
	sockets: string[],
	spawner: Partial<HostSpawner> = {},
	modelOrigin: () => Promise<string> = async () => "",
): PersonHosts {
	return new PersonHosts({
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
		store: {
			linkFor: () => ({ link: { personId: "owner", secret: Buffer.alloc(32, 1) }, path: "" }),
			tokenFor: () => null,
			providers: () => [],
			isBeingRemoved: (personId: string) => removing.has(personId),
		} as unknown as GatewayStore,
		people: () => ({ store: { person: () => ({ name: "Ada" }) } }) as unknown as PeopleState,
		env: {},
		modelOrigin,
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

	expect((await hosts.guestOf("owner", "guest")).granted).toBe(false);
	expect((await hosts.guestOf("owner", "guest")).granted).toBe(true);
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
	const { promise: opened, resolve: open } = Promise.withResolvers<void>();
	const hosts = hostsOver([], {
		ensure: async () => {
			await opened;
			return { socketPath: join(dir, "late.sock") };
		},
		retire: async (personId) => void asked.push(`retire ${personId}`),
	});
	const starting = hosts.reach("p_dana");
	hosts.use({
		spawner: {
			kind: "other",
			ensure: () => Promise.reject(new Error("started again")),
			stop: async () => void asked.push("the wrong backend"),
			status: async () => "stopped",
		},
		personSocket: () => "",
		personDataDir: () => "",
	});
	removing.add("p_dana");
	await hosts.retire("p_dana");
	open();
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

test("a removal that failed is tried again where the host runs, whatever new hosts start under by then", async () => {
	const asked: string[] = [];
	const hosts = hostsOver([join(dir, "stays.sock")], {
		retire: async () => {
			asked.push("its own backend");
			if (asked.length === 1) throw new Error("usermod failed");
		},
	});
	await hosts.reach("p_finn");
	hosts.use({
		spawner: {
			kind: "other",
			ensure: () => Promise.reject(new Error("started again")),
			stop: async () => void asked.push("the wrong backend"),
			status: async () => "missing",
		},
		personSocket: () => "",
		personDataDir: () => "",
	});
	removing.add("p_finn");
	await expect(hosts.retire("p_finn")).rejects.toThrow("usermod failed");
	await hosts.retire("p_finn");
	expect(asked).toEqual(["its own backend", "its own backend"]);
});
