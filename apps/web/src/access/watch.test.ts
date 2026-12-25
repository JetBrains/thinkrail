import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AccessPrincipalSummary } from "@thinkrail/contracts";
import { useAppStore } from "@/store";
import { keptLock, watchAccess } from "./watch";

const OWNER: AccessPrincipalSummary = { kind: "owner", role: "owner" };
const GUEST: AccessPrincipalSummary = { kind: "person", role: "viewer", name: "Sam" };
const realFetch = globalThis.fetch;
let host: "down" | AccessPrincipalSummary;
let hostId: string;
let held: Promise<void> | null;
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
		status: "connected",
		welcomeGeneration: state.welcomeGeneration + 1,
	}));
}

beforeEach(() => {
	reloads = 0;
	hostId = "h";
	held = null;
	globalThis.fetch = Object.assign(
		async () => {
			if (host === "down") throw new TypeError("refused");
			const answer = { hostId, hostPublicKey: "k", hostName: "box", principal: host };
			await held;
			return Response.json(answer);
		},
		{ preconnect: realFetch.preconnect },
	);
	stop = watchAccess("h", () => {
		reloads += 1;
	});
});

afterEach(async () => {
	host = OWNER;
	hostId = "h";
	useAppStore.setState({ accessPrincipal: null });
	welcome(OWNER);
	await settle();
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
	host = OWNER;
	welcome(OWNER);
	await settle();
	expect(keptLock()).toBeNull();
	expect(reloads).toBe(0);
});

test("an owner of another host on the same port never sees the page the first host's owner left", async () => {
	welcome(OWNER);
	host = "down";
	await drop();
	hostId = "another";
	host = ANONYMOUS;
	await drop();
	expect(keptLock()).not.toBeNull();
	host = OWNER;
	welcome(OWNER);
	expect(keptLock()).not.toBeNull();
	await settle();
	expect([reloads, keptLock() === null]).toEqual([1, false]);
	hostId = "h";
});

/** Drops the owner's page until it is covered, and leaves the host knowing its owner again. */
async function cover(): Promise<void> {
	welcome(OWNER);
	host = "down";
	await drop();
	host = ANONYMOUS;
	await drop();
	expect(keptLock()).not.toBeNull();
	host = OWNER;
}

test("a confirmation that arrives after its connection dropped leaves the page covered", async () => {
	await cover();
	let release = () => {};
	held = new Promise((resolve) => {
		release = resolve;
	});
	welcome(OWNER);
	await settle();
	host = ANONYMOUS;
	await drop();
	release();
	await settle();
	expect([reloads, keptLock() === null]).toEqual([0, false]);
	held = null;
	host = OWNER;
	welcome(OWNER);
	await settle();
	expect([reloads, keptLock()]).toEqual([0, null]);
});

test("a covered page stays covered while the host names nobody, and reloads when it names somebody else", async () => {
	await cover();
	host = ANONYMOUS;
	welcome(OWNER);
	await settle();
	expect([reloads, keptLock() === null]).toEqual([0, false]);
	host = GUEST;
	welcome(OWNER);
	await settle();
	expect([reloads, keptLock() === null]).toEqual([1, false]);
});

test("an owner's page that never learned its host reloads instead of waiting under the notice", async () => {
	stop();
	stop = watchAccess(null, () => {
		reloads += 1;
	});
	host = "down";
	welcome(OWNER);
	await drop();
	host = ANONYMOUS;
	await drop();
	expect([reloads, keptLock()]).toEqual([1, null]);
});

test("an answer from before the owner came back changes nothing", async () => {
	welcome(OWNER);
	host = "down";
	await drop();
	host = ANONYMOUS;
	let release = () => {};
	held = new Promise((resolve) => {
		release = resolve;
	});
	await drop();
	held = null;
	host = OWNER;
	welcome(OWNER);
	await settle();
	release();
	await settle();
	expect([reloads, keptLock()]).toEqual([0, null]);
});

test("a page that comes back as another person reloads, and an owner who got a name does not", async () => {
	host = OWNER;
	welcome(OWNER);
	welcome({ ...OWNER, personId: "p1", name: "Olivia" });
	await settle();
	expect(reloads).toBe(0);
	welcome({ kind: "person", role: "viewer", personId: "p2", name: "Olivia" });
	expect(reloads).toBe(1);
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
