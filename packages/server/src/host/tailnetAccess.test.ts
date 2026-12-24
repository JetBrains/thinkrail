import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accessCookieNames } from "@thinkrail/contracts";
import { OWNER_TOKEN_ENV, peopleState, resetPeopleState, setTailscale } from "../people";
import { createLocalApi } from "../tailscale";
import { requestAccess } from "./accessAuth";
import { accessWire, setAccessWireHost } from "./accessWire";
import { createTailnetIdentifier, type RequestPeer } from "./tailnetIdentity";

const posix = describe.skipIf(process.platform === "win32");

const WHOIS: Record<string, unknown> = {
	"100.64.0.2": {
		Node: { StableID: "nOlya", Name: "olya-phone.example-tailnet.ts.net.", Addresses: [] },
		UserProfile: { LoginName: "olya@example.com", DisplayName: "Olya" },
	},
	"fd7a:115c:a1e0::3": {
		Node: { StableID: "nOwner", Name: "laptop.example-tailnet.ts.net.", Addresses: [] },
		UserProfile: { LoginName: "owner@example.com", DisplayName: "Owner" },
	},
};

const saved = { data: process.env.THINKRAIL_DATA_DIR, owner: process.env[OWNER_TOKEN_ENV] };
let root: string;
let asked: string[];
let changes: number;
let ownAddresses: string[];
let behindProxy: boolean;
let server: { stop(force?: boolean): unknown };
let resolve: (
	peer: RequestPeer | null,
	headers?: Record<string, string>,
) => ReturnType<typeof requestAccess>;

beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-tailnet-access-")));
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	delete process.env[OWNER_TOKEN_ENV];
	resetPeopleState();
	asked = [];
	changes = 0;
	ownAddresses = [];
	behindProxy = false;
	const socketPath = join(root, "tailscaled.sock");
	server = Bun.serve({
		unix: socketPath,
		fetch(request) {
			const addr = new URL(request.url).searchParams.get("addr") ?? "";
			asked.push(addr);
			const ip = addr.startsWith("[") ? addr.slice(1, addr.indexOf("]")) : addr.split(":")[0];
			const body = WHOIS[ip ?? ""];
			return body ? Response.json(body) : new Response("no match", { status: 404 });
		},
	});
	const identifier = createTailnetIdentifier(createLocalApi({ platform: "linux", socketPath }), {
		ownAddresses: () => ownAddresses,
	});
	resolve = (peer, headers = {}) =>
		requestAccess(
			new Request("http://box.example-tailnet.ts.net/", { headers }),
			new URL("http://box/"),
			accessCookieNames(4321),
			peer,
			{
				identifier,
				behindProxy,
				onChanged: () => {
					changes += 1;
				},
			},
		);
});

afterEach(() => {
	server.stop(true);
	resetPeopleState();
	for (const [key, value] of [
		["THINKRAIL_DATA_DIR", saved.data],
		[OWNER_TOKEN_ENV, saved.owner],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

const tailnetPeer: RequestPeer = { address: "100.64.0.2", port: 51234 };
const lanPeer: RequestPeer = { address: "192.168.1.20", port: 51234 };
const loopbackPeer: RequestPeer = { address: "127.0.0.1", port: 51234 };
const SERVED = { "Tailscale-User-Login": "owner@example.com", "Tailscale-User-Name": "Owner" };

posix("principal resolution in Tailscale mode", () => {
	test("does not ask LocalAPI while the setting is off", async () => {
		expect((await resolve(tailnetPeer)).principal.kind).toBe("anonymous");
		expect(asked).toEqual([]);
	});

	test("attributes a tailnet peer through WhoIs to its person", async () => {
		setTailscale(peopleState(), { enabled: true, newPeople: "prompter" });
		const { principal } = await resolve(tailnetPeer);
		const person = peopleState().store.findByIdentity("tailscale:olya@example.com");
		expect(principal).toMatchObject({
			kind: "person",
			personId: person?.id,
			deviceId: "tailscale:olya@example.com",
			grants: [{ role: "prompter", on: "host" }],
		});
		expect(asked).toEqual(["100.64.0.2:51234"]);
		expect(changes).toBe(1);
		await resolve({ address: "::ffff:100.64.0.2", port: 50000 });
		expect(asked).toHaveLength(1);
		expect(changes).toBe(1);
	});

	test("maps an owner login on an IPv6 tailnet peer to the owner person", async () => {
		setTailscale(peopleState(), { enabled: true, ownerLogins: ["owner@example.com"] });
		const { principal } = await resolve({ address: "fd7a:115c:a1e0::3", port: 443 });
		expect(principal).toMatchObject({
			personId: peopleState().store.ownerPersonId(),
			grants: [{ role: "owner", on: "host" }],
		});
		expect(asked).toEqual(["[fd7a:115c:a1e0::3]:443"]);
	});

	test("ignores a peer that is not on the tailnet", async () => {
		setTailscale(peopleState(), { enabled: true, newPeople: "full" });
		for (const peer of [lanPeer, loopbackPeer, null]) {
			expect((await resolve(peer)).principal.kind).toBe("anonymous");
		}
		expect(asked).toEqual([]);
		expect(peopleState().store.people()).toEqual([]);
	});

	test("a program on the host's own machine is nobody, even when the machine's login is the owner's", async () => {
		setTailscale(peopleState(), {
			enabled: true,
			newPeople: "prompter",
			ownerLogins: ["owner@example.com", "olya@example.com"],
		});
		ownAddresses = ["127.0.0.1", "100.64.0.2", "fd7a:115c:a1e0::3"];
		for (const address of ["100.64.0.2", "::ffff:100.64.0.2", "fd7a:115c:a1e0::3"]) {
			const access = await resolve({ address, port: 51234 });
			expect([address, access.principal.kind, access.tailnet]).toEqual([
				address,
				"anonymous",
				undefined,
			]);
		}
		expect(asked).toEqual([]);
		ownAddresses = ["100.64.0.9"];
		expect((await resolve(tailnetPeer)).principal.personId).toBe(
			peopleState().store.ownerPersonId(),
		);
	});

	test("trusts serve headers from a loopback peer only, and only behind tailscale serve", async () => {
		setTailscale(peopleState(), {
			enabled: true,
			newPeople: "viewer",
			ownerLogins: ["owner@example.com"],
		});
		const ownerId = peopleState().store.ownerPersonId();
		expect((await resolve(loopbackPeer, SERVED)).principal.kind).toBe("anonymous");
		setTailscale(peopleState(), { serve: true });
		expect((await resolve(loopbackPeer, SERVED)).principal.personId).toBe(ownerId);
		expect((await resolve(lanPeer, SERVED)).principal.kind).toBe("anonymous");
		const forged = await resolve(tailnetPeer, SERVED);
		expect(forged.principal.personId).not.toBe(ownerId);
		expect(forged.principal.deviceId).toBe("tailscale:olya@example.com");
	});

	test("behind another proxy serve headers never count, even when serve trust was on before", async () => {
		setTailscale(peopleState(), {
			enabled: true,
			serve: true,
			newPeople: "viewer",
			ownerLogins: ["owner@example.com"],
		});
		behindProxy = true;
		expect((await resolve(loopbackPeer, SERVED)).principal.kind).toBe("anonymous");
		setAccessWireHost({
			behindProxy: true,
			publicUrls: [],
			relay: { status: () => null, link: () => {}, unlink: () => {}, unpair: async () => {} },
			publish: () => {},
			close: () => {},
			tailscaleStatus: async () => ({ available: true }),
		});
		try {
			expect(accessWire.state()).toMatchObject({
				behindProxy: true,
				tailscale: { enabled: true, serve: false },
			});
			expect(() => accessWire.setTailscale({ serve: true })).toThrow("behind another proxy");
			expect(accessWire.setTailscale({ serve: false })).toEqual({ ok: true });
		} finally {
			setAccessWireHost(null);
		}
	});

	test("an unknown login waits as a pending join when new people are asked about", async () => {
		setTailscale(peopleState(), { enabled: true, newPeople: "ask" });
		const first = await resolve(tailnetPeer);
		expect(first).toEqual({
			principal: expect.objectContaining({ kind: "anonymous" }),
			tailnet: { loginName: "olya@example.com", status: "pending" },
		});
		expect(changes).toBe(1);
		await resolve(tailnetPeer);
		expect(changes).toBe(1);
		expect(peopleState().joins.pending()).toEqual([
			expect.objectContaining({ tailnetLogin: "olya@example.com", personName: "Olya" }),
		]);
		expect(peopleState().store.people()).toEqual([]);
	});

	test("a device session or the owner token wins over the tailnet login", async () => {
		setTailscale(peopleState(), { enabled: true, newPeople: "full" });
		const token = peopleState().ownerToken.value;
		const { principal } = await resolve(tailnetPeer, { Authorization: `Bearer ${token}` });
		expect(principal.kind).toBe("owner");
		expect(asked).toEqual([]);
	});
});
