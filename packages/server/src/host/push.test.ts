import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionState, SessionStateRecord } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	AccessDeniedError,
	authorizeAccess,
	type Grant,
	LOCAL_OWNER,
	type Principal,
} from "../access";
import type { PersonDevices } from "../people";
import { createPushSubscriptionStore } from "../push";
import { createTestReceiver, type TestReceiver } from "../push/testReceiver";
import { createPushHost, type PushHost, vapidSubject } from "./push";

const IDLE: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

const fcm = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;

interface Sent {
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body: Uint8Array;
}

let dir: string;
let sent: Sent[];
let statusOf: (url: string) => number;
let receivers: Map<string, TestReceiver>;
let people: PersonDevices[];
let host: PushHost;

function person(id: string, grants: readonly Grant[], deviceIds: string[], owner = false) {
	return {
		principal: { id, kind: "person" as const, grants, personId: id },
		owner,
		deviceIds,
	};
}

const OWNER = person("owner", [{ role: "owner", on: "host" }], ["d-owner"], true);
const OLYA = person("olya", [{ role: "prompter", on: "host" }], ["d-olya"]);
const BOB = person("bob", [{ role: "viewer", on: { kind: "session", id: "s2" } }], ["d-bob"]);

function canRead(principal: Principal, sessionId: string): boolean {
	try {
		authorizeAccess(principal, "read", [{ kind: "session", id: sessionId }], {
			projectOfWorkspace: () => "p1",
			workspaceOfSession: () => "w1",
			workspaceOfTerminal: () => undefined,
			sessionOfDialog: () => undefined,
		});
		return true;
	} catch (error) {
		if (error instanceof AccessDeniedError) return false;
		throw error;
	}
}

function deviceOf(deviceId: string, personId: string): Principal {
	return { id: personId, kind: "person", grants: [], personId, deviceId };
}

function start(delayMs = 0): PushHost {
	return createPushHost({
		fetch: async (url, init) => {
			sent.push({
				url,
				headers: init.headers as Record<string, string>,
				body: init.body as Uint8Array,
			});
			return new Response(null, { status: statusOf(url) });
		},
		subject: "https://host.example",
		people: () => people,
		canRead,
		projectOf: () => "p1",
		dir,
		delayMs,
	});
}

function subscribe(deviceId: string, personId: string, browser = deviceId): void {
	const receiver = createTestReceiver(fcm(browser));
	receivers.set(receiver.subscription.endpoint, receiver);
	host.subscribe(deviceOf(deviceId, personId), { subscription: receiver.subscription });
}

const subscribedDevices = () =>
	createPushSubscriptionStore(dir)
		.all()
		.map(({ deviceId }) => deviceId);

function payloadOf(push: Sent): unknown {
	const receiver = receivers.get(push.url);
	if (!receiver) throw new Error(`no receiver for ${push.url}`);
	return JSON.parse(receiver.decrypt(push.body).toString("utf8"));
}

function record(state: Partial<SessionState>, sessionId = "s1"): SessionStateRecord {
	return {
		sessionId,
		workspaceId: "w1",
		projectId: "p1",
		state: { ...IDLE, ...state },
		title: "Fix the login redirect",
	};
}

const asking = (id: string): Partial<SessionState> => ({
	needsInput: { interactionId: id, kind: "tool-response", toolCallId: `call-${id}` },
});

const settle = () => Bun.sleep(15);

function codeOf(run: () => unknown): string | undefined {
	try {
		run();
	} catch (error) {
		return error instanceof CodedError ? error.code : String(error);
	}
	return undefined;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-host-push-"));
	sent = [];
	statusOf = () => 201;
	receivers = new Map();
	people = [OWNER, OLYA, BOB];
	host = start();
});

afterEach(() => {
	host.stop();
	rmSync(dir, { recursive: true, force: true });
});

describe("push.subscribe", () => {
	test("stores a known push service's subscription under the connection's device", () => {
		subscribe("d-olya", "olya");
		expect(createPushSubscriptionStore(dir).all()).toMatchObject([
			{ deviceId: "d-olya", subscription: { endpoint: fcm("d-olya") } },
		]);
		host.unsubscribe(deviceOf("d-bob", "bob"), { endpoint: fcm("d-olya") });
		expect(subscribedDevices()).toEqual(["d-olya"]);
		host.unsubscribe(deviceOf("d-olya", "olya"), { endpoint: fcm("d-olya") });
		expect(subscribedDevices()).toEqual([]);
	});

	test("refuses a connection without a device, a broken subscription and an unknown push service", () => {
		const receiver = createTestReceiver(fcm("x"));
		expect(codeOf(() => host.subscribe(LOCAL_OWNER, { subscription: receiver.subscription }))).toBe(
			"WEB_PUSH_NO_DEVICE",
		);
		expect(
			codeOf(() =>
				host.subscribe(deviceOf("d-olya", "olya"), {
					subscription: { ...receiver.subscription, keys: { p256dh: "x", auth: "y" } },
				}),
			),
		).toBe("WEB_PUSH_INVALID");
		for (const endpoint of ["https://127.0.0.1:8080/push", "https://push.example.test/abc"]) {
			expect(
				codeOf(() =>
					host.subscribe(deviceOf("d-olya", "olya"), {
						subscription: { ...receiver.subscription, endpoint },
					}),
				),
			).toBe("WEB_PUSH_ENDPOINT_REFUSED");
		}
		expect(createPushSubscriptionStore(dir).all()).toEqual([]);
	});
});

describe("session state pushes", () => {
	test("a chat that starts waiting pushes, encrypted, to the devices of everyone who reads it", async () => {
		for (const [deviceId, personId] of [
			["d-owner", "owner"],
			["d-olya", "olya"],
			["d-bob", "bob"],
		] as const) {
			subscribe(deviceId, personId);
		}
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(record({ execution: "running", runId: "r1", ...asking("q1") }));
		await settle();
		expect(sent.map((push) => push.url).sort()).toEqual([fcm("d-olya"), fcm("d-owner")]);
		for (const push of sent) {
			expect(payloadOf(push)).toEqual({
				title: "Fix the login redirect",
				body: "Waiting for your input",
				route: "/#/v1/projects/p1/workspaces/w1/chats/s1",
			});
			expect(push.headers).toMatchObject({ Urgency: "high", "Content-Encoding": "aes128gcm" });
			expect(push.headers.Topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
			expect(push.headers.Topic).not.toContain("s1");
		}

		host.observe(record({ execution: "running", runId: "r1", ...asking("q2") }));
		await settle();
		expect(sent).toHaveLength(2);
	});

	test("the owner person's devices always get it, and a removed device's subscription is dropped", async () => {
		subscribe("d-owner", "owner");
		subscribe("d-olya", "olya");
		people = [OWNER];
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(
			record({ completion: { completionId: "c1", outcome: "succeeded" }, completionUnread: true }),
		);
		await settle();
		expect(sent.map((push) => push.url)).toEqual([fcm("d-owner")]);
		expect(payloadOf(sent[0] as Sent)).toMatchObject({ body: "The agent finished" });
		expect(subscribedDevices()).toEqual(["d-owner"]);
	});

	test("a chat answered or read before the delay ends sends nothing", async () => {
		host.stop();
		host = start(40);
		subscribe("d-owner", "owner");
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(record(asking("q1")));
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(
			record({ completion: { completionId: "c1", outcome: "succeeded" }, completionUnread: true }),
		);
		host.observe(
			record({ completion: { completionId: "c1", outcome: "succeeded" }, completionUnread: false }),
		);
		await Bun.sleep(80);
		expect(sent).toEqual([]);
	});

	test("a chat waiting on a guest's approval buzzes only the owner person's devices", async () => {
		subscribe("d-owner", "owner");
		subscribe("d-olya", "olya");
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(
			record({
				execution: "running",
				runId: "r1",
				needsInput: {
					interactionId: "extui_1",
					kind: "dialog",
					request: {
						id: "extui_1",
						sessionId: "s1",
						kind: "select",
						title: "Allow bash for Olya's request?",
						options: ["once", "guest", "deny"],
						answerAccess: "admin",
						guestApproval: { guests: ["Olya"], tool: "bash" },
					},
				},
			}),
		);
		await settle();
		expect(sent.map((push) => push.url)).toEqual([fcm("d-owner")]);
	});

	test("a subscription its push service calls gone is dropped", async () => {
		subscribe("d-owner", "owner");
		statusOf = () => 410;
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(record(asking("q1")));
		await settle();
		expect(sent).toHaveLength(1);
		expect(subscribedDevices()).toEqual([]);
	});
});

describe("push.test and push.openChat", () => {
	test("a test reaches only the asking device, which must have subscribed", async () => {
		subscribe("d-owner", "owner");
		subscribe("d-olya", "olya");
		expect(await host.test(deviceOf("d-olya", "olya"), { endpoint: fcm("d-olya") })).toEqual({
			sent: 1,
		});
		expect(sent.map((push) => push.url)).toEqual([fcm("d-olya")]);
		expect(payloadOf(sent[0] as Sent)).toMatchObject({ title: "ThinkRail", route: "/" });
		await expect(
			host.test(deviceOf("d-bob", "bob"), { endpoint: fcm("d-olya") }),
		).rejects.toMatchObject({ code: "WEB_PUSH_NOT_SUBSCRIBED" });
		await expect(host.test(LOCAL_OWNER, { endpoint: fcm("d-olya") })).rejects.toMatchObject({
			code: "WEB_PUSH_NO_DEVICE",
		});
	});

	test("browsers signed in with one tailnet login each keep their pushes", async () => {
		const login = "tailscale:olya";
		people = [OWNER, person("olya", OLYA.principal.grants, [login])];
		subscribe(login, "olya", "phone");
		subscribe(login, "olya", "laptop");
		host.observe(record({ execution: "running", runId: "r1" }));
		host.observe(record(asking("q1")));
		await settle();
		expect(sent.map((push) => push.url).sort()).toEqual([fcm("laptop"), fcm("phone")]);

		sent = [];
		const olya = deviceOf(login, "olya");
		await host.openChat(olya, { workspaceId: "w1", sessionId: "s1", endpoint: fcm("laptop") });
		expect(sent.map((push) => push.url)).toEqual([fcm("phone")]);

		sent = [];
		await host.test(olya, { endpoint: fcm("laptop") });
		expect(sent.map((push) => push.url)).toEqual([fcm("laptop")]);

		host.unsubscribe(olya, { endpoint: fcm("laptop") });
		sent = [];
		await host.openChat(LOCAL_OWNER, { workspaceId: "w1", sessionId: "s1" });
		expect(sent).toEqual([]);
		await host.test(olya, { endpoint: fcm("phone") });
		expect(sent.map((push) => push.url)).toEqual([fcm("phone")]);
	});

	test("open on my devices pushes the chat route to the owner person's other devices", async () => {
		people = [person("owner", OWNER.principal.grants, ["d-owner", "d-phone"], true), OLYA];
		subscribe("d-owner", "owner");
		subscribe("d-phone", "owner");
		subscribe("d-olya", "olya");
		host.observe(record({}));
		expect(await host.openChat(LOCAL_OWNER, { workspaceId: "w1", sessionId: "s1" })).toEqual({
			sent: 2,
		});
		expect(sent.map((push) => push.url).sort()).toEqual([fcm("d-owner"), fcm("d-phone")]);
		expect(payloadOf(sent[0] as Sent)).toEqual({
			title: "Fix the login redirect",
			body: "Tap to continue this chat here.",
			route: "/#/v1/projects/p1/workspaces/w1/chats/s1",
		});
		sent = [];
		expect(
			await host.openChat(deviceOf("d-phone", "owner"), {
				workspaceId: "w1",
				sessionId: "s1",
				endpoint: fcm("d-phone"),
			}),
		).toEqual({ sent: 1 });
		expect(sent.map((push) => push.url)).toEqual([fcm("d-owner")]);
	});
});

test("the VAPID contact is the first https public URL, else the product's site", () => {
	expect(vapidSubject(["http://10.0.0.2:4000", "https://box.example"])).toBe("https://box.example");
	expect(vapidSubject([])).toBe("https://thinkrail.ai");
});
