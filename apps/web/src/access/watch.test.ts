import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { AccessPrincipalSummary, AccessWhoami } from "@thinkrail/contracts";
import { EMPTY_RUNTIME, useAppStore } from "@/store";
import { keptLock, watchAccess } from "./watch";

const OWNER: AccessPrincipalSummary = { kind: "owner", role: "owner" };
const GUEST: AccessPrincipalSummary = { kind: "person", role: "viewer", name: "Sam" };
const realFetch = globalThis.fetch;
let host: "down" | AccessPrincipalSummary;
let hostId: string;
let held: Promise<void> | null;
let reloads: number;
let stop: () => void;

const BOOTED: AccessWhoami = {
	hostId: "h",
	fingerprint: "f",
	hostName: "box",
	hostPublicKey: "k",
	channelPublicKey: "c",
	channelBinding: "b",
	protocolVersion: 1,
	publicUrls: [],
	principal: OWNER,
};
const reload = () => {
	reloads += 1;
};
const leavePage = () => globalThis.dispatchEvent(new Event("pagehide"));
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
			const answer = { ...BOOTED, hostId, principal: host };
			await held;
			return Response.json(answer);
		},
		{ preconnect: realFetch.preconnect },
	);
	stop = watchAccess(BOOTED, { reload });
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
	stop = watchAccess(null, { reload });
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

const MEMBER: AccessPrincipalSummary = { ...OWNER, personId: "p1", name: "Anna" };
const MEMBER_PAGE: AccessWhoami = { ...BOOTED, viaGateway: true, principal: MEMBER };

function openChats(...ids: readonly string[]): void {
	useAppStore.setState({ sessions: Object.fromEntries(ids.map((id) => [id, EMPTY_RUNTIME])) });
}
const draftOf = (id: string) => useAppStore.getState().sessions[id]?.draft;

function memoryStorage(): Storage {
	const items = new Map<string, string>();
	return {
		get length() {
			return items.size;
		},
		clear: () => items.clear(),
		getItem: (key) => items.get(key) ?? null,
		key: (index) => [...items.keys()][index] ?? null,
		removeItem: (key) => void items.delete(key),
		setItem: (key, value) => void items.set(key, value),
	};
}

describe("a page behind a team gateway", () => {
	const realStorage = globalThis.sessionStorage;

	beforeEach(() => {
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			value: memoryStorage(),
		});
		stop();
	});

	afterEach(() => {
		openChats();
		Object.defineProperty(globalThis, "sessionStorage", {
			configurable: true,
			value: realStorage,
		});
	});

	test("after a gateway restart it loads again by itself, once, and not while the gateway is down", async () => {
		stop = watchAccess(MEMBER_PAGE, { reload });
		welcome(MEMBER);
		host = "down";
		await drop();
		await drop();
		expect([reloads, keptLock()]).toEqual([0, null]);
		host = ANONYMOUS;
		await drop();
		await drop();
		expect([reloads, keptLock()]).toEqual([1, null]);
	});

	test("what was typed and not sent comes back in the same chats, for the same person only", async () => {
		stop = watchAccess(MEMBER_PAGE, {
			reload,
			leave: () => [
				{ sessionId: "a", text: "sent while it was down", sentAt: 2, mayHaveRun: false },
				{ sessionId: "b", text: "sent just before", sentAt: 1, mayHaveRun: true },
			],
		});
		welcome(MEMBER);
		openChats("a", "b", "c");
		useAppStore.getState().setChatDraft("a", "half a thought");
		host = ANONYMOUS;
		await drop();
		expect(reloads).toBe(1);
		leavePage();
		stop();

		openChats();
		const boris = { ...MEMBER, personId: "p2", name: "Boris" };
		stop = watchAccess({ ...MEMBER_PAGE, principal: boris }, { reload });
		openChats("a");
		expect(draftOf("a")).toBe("");
		stop();

		openChats();
		stop = watchAccess(MEMBER_PAGE, { reload });
		openChats("a");
		expect(draftOf("a")).toBe("sent while it was down\n\nhalf a thought");
		expect(useAppStore.getState().sessions.a?.sendNotice).toEqual({ kind: "unreachable" });
		openChats("a", "b", "c");
		expect([draftOf("b"), draftOf("c")]).toEqual(["sent just before", ""]);
		expect(useAppStore.getState().sessions.b?.sendNotice).toEqual({ kind: "unanswered" });
		expect(sessionStorage.length).toBe(0);
	});

	test("a message the chat shows as arrived does not come back, one still on its way does", async () => {
		openChats("a");
		const { appendUserMessage, handlePiEvent } = useAppStore.getState();
		const arrived = appendUserMessage("a", "tell me a story");
		handlePiEvent(
			{
				type: "message_start",
				message: { role: "user", content: "tell me a story", timestamp: 1 },
			},
			"a",
		);
		const onItsWay = appendUserMessage("a", "tell me a story");
		stop = watchAccess(MEMBER_PAGE, {
			reload,
			leave: () => [
				{ sessionId: "a", text: "tell me a story", sentAt: 1, mayHaveRun: true, turnId: arrived },
				{ sessionId: "a", text: "tell me a story", sentAt: 2, mayHaveRun: true, turnId: onItsWay },
			],
		});
		welcome(MEMBER);
		host = ANONYMOUS;
		await drop();
		leavePage();
		stop();

		openChats();
		stop = watchAccess(MEMBER_PAGE, { reload });
		openChats("a");
		expect(draftOf("a")).toBe("tell me a story");
	});

	test("what was typed on a chat's Plan page returns there, but not when it is a message already sent", async () => {
		stop = watchAccess(MEMBER_PAGE, {
			reload,
			leave: () => [
				{ sessionId: "a", text: "on the plan", sentAt: 1, mayHaveRun: true },
				{ sessionId: "b", text: "steer it", sentAt: 2, mayHaveRun: true, fromPlan: true },
			],
		});
		welcome(MEMBER);
		openChats("a", "b");
		const { setChatDraft, updatePlanDraft } = useAppStore.getState();
		setChatDraft("a", "in the chat");
		updatePlanDraft("a", () => "on the plan");
		updatePlanDraft("b", () => "steer it ");
		host = ANONYMOUS;
		await drop();
		leavePage();
		stop();

		openChats();
		useAppStore.setState({ planDrafts: {} });
		stop = watchAccess(MEMBER_PAGE, { reload });
		expect(useAppStore.getState().planDrafts).toEqual({ a: "on the plan" });
		openChats("a", "b");
		expect([draftOf("a"), draftOf("b")]).toEqual(["on the plan\n\nin the chat", "steer it"]);
		expect(sessionStorage.length).toBe(0);
	});

	test("nothing returns to a page whose connection names another person than whoami did", async () => {
		stop = watchAccess(MEMBER_PAGE, { reload });
		welcome(MEMBER);
		openChats("a");
		useAppStore.getState().setChatDraft("a", "in the chat");
		useAppStore.getState().updatePlanDraft("a", () => "on the plan");
		host = ANONYMOUS;
		await drop();
		leavePage();
		stop();

		openChats("a");
		useAppStore.setState({ planDrafts: {}, accessPrincipal: null });
		stop = watchAccess(MEMBER_PAGE, { reload });
		const restored = () => [draftOf("a"), useAppStore.getState().planDrafts.a];
		expect(restored()).toEqual(["", undefined]);
		useAppStore.setState({ accessPrincipal: { ...MEMBER, personId: "p2", name: "Boris" } });
		expect(restored()).toEqual(["", undefined]);
		stop();

		useAppStore.setState({ accessPrincipal: null });
		stop = watchAccess(MEMBER_PAGE, { reload });
		useAppStore.setState({ accessPrincipal: MEMBER });
		expect(restored()).toEqual(["in the chat", "on the plan"]);
	});

	test("a page that learns who it is only after it connected still gets its text back, once", async () => {
		stop = watchAccess(MEMBER_PAGE, { reload });
		welcome(MEMBER);
		openChats("a", "b");
		useAppStore.getState().setChatDraft("a", "half a thought");
		useAppStore.getState().setChatDraft("b", "another one");
		host = ANONYMOUS;
		await drop();
		leavePage();
		stop();

		openChats("a");
		useAppStore.setState({ accessPrincipal: null });
		host = MEMBER;
		stop = watchAccess(null, { reload });
		welcome(MEMBER);
		await settle();
		expect(draftOf("a")).toBe("half a thought");
		welcome(MEMBER);
		await settle();
		expect(draftOf("a")).toBe("half a thought");

		stop();
		openChats("b");
		expect(draftOf("b")).toBe("");
	});

	test("a text too big for the tab's storage does not take the other chats' text with it", async () => {
		const setItem = sessionStorage.setItem.bind(sessionStorage);
		sessionStorage.setItem = (key, value) => {
			if (value.length > 1_000) throw new DOMException("full", "QuotaExceededError");
			setItem(key, value);
		};
		stop = watchAccess(MEMBER_PAGE, { reload });
		welcome(MEMBER);
		openChats("huge", "a", "b");
		useAppStore.getState().setChatDraft("huge", "x".repeat(2_000));
		useAppStore.getState().setChatDraft("a", "half a thought");
		useAppStore.getState().setChatDraft("b", "another one");
		host = ANONYMOUS;
		await drop();
		expect(reloads).toBe(1);
		leavePage();
		stop();

		openChats("huge", "a", "b");
		stop = watchAccess(MEMBER_PAGE, { reload });
		expect([draftOf("huge"), draftOf("a"), draftOf("b")]).toEqual([
			"",
			"half a thought",
			"another one",
		]);
	});

	test("what is typed while the new page is on its way comes back too, in order and with its notice", async () => {
		stop = watchAccess(MEMBER_PAGE, {
			reload,
			leave: () => [{ sessionId: "a", text: "second", sentAt: 2, mayHaveRun: false }],
		});
		welcome(MEMBER);
		openChats("a");
		const { returnPromptToComposer, setChatDraft } = useAppStore.getState();
		setChatDraft("a", "third");
		returnPromptToComposer("a", {
			text: "first",
			attachments: [],
			sentAt: 1,
			notice: { kind: "unreachable" },
		});
		host = ANONYMOUS;
		await drop();
		setChatDraft("a", `${draftOf("a")} and more`);
		useAppStore.setState({ accessPrincipal: { ...MEMBER, personId: "p2" } });
		leavePage();
		stop();

		useAppStore.setState({ accessPrincipal: MEMBER });
		openChats("a");
		stop = watchAccess(MEMBER_PAGE, { reload });
		expect(draftOf("a")).toBe("first\n\nsecond\n\nthird and more");
		expect(useAppStore.getState().sessions.a?.sendNotice).toEqual({ kind: "unreachable" });
	});

	test("a load that is only slow gets twice the time before each next one", async () => {
		const start = performance.now();
		const now = spyOn(performance, "now");
		stop = watchAccess(MEMBER_PAGE, { reload });
		welcome(MEMBER);
		host = ANONYMOUS;
		const seen: number[] = [];
		for (const seconds of [0, 29, 31, 89, 92, 200, 213]) {
			now.mockReturnValue(start + seconds * 1_000);
			await drop();
			seen.push(reloads);
		}
		now.mockRestore();
		expect(seen).toEqual([1, 1, 2, 2, 3, 3, 4]);
	});

	test("a load that was cancelled leaves the page connected, and is tried again later", async () => {
		const now = spyOn(performance, "now");
		let left = 0;
		stop = watchAccess(MEMBER_PAGE, {
			reload,
			leave: () => {
				left += 1;
				return [];
			},
		});
		welcome(MEMBER);
		host = ANONYMOUS;
		await drop();
		await drop();
		expect([reloads, left]).toEqual([1, 0]);
		now.mockReturnValue(performance.now() + 60_000);
		await drop();
		now.mockRestore();
		expect([reloads, left]).toEqual([2, 0]);
	});
});
