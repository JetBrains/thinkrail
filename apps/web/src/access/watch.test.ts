import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AccessPrincipalSummary } from "@thinkrail/contracts";
import { useAppStore } from "@/store";
import { keptLock, watchAccess } from "./watch";

const OWNER: AccessPrincipalSummary = { kind: "owner", role: "owner" };
const GUEST: AccessPrincipalSummary = { kind: "person", role: "viewer", name: "Sam" };
const realFetch = globalThis.fetch;
let host: "down" | AccessPrincipalSummary;
let reloads: number;
let stop: () => void;

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function drop(): Promise<void> {
	useAppStore.setState({ status: "connecting" });
	useAppStore.setState({ status: "disconnected" });
	await settle();
}

function welcome(accessPrincipal: AccessPrincipalSummary): void {
	useAppStore.setState((state) => ({
		accessPrincipal,
		welcomeGeneration: state.welcomeGeneration + 1,
	}));
}

beforeEach(() => {
	reloads = 0;
	globalThis.fetch = Object.assign(
		async () => {
			if (host === "down") throw new TypeError("refused");
			return Response.json({ hostId: "h", hostPublicKey: "k", hostName: "box", principal: host });
		},
		{ preconnect: realFetch.preconnect },
	);
	stop = watchAccess(() => {
		reloads += 1;
	});
});

afterEach(() => {
	welcome(OWNER);
	stop();
	globalThis.fetch = realFetch;
});

const ANONYMOUS: AccessPrincipalSummary = { kind: "anonymous", role: null };

test("after a restart the owner's page is kept under the notice until the owner is back", async () => {
	welcome(OWNER);
	host = "down";
	await drop();
	expect(keptLock()).toBeNull();
	host = ANONYMOUS;
	await drop();
	expect(keptLock()).toMatchObject({ hostName: "box" });
	await drop();
	expect(reloads).toBe(0);
	welcome(OWNER);
	expect(keptLock()).toBeNull();
	expect(reloads).toBe(0);
});

test("a kept page that comes back as somebody else reloads instead of showing the owner's page", async () => {
	welcome(OWNER);
	host = "down";
	await drop();
	host = ANONYMOUS;
	await drop();
	welcome(GUEST);
	expect(reloads).toBe(1);
});

test("access that ended while the host kept running reloads the page, and a guest's page always does", async () => {
	welcome(OWNER);
	host = ANONYMOUS;
	await drop();
	expect([reloads, keptLock()]).toEqual([1, null]);
	welcome(GUEST);
	host = "down";
	await drop();
	host = ANONYMOUS;
	await drop();
	expect([reloads, keptLock()]).toEqual([2, null]);
});
