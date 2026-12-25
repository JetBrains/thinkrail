import { describe, expect, test } from "bun:test";
import type { SessionState, SessionStateRecord } from "@thinkrail/contracts";
import { createPushTriggers } from "./triggers";

const IDLE: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

const RUNNING: Partial<SessionState> = { execution: "running", runId: "run-1" };

function asking(interactionId: string): Partial<SessionState> {
	return {
		needsInput: { interactionId, kind: "tool-response", toolCallId: `call-${interactionId}` },
	};
}

function finished(
	completionId: string,
	outcome: "succeeded" | "cancelled" = "succeeded",
	unread = true,
): Partial<SessionState> {
	return { completion: { completionId, outcome }, completionUnread: unread };
}

function record(state: Partial<SessionState>, title = "Fix login"): SessionStateRecord {
	return {
		sessionId: "s1",
		workspaceId: "w1",
		projectId: "p1",
		state: { ...IDLE, ...state },
		title,
	};
}

describe("push triggers", () => {
	test("the first record of a chat primes silently, even when it already waits or lights up", () => {
		const triggers = createPushTriggers();
		expect(triggers.observe(record({ ...asking("q1"), ...finished("c0") }))).toBeNull();
		expect(triggers.observe(record(asking("q1")))).toBeNull();
		expect(triggers.titleOf("s1")).toBe("Fix login");
	});

	test("a chat that starts waiting pushes once per needs-input episode", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		expect(triggers.observe(record({ ...RUNNING, ...asking("q1") }))).toEqual({
			sessionId: "s1",
			workspaceId: "w1",
			projectId: "p1",
			kind: "needs-input",
			episode: 1,
		});
		expect(triggers.observe(record({ ...RUNNING, ...asking("q1") }))).toBeNull();
		expect(triggers.observe(record({ ...RUNNING, ...asking("q2") }))).toBeNull();
		expect(triggers.observe(record(RUNNING))).toBeNull();
		expect(triggers.observe(record({ ...RUNNING, ...asking("q3") }))).toMatchObject({
			kind: "needs-input",
			episode: 2,
		});
	});

	test("a delayed needs-input push is due only while that same episode lasts", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		const first = triggers.observe(record(asking("q1")));
		if (!first) throw new Error("expected a trigger");
		expect(triggers.stillDue(first)).toBe(true);
		triggers.observe(record(asking("q2")));
		expect(triggers.stillDue(first)).toBe(true);
		triggers.observe(record(RUNNING));
		expect(triggers.stillDue(first)).toBe(false);
		triggers.observe(record(asking("q3")));
		expect(triggers.stillDue(first)).toBe(false);
	});

	test("a new unread completion pushes once; reading it cancels a delayed push", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		const done = triggers.observe(record(finished("c1")));
		expect(done).toMatchObject({
			kind: "completed",
			completion: { completionId: "c1", outcome: "succeeded" },
		});
		if (!done) throw new Error("expected a trigger");
		expect(triggers.observe(record(finished("c1")))).toBeNull();
		expect(triggers.stillDue(done)).toBe(true);
		triggers.observe(record(finished("c1", "succeeded", false)));
		expect(triggers.stillDue(done)).toBe(false);
		expect(triggers.observe(record(finished("c1")))).toBeNull();
		expect(triggers.stillDue(done)).toBe(false);
	});

	test("relighting a completion the user read by hand never pushes", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		triggers.observe(record(finished("c1", "succeeded", false)));
		expect(triggers.observe(record(finished("c1")))).toBeNull();
	});

	test("a completion held by background work pushes when that work ends", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		expect(
			triggers.observe(record({ ...finished("c1", "succeeded", false), backgroundWork: true })),
		).toBeNull();
		expect(triggers.observe(record(finished("c1")))).toMatchObject({ kind: "completed" });
	});

	test("a cancelled run never pushes", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		expect(triggers.observe(record(finished("c1", "cancelled")))).toBeNull();
	});

	test("a chat with an empty title is named by its first prompt", () => {
		const triggers = createPushTriggers();
		triggers.observe({ ...record(RUNNING, ""), firstPrompt: "Private plan for the team" });
		expect(triggers.titleOf("s1")).toBe("Private plan for the team");
	});

	test("a forgotten chat primes again", () => {
		const triggers = createPushTriggers();
		triggers.observe(record(RUNNING));
		triggers.forget("s1");
		expect(triggers.titleOf("s1")).toBeNull();
		expect(triggers.observe(record(asking("q1")))).toBeNull();
	});
});
