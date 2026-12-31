import { expect, test } from "bun:test";
import { type SessionStateRecord, SUBAGENT_QUESTIONS_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { stateForProtocol } from "./sessionStateWire";

const record: SessionStateRecord = {
	sessionId: "s",
	workspaceId: "w",
	projectId: "p",
	title: "",
	state: {
		execution: "idle",
		runId: "u1",
		needsInput: {
			interactionId: "subq:q_1",
			kind: "subagent-question",
			childSessionId: "c",
			questionId: "q_1",
			path: ["worker"],
			question: "Which database?",
			toolName: "ask_user_question",
			args: {},
		},
		completion: null,
		completionUnread: false,
		queuedCount: 0,
		backgroundWork: true,
	},
};

test("a client below v155 never sees a subagent question as needs-input; others see it unchanged", () => {
	const legacy = stateForProtocol(record, SUBAGENT_QUESTIONS_PROTOCOL_VERSION - 1);
	expect(legacy.state.needsInput).toBeNull();
	expect(legacy.state.backgroundWork).toBe(true);
	expect(record.state.needsInput?.kind).toBe("subagent-question");
	expect(stateForProtocol(record, SUBAGENT_QUESTIONS_PROTOCOL_VERSION)).toBe(record);
	expect(stateForProtocol(record, undefined)).toBe(record);
	const dialog = {
		...record,
		state: { ...record.state, needsInput: null },
	};
	expect(stateForProtocol(dialog, 100)).toBe(dialog);
});
