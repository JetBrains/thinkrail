import { describe, expect, test } from "bun:test";
import {
	ACCESS_PROTOCOL_VERSION,
	type AccessPrincipalSummary,
	PROTOCOL_VERSION,
	type Workspace,
} from "@thinkrail/contracts";
import { EMPTY_RUNTIME, reduceSessionEvent, useAppStore } from "./appStore";
import { selectChatRole, selectScopedGuest, selectSelfPersonId } from "./selectors";

const workspace = { id: "w1", projectId: "p1" } as Workspace;

function chatRole(
	principal: AccessPrincipalSummary | null,
	protocolVersion: number | null = PROTOCOL_VERSION,
	now = 1_000,
) {
	return selectChatRole(
		{ protocolVersion, accessPrincipal: principal, workspaces: { p1: [workspace] } },
		"w1",
		"s1",
		now,
	);
}

describe("a connection's role on a chat", () => {
	test("is its host role, raised by any live share on the chat, its workspace or its project", () => {
		const guest = (scope: { kind: "project" | "workspace" | "session"; id: string }) =>
			chatRole({
				kind: "person",
				personId: "p_misha",
				role: null,
				grants: [{ role: "prompter", scope }],
			});
		expect(guest({ kind: "session", id: "s1" })).toBe("prompter");
		expect(guest({ kind: "workspace", id: "w1" })).toBe("prompter");
		expect(guest({ kind: "project", id: "p1" })).toBe("prompter");
		expect(guest({ kind: "session", id: "s2" })).toBeNull();
		expect(
			chatRole({
				kind: "person",
				role: "viewer",
				grants: [{ role: "full", scope: { kind: "session", id: "s1" } }],
			}),
		).toBe("full");
		expect(
			chatRole({
				kind: "person",
				role: null,
				grants: [{ role: "full", scope: { kind: "session", id: "s1" }, expiresAt: 500 }],
			}),
		).toBeNull();
	});

	test("is owner on a host older than people and before a welcome names the connection", () => {
		expect(chatRole(null, ACCESS_PROTOCOL_VERSION - 1)).toBe("owner");
		expect(chatRole(null, null)).toBe("owner");
		expect(chatRole({ kind: "person", personId: "p", role: "viewer" }, null)).toBe("viewer");
	});

	test("names the guest and the self a shared chat's authors are compared with", () => {
		const guest: AccessPrincipalSummary = { kind: "person", personId: "p_misha", role: null };
		expect(selectScopedGuest({ accessPrincipal: guest })).toBe(true);
		expect(selectScopedGuest({ accessPrincipal: { ...guest, role: "viewer" } })).toBe(false);
		expect(selectSelfPersonId({ accessPrincipal: guest })).toBe("p_misha");
		expect(selectSelfPersonId({ accessPrincipal: { kind: "owner", role: "owner" } })).toBe("owner");
	});
});

describe("shared chat state", () => {
	test("presence keeps each chat's viewers and forgets a chat nobody looks at", () => {
		const viewer = { id: "p_misha", name: "Misha", owner: false, typing: true };
		useAppStore.getState().applyPresence({ sessionId: "s1", viewers: [viewer] });
		expect(useAppStore.getState().presence.s1).toEqual([viewer]);
		useAppStore.getState().applyPresence({ sessionId: "s1", viewers: [] });
		expect(useAppStore.getState().presence.s1).toBeUndefined();
	});

	test("a tool result keeps who answered it across its end event", () => {
		const answeredBy = { personId: "p_olya", name: "Olya" };
		const ended = reduceSessionEvent(EMPTY_RUNTIME, {
			type: "tool_execution_end",
			toolCallId: "c1",
			toolName: "ask_user_question",
			result: { content: [] },
			isError: false,
		});
		const answered = reduceSessionEvent(ended, {
			type: "message_end",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "ask_user_question",
				content: [{ type: "text", text: "Keep it" }],
				isError: false,
				timestamp: 2,
				answeredBy,
			},
		});
		expect(answered.toolResults.c1).toEqual({
			status: "done",
			raw: { content: [] },
			answeredBy,
		});
		const again = reduceSessionEvent(answered, {
			type: "tool_execution_end",
			toolCallId: "c1",
			toolName: "ask_user_question",
			result: { content: [] },
			isError: false,
		});
		expect(again.toolResults.c1?.answeredBy).toEqual(answeredBy);
	});
});
