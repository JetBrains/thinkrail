import { describe, expect, test } from "bun:test";
import type { SessionState } from "@thinkrail/contracts";
import { state } from "./attentionFixtures.test";
import { createAttentionObserver } from "./attentionObserver";
import type { AttentionCandidate } from "./detectAttention";
import type { AttentionEvent } from "./formatNotification";

const lit = state({
	needsInput: { interactionId: "tool:i", kind: "tool-response", toolCallId: "i" },
});

function candidate(sessionId: string, s: SessionState): AttentionCandidate {
	return { sessionId, workspaceId: "w1", worktreeName: "branch", state: s };
}

describe("createAttentionObserver", () => {
	function harness() {
		const events: AttentionEvent[] = [];
		const observer = createAttentionObserver((e) => events.push(e));
		const observe = (candidates: AttentionCandidate[], connectionGeneration = 1) =>
			observer.observe({ snapshotInstalled: true, connectionGeneration, candidates });
		return { events, observer, observe };
	}

	test("does nothing before the snapshot is installed", () => {
		const { events, observer } = harness();
		observer.observe({
			snapshotInstalled: false,
			connectionGeneration: 1,
			candidates: [candidate("s1", lit)],
		});
		expect(events).toHaveLength(0);
	});

	test("primes silently on the first installed snapshot, then emits later edges", () => {
		const { events, observe } = harness();
		// Already-lit session at first snapshot must NOT notify (storm suppression).
		observe([candidate("s1", lit)]);
		expect(events).toHaveLength(0);
		// A new session lighting up afterwards is a real edge.
		observe([candidate("s1", lit), candidate("s2", lit)]);
		expect(events.map((e) => e.sessionId)).toEqual(["s2"]);
	});

	test("a reconnect re-primes so the fresh snapshot never storms", () => {
		const { events, observe } = harness();
		observe([candidate("s1", state())]);
		// Reconnect: generation bumps and the snapshot comes back with s1 already lit.
		observe([candidate("s1", lit)], 2);
		expect(events).toHaveLength(0);
	});

	test("an unlit snapshot never emits across repeated observations", () => {
		const { events, observe } = harness();
		for (let i = 0; i < 3; i++) {
			observe([candidate("s1", state()), candidate("s2", state())]);
		}
		expect(events).toHaveLength(0);
	});

	test("a session that disappears and returns lit emits a fresh edge", () => {
		const { events, observe } = harness();
		observe([candidate("s1", lit)]);
		// s1 lit at prime "-> no event; now it leaves the set entirely
		observe([]);
		// returns lit -> a rising edge again
		observe([candidate("s1", lit)]);
		expect(events.map((e) => e.sessionId)).toEqual(["s1"]);
	});

	test("a session going dark then lit again re-emits", () => {
		const { events, observe } = harness();
		observe([candidate("s1", state())]);
		observe([candidate("s1", lit)]);
		observe([candidate("s1", state())]);
		observe([candidate("s1", lit)]);
		expect(events).toHaveLength(2);
	});
});
