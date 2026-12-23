import { afterEach, expect, jest, test } from "bun:test";
import { SCHEDULED_SEND_LIMIT, type ScheduledSend } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { PersistedScheduledSend } from "../persistence";
import {
	type DeliveryOutcome,
	forgetScheduledSends,
	forgetWorkspaceScheduledSends,
	listScheduledSends,
	MISSED_AFTER_MS,
	scheduleSend,
	sendScheduledNow,
	startScheduledSends,
	stopScheduledSends,
	unscheduleSend,
} from "./index";

const IMAGE = { type: "image" as const, data: "aGk=", mimeType: "image/png" };

interface Harness {
	clock: { now: number };
	saved: PersistedScheduledSend[][];
	delivered: PersistedScheduledSend[];
	published: { sessionId: string; scheduled: ScheduledSend[] }[];
	isOpen: () => boolean;
	outcome: (send: PersistedScheduledSend) => Promise<DeliveryOutcome>;
}

function start(
	load: PersistedScheduledSend[] = [],
	overrides: Partial<Pick<Harness, "outcome">> = {},
): Harness {
	const harness: Harness = {
		clock: { now: 1_000_000 },
		saved: [],
		delivered: [],
		published: [],
		isOpen: () => false,
		outcome: overrides.outcome ?? (async () => "sent"),
	};
	startScheduledSends({
		now: () => harness.clock.now,
		load: () => load,
		save: (scheduled) => harness.saved.push([...scheduled]),
		notify: (_workspaceId, sessionId, scheduled) =>
			harness.published.push({ sessionId, scheduled }),
		deliver: (send, isOpen) => {
			harness.isOpen = isOpen;
			harness.delivered.push(send);
			return harness.outcome(send);
		},
	});
	return harness;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => stopScheduledSends());

test("a scheduled send is stored, listed in time order and published for its chat", () => {
	const h = start();
	scheduleSend({ sessionId: "s1", workspaceId: "w1", text: "later", sendAt: h.clock.now + 60_000 });
	scheduleSend({ sessionId: "s1", workspaceId: "w1", text: "sooner", sendAt: h.clock.now + 5_000 });
	scheduleSend({ sessionId: "s2", workspaceId: "w1", text: "other", sendAt: h.clock.now + 1_000 });
	expect(listScheduledSends("s1").map((send) => send.text)).toEqual(["sooner", "later"]);
	expect(h.saved.at(-1)?.length).toBe(3);
	expect(h.published.at(-1)?.sessionId).toBe("s2");
	expect(h.published.filter((p) => p.sessionId === "s1").at(-1)?.scheduled.length).toBe(2);
});

test("images stay on the host: the wire shape counts them and unschedule returns them", () => {
	const h = start();
	const send = scheduleSend({
		sessionId: "s1",
		workspaceId: "w1",
		text: "",
		images: [IMAGE],
		sendAt: h.clock.now + 1_000,
	});
	expect(send.imageCount).toBe(1);
	expect("images" in send).toBe(false);
	expect(unscheduleSend("s1", send.id)).toEqual({ removed: { text: "", images: [IMAGE] } });
	expect(listScheduledSends("s1")).toEqual([]);
});

test("schedule refuses empty messages, out-of-range times and a full chat", () => {
	const h = start();
	const at = h.clock.now + 1_000;
	const code = (fn: () => unknown) => {
		try {
			fn();
		} catch (error) {
			return error instanceof CodedError ? error.code : String(error);
		}
		return null;
	};
	expect(
		code(() => scheduleSend({ sessionId: "s", workspaceId: "w", text: "  ", sendAt: at })),
	).toBe("SCHEDULE_INVALID");
	expect(
		code(() =>
			scheduleSend({ sessionId: "s", workspaceId: "w", text: "x", sendAt: h.clock.now - 120_000 }),
		),
	).toBe("SCHEDULE_INVALID");
	expect(
		code(() =>
			scheduleSend({
				sessionId: "s",
				workspaceId: "w",
				text: "x",
				sendAt: h.clock.now + 8 * 24 * 3_600_000,
			}),
		),
	).toBe("SCHEDULE_INVALID");
	for (let i = 0; i < SCHEDULED_SEND_LIMIT; i++)
		scheduleSend({ sessionId: "s", workspaceId: "w", text: `m${i}`, sendAt: at });
	expect(
		code(() => scheduleSend({ sessionId: "s", workspaceId: "w", text: "x", sendAt: at })),
	).toBe("SCHEDULE_LIMIT");
});

test("a failed save rejects the request and leaves the list unchanged", () => {
	startScheduledSends({
		now: () => 0,
		load: () => [],
		save: () => {
			throw new Error("disk full");
		},
		notify: () => {},
		deliver: async () => "sent",
	});
	expect(() => scheduleSend({ sessionId: "s", workspaceId: "w", text: "x", sendAt: 10 })).toThrow(
		"disk full",
	);
	expect(listScheduledSends("s")).toEqual([]);
});

test("a due send is delivered once and removed only after delivery is accepted", async () => {
	let accept: (value: DeliveryOutcome) => void = () => {};
	const h = start([], {
		outcome: () =>
			new Promise<DeliveryOutcome>((resolve) => {
				accept = resolve;
			}),
	});
	const send = scheduleSend({
		sessionId: "s1",
		workspaceId: "w1",
		text: "go",
		sendAt: h.clock.now,
	});
	await settle();
	expect(h.delivered.map((d) => d.id)).toEqual([send.id]);
	expect(listScheduledSends("s1")[0]?.sending).toBe(true);
	expect(unscheduleSend("s1", send.id)).toEqual({ removed: null });
	accept("sent");
	await settle();
	expect(listScheduledSends("s1")).toEqual([]);
	expect(h.saved.at(-1)).toEqual([]);
	expect(h.delivered.length).toBe(1);
});

test("one chat's due sends go out in order, one after another", async () => {
	const order: string[] = [];
	const h = start([], {
		outcome: async (send) => {
			order.push(`start:${send.text}`);
			await settle();
			order.push(`end:${send.text}`);
			return "sent";
		},
	});
	scheduleSend({ sessionId: "s1", workspaceId: "w", text: "b", sendAt: h.clock.now - 10 });
	scheduleSend({ sessionId: "s1", workspaceId: "w", text: "a", sendAt: h.clock.now - 20 });
	await new Promise((resolve) => setTimeout(resolve, 40));
	expect(order).toEqual(["start:a", "end:a", "start:b", "end:b"]);
});

test("a refused delivery is kept as failed; Send now retries it", async () => {
	let refuse = true;
	const h = start([], {
		outcome: async () => {
			if (refuse) throw new Error("provider down");
			return "sent";
		},
	});
	const send = scheduleSend({ sessionId: "s1", workspaceId: "w", text: "x", sendAt: h.clock.now });
	await settle();
	expect(listScheduledSends("s1")[0]?.failure).toBe("failed");
	refuse = false;
	await sendScheduledNow("s1", send.id);
	expect(listScheduledSends("s1")).toEqual([]);
	expect(h.delivered.length).toBe(2);
});

test("a send whose chat is gone is dropped instead of failing", async () => {
	const h = start([], { outcome: async () => "gone" });
	scheduleSend({ sessionId: "s1", workspaceId: "w", text: "x", sendAt: h.clock.now });
	await settle();
	expect(listScheduledSends("s1")).toEqual([]);
});

test("sends whose time passed while the host was down are held as missed, not sent", async () => {
	const now = 1_000_000;
	const record = (id: string, sendAt: number): PersistedScheduledSend => ({
		id,
		sessionId: "s1",
		workspaceId: "w",
		text: id,
		sendAt,
		createdAt: 0,
	});
	const h = start([
		record("stale", now - MISSED_AFTER_MS - 1),
		record("just-late", now - 1_000),
		record("future", now + 3_600_000),
	]);
	await settle();
	expect(h.delivered.map((d) => d.id)).toEqual(["just-late"]);
	expect(listScheduledSends("s1").map((s) => [s.id, s.failure ?? null])).toEqual([
		["stale", "missed"],
		["future", null],
	]);
	expect(h.saved[0]?.find((s) => s.id === "stale")?.failure).toBe("missed");
});

test("a deleted chat's sends are forgotten", () => {
	const h = start();
	scheduleSend({ sessionId: "s1", workspaceId: "w", text: "x", sendAt: h.clock.now + 1_000 });
	scheduleSend({ sessionId: "s2", workspaceId: "w", text: "y", sendAt: h.clock.now + 1_000 });
	forgetScheduledSends("s1");
	expect(listScheduledSends("s1")).toEqual([]);
	expect(h.saved.at(-1)?.map((s) => s.sessionId)).toEqual(["s2"]);
});

test("workspace cleanup retires failed and pending records and clears web lists", async () => {
	const h = start([], {
		outcome: async () => {
			throw new Error("refused");
		},
	});
	for (const sessionId of ["a", "b", "other"]) {
		scheduleSend({
			sessionId,
			workspaceId: sessionId === "other" ? "w2" : "w1",
			text: "later",
			images: [IMAGE],
			sendAt: h.clock.now + 60_000,
		});
	}
	await sendScheduledNow("a", listScheduledSends("a")[0]?.id ?? "");
	expect(listScheduledSends("a")[0]?.failure).toBe("failed");
	forgetWorkspaceScheduledSends("w1");
	expect(h.saved.at(-1)?.map((record) => record.sessionId)).toEqual(["other"]);
	expect(h.published.slice(-2)).toEqual([
		{ sessionId: "a", scheduled: [] },
		{ sessionId: "b", scheduled: [] },
	]);
});

test("stopping closes delivery: waiting sends stay stored, an accepted one is removed", async () => {
	const accepted = Promise.withResolvers<DeliveryOutcome>();
	const h = start([], { outcome: () => accepted.promise });
	const first = scheduleSend({
		sessionId: "s1",
		workspaceId: "w1",
		text: "first",
		sendAt: h.clock.now,
	});
	const second = scheduleSend({
		sessionId: "s1",
		workspaceId: "w1",
		text: "second",
		sendAt: h.clock.now,
	});
	void sendScheduledNow("s1", first.id);
	void sendScheduledNow("s1", second.id);
	await settle();
	expect(h.isOpen()).toBe(true);

	void stopScheduledSends();
	expect(h.isOpen()).toBe(false);
	accepted.resolve("sent");
	await settle();

	expect(h.delivered.map((send) => send.text)).toEqual(["first"]);
	expect(h.saved.at(-1)?.map((send) => send.text)).toEqual(["second"]);
});

test("a send stopped before its chat took it stays stored without a failure", async () => {
	const attached = Promise.withResolvers<DeliveryOutcome>();
	const h = start([], { outcome: () => attached.promise });
	const { id } = scheduleSend({
		sessionId: "s1",
		workspaceId: "w1",
		text: "first",
		sendAt: h.clock.now,
	});
	void sendScheduledNow("s1", id);
	await settle();
	void stopScheduledSends();
	attached.resolve("stopped");
	await settle();
	expect(h.saved.at(-1)).toMatchObject([{ text: "first" }]);
	expect(h.saved.at(-1)?.[0]?.failure).toBeUndefined();
});

test("a clock that jumps ahead sends within the recheck interval, not after the full wait", () => {
	jest.useFakeTimers();
	try {
		const h = start();
		scheduleSend({
			sessionId: "s1",
			workspaceId: "w1",
			text: "later",
			sendAt: h.clock.now + 3_600_000,
		});
		jest.advanceTimersByTime(30_000);
		expect(listScheduledSends("s1")[0]?.sending).toBeUndefined();
		h.clock.now += 7_200_000;
		jest.advanceTimersByTime(30_000);
		expect(listScheduledSends("s1")[0]?.sending).toBe(true);
	} finally {
		jest.useRealTimers();
	}
});

test("an unavailable store refuses changes until its records are read", () => {
	const stored = {
		id: "a",
		sessionId: "s1",
		workspaceId: "w1",
		text: "kept",
		sendAt: Date.now() + 60_000,
		createdAt: 0,
	};
	const saved: PersistedScheduledSend[][] = [];
	const published: string[] = [];
	let locked = true;
	startScheduledSends({
		load: () => {
			if (locked) throw new Error("EBUSY");
			return [stored];
		},
		save: (scheduled) => saved.push([...scheduled]),
		notify: (_workspaceId, sessionId) => published.push(sessionId),
		deliver: async () => "sent",
	});
	const schedule = () =>
		scheduleSend({ sessionId: "s2", workspaceId: "w1", text: "new", sendAt: Date.now() + 90_000 });
	expect(schedule).toThrow("could not be read");
	expect(saved).toEqual([]);

	locked = false;
	schedule();
	expect(saved.at(-1)?.map((send) => send.text)).toEqual(["kept", "new"]);
	expect(published).toEqual(["s1", "s2"]);
});

test("a failed claim never dispatches and an abandoned claim stays held", async () => {
	const record = {
		id: "x",
		sessionId: "s",
		workspaceId: "w",
		text: "hold",
		createdAt: 0,
		sendAt: 100,
	};
	let sent = false;
	startScheduledSends({
		now: () => 100,
		load: () => [record],
		save: () => {
			throw new Error("full");
		},
		notify: () => {},
		deliver: async () => {
			sent = true;
			return "sent";
		},
	});
	await settle();
	expect(sent).toBe(false);
	const h = start([{ ...record, claim: process.pid }]);
	await settle();
	expect(h.delivered).toEqual([]);
	expect(listScheduledSends("s")[0]?.failure).toBe("failed");
});

test("cleanup survives an unavailable load and a rejected write", () => {
	let locked = true;
	let full = true;
	const records = ["a", "b", "c"].map((id) => ({
		id,
		sessionId: id,
		workspaceId: id,
		text: id,
		createdAt: 0,
		sendAt: 0,
		failure: "failed" as const,
	}));
	let saved = records.map((r) => r.id);
	startScheduledSends({
		load: () => {
			if (locked) throw new Error("locked");
			return records;
		},
		save: (rows) => {
			if (full) throw new Error("full");
			saved = rows.map((r) => r.id);
		},
		notify: () => {},
		deliver: async () => "sent",
	});
	forgetScheduledSends("a");
	locked = false;
	forgetWorkspaceScheduledSends("b");
	full = false;
	unscheduleSend("c", "missing");
	expect(saved).toEqual(["c"]);
});

test("shutdown waits for the open preflight and a cancelled claim returns to pending", async () => {
	const outcome = Promise.withResolvers<DeliveryOutcome>();
	const h = start([], { outcome: () => outcome.promise });
	scheduleSend({ sessionId: "s", workspaceId: "w", text: "wait", sendAt: h.clock.now });
	await settle();
	expect(h.saved.at(-1)?.[0]?.claim).toBe(process.pid);
	let drained = false;
	const stop = stopScheduledSends().then(() => {
		drained = true;
	});
	await settle();
	expect(drained).toBe(false);
	outcome.resolve("stopped");
	await stop;
	expect(h.saved.at(-1)?.[0]?.claim).toBeUndefined();
});
