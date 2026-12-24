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

function hostsOver(sockets: string[], spawner: Partial<HostSpawner> = {}): PersonHosts {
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
		} as unknown as GatewayStore,
		people: () => ({ store: { person: () => ({ name: "Ada" }) } }) as unknown as PeopleState,
		env: {},
		modelOrigin: async () => "",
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
