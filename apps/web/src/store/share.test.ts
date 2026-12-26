import { describe, expect, test } from "bun:test";
import {
	ACCESS_PROTOCOL_VERSION,
	type AccessPerson,
	type AccessPrincipalSummary,
	type AccessRole,
	type AccessState,
	PROTOCOL_VERSION,
	type Workspace,
	type WsMethodName,
} from "@thinkrail/contracts";
import { EMPTY_RUNTIME, reduceSessionEvent, useAppStore } from "./appStore";
import {
	type AccessTarget,
	selectAllows,
	selectAnswersDialog,
	selectHiddenTools,
	selectLiveGrants,
	selectOffersSkillsReload,
	selectOtherViewers,
	selectOwnPerson,
	selectScopedGuest,
	selectSelfPersonId,
} from "./selectors";

const workspace = { id: "w1", projectId: "p1" } as Workspace;
const CHAT = { workspaceId: "w1", sessionId: "s1" } as const;

function allows(
	principal: AccessPrincipalSummary | null,
	method: WsMethodName,
	target: AccessTarget = CHAT,
	protocolVersion: number | null = PROTOCOL_VERSION,
	now = 1_000,
) {
	return selectAllows(
		{ protocolVersion, accessPrincipal: principal, workspaces: { p1: [workspace] } },
		method,
		target,
		{ now },
	);
}

const hostRole = (role: AccessRole): AccessPrincipalSummary => ({
	kind: "person",
	personId: "p_olya",
	role,
});
const shared = (
	role: AccessRole,
	scope: { kind: "project" | "workspace" | "session"; id: string },
	expiresAt?: number,
): AccessPrincipalSummary => ({
	kind: "person",
	personId: "p_misha",
	role: null,
	grants: [{ role, scope, ...(expiresAt === undefined ? {} : { expiresAt }) }],
});

const person = (id: string, more: Partial<AccessPerson> = {}): AccessPerson => ({
	id,
	name: id,
	createdAt: 0,
	role: "owner",
	owner: false,
	devices: [],
	...more,
});

test("an owner acts for their own person, and the owner token for the host's owner person", () => {
	const accessState = { people: [person("p_first", { owner: true }), person("p_ivan")] };
	const own = (accessPrincipal: AccessPrincipalSummary) =>
		selectOwnPerson({ accessPrincipal, accessState: accessState as AccessState })?.id;
	expect(own({ kind: "person", personId: "p_ivan", role: "owner" })).toBe("p_ivan");
	expect(own({ kind: "owner", role: "owner" })).toBe("p_first");
	expect(own({ kind: "person", personId: "p_gone", role: "owner" })).toBeUndefined();
});

test("a share that has ended no longer counts, though the cached state still lists it", () => {
	const scope = { kind: "session", id: "s1" } as const;
	const grants = [
		{ role: "viewer", scope },
		{ role: "prompter", scope, expiresAt: 1_000 },
	] as const;
	const guest = person("p_guest", { role: null, grants: [...grants] });
	expect(selectLiveGrants(guest, 999)).toEqual([...grants]);
	expect(selectLiveGrants(guest, 1_000)).toEqual([grants[0]]);
	expect(selectLiveGrants(person("p_none"), 0)).toEqual([]);
});

describe("what a connection may do, from METHOD_POLICIES and the welcome's principal", () => {
	test("a host role reaches what its access level includes", () => {
		expect(allows(hostRole("viewer"), "session.getMessages")).toBe(true);
		expect(allows(hostRole("viewer"), "session.prompt")).toBe(false);
		expect(allows(hostRole("viewer"), "session.respondToTool")).toBe(false);
		expect(allows(hostRole("prompter"), "session.respondToTool")).toBe(true);
		expect(allows(hostRole("prompter"), "terminal.attach", { workspaceId: "w1" })).toBe(false);
		expect(allows(hostRole("full"), "terminal.attach", { workspaceId: "w1" })).toBe(true);
		expect(allows(hostRole("full"), "access.state", {})).toBe(false);
		expect(allows(hostRole("owner"), "access.state", {})).toBe(true);
	});

	test("a share on the chat, its workspace or its project reaches what the method names inside it", () => {
		expect(allows(shared("prompter", { kind: "session", id: "s1" }), "session.prompt")).toBe(true);
		expect(allows(shared("prompter", { kind: "workspace", id: "w1" }), "session.prompt")).toBe(
			true,
		);
		expect(allows(shared("prompter", { kind: "project", id: "p1" }), "session.prompt")).toBe(true);
		expect(allows(shared("prompter", { kind: "session", id: "s2" }), "session.prompt")).toBe(false);
		expect(allows(shared("viewer", { kind: "session", id: "s1" }), "session.prompt")).toBe(false);
		expect(
			allows(shared("full", { kind: "session", id: "s1" }), "terminal.attach", {
				workspaceId: "w1",
			}),
		).toBe(false);
		expect(
			allows(shared("full", { kind: "workspace", id: "w1" }), "terminal.attach", {
				workspaceId: "w1",
			}),
		).toBe(true);
		expect(allows(shared("full", { kind: "session", id: "s1" }, 500), "session.prompt")).toBe(
			false,
		);
	});

	test("hides the tools that read the workspace from a guest of one chat only", () => {
		const hidden = (accessPrincipal: AccessPrincipalSummary | null) =>
			selectHiddenTools(
				{
					protocolVersion: PROTOCOL_VERSION,
					accessPrincipal,
					workspaces: { p1: [workspace] },
				},
				"w1",
			);
		expect(hidden(shared("prompter", { kind: "session", id: "s1" }))).toEqual([
			"specs",
			"files",
			"review",
			"artifacts",
		]);
		expect(hidden(shared("viewer", { kind: "workspace", id: "w1" }))).toEqual([]);
		expect(hidden(hostRole("viewer"))).toEqual([]);
		expect(hidden(null)).toEqual([]);
	});

	test("a share reaches a shared method naming nothing, never a host-level one", () => {
		const guest = shared("full", { kind: "session", id: "s1" });
		expect(allows(guest, "model.list", {})).toBe(true);
		expect(allows(guest, "extension.query", {})).toBe(false);
		expect(allows(guest, "editor.list", {})).toBe(false);
		expect(allows(hostRole("viewer"), "extension.query", {})).toBe(false);
		expect(allows(hostRole("prompter"), "extension.query", {})).toBe(true);
	});

	test("allows everything on a host older than people and before a welcome names the connection", () => {
		expect(allows(null, "access.state", {}, ACCESS_PROTOCOL_VERSION - 1)).toBe(true);
		expect(allows(null, "terminal.attach", { workspaceId: "w1" }, null)).toBe(true);
		expect(allows(hostRole("viewer"), "session.prompt", CHAT, ACCESS_PROTOCOL_VERSION - 1)).toBe(
			true,
		);
		expect(allows(hostRole("viewer"), "session.prompt", CHAT, null)).toBe(false);
	});

	test("a dialog asks for its answerAccess on the chat, and admin of the host", () => {
		const state = (principal: AccessPrincipalSummary) => ({
			protocolVersion: PROTOCOL_VERSION,
			accessPrincipal: principal,
			workspaces: { p1: [workspace] },
		});
		const dialog = (answerAccess?: "execute" | "admin") => ({
			sessionId: "s1",
			...(answerAccess ? { answerAccess } : {}),
		});
		const answers = (principal: AccessPrincipalSummary, answerAccess?: "execute" | "admin") =>
			selectAnswersDialog(state(principal), dialog(answerAccess), "w1", 1_000);
		expect(answers(hostRole("viewer"))).toBe(false);
		expect(answers(shared("prompter", { kind: "session", id: "s1" }))).toBe(true);
		expect(answers(shared("prompter", { kind: "session", id: "s1" }), "execute")).toBe(false);
		expect(answers(shared("full", { kind: "session", id: "s1" }), "execute")).toBe(true);
		expect(answers(shared("owner", { kind: "session", id: "s1" }), "admin")).toBe(false);
		expect(answers(hostRole("owner"), "admin")).toBe(true);
	});
});

describe("who a connection is", () => {
	test("names the guest and the self a shared chat's authors are compared with", () => {
		const guest: AccessPrincipalSummary = { kind: "person", personId: "p_misha", role: null };
		expect(selectScopedGuest({ accessPrincipal: guest })).toBe(true);
		expect(selectScopedGuest({ accessPrincipal: { ...guest, role: "viewer" } })).toBe(false);
		expect(selectSelfPersonId({ accessPrincipal: guest })).toBe("p_misha");
		expect(selectSelfPersonId({ accessPrincipal: { kind: "owner", role: "owner" } })).toBeNull();
	});

	test("an owner whose person the host made after the welcome is still not somebody else", () => {
		const store = useAppStore.getState();
		const others = () => selectOtherViewers(useAppStore.getState(), "s1");
		const person = { id: "p_owner", name: "Owner", owner: true } as AccessPerson;
		const unnamed = { id: "owner", name: "", owner: true, typing: false };
		const named = { id: person.id, name: person.name, owner: true, typing: true };
		const misha = { id: "p_misha", name: "Misha", owner: false, typing: true };
		store.installWelcomeSnapshot(
			PROTOCOL_VERSION,
			[],
			[],
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			{ principal: { kind: "owner", role: "owner" } },
		);
		store.applyPresence({ sessionId: "s1", viewers: [unnamed, misha] });
		expect(others()).toEqual([misha]);
		store.applyPresence({ sessionId: "s1", viewers: [named, misha] });
		expect(others()).toEqual([misha]);
		store.installAccessState({ people: [person] } as AccessState);
		expect(selectSelfPersonId(useAppStore.getState())).toBe(person.id);
		store.applyPresence({ sessionId: "s1", viewers: [unnamed, misha] });
		expect(others()).toEqual([misha]);
		useAppStore.setState(useAppStore.getInitialState(), true);
	});

	test("a guest sees the owner among the others", () => {
		const accessPrincipal: AccessPrincipalSummary = {
			kind: "person",
			personId: "p_misha",
			role: null,
		};
		const owner = { id: "p_owner", name: "Owner", owner: true, typing: true };
		const misha = { id: "p_misha", name: "Misha", owner: false, typing: true };
		expect(selectOtherViewers({ accessPrincipal, presence: { s1: [owner, misha] } }, "s1")).toEqual(
			[owner],
		);
	});
});

test("changed skills ask for a reload only of a connection that may reload the chat", () => {
	const offers = (principal: AccessPrincipalSummary, changed = 2) =>
		selectOffersSkillsReload(
			{
				protocolVersion: PROTOCOL_VERSION,
				accessPrincipal: principal,
				workspaces: { p1: [workspace] },
				skillChangeTickByWorkspace: { w1: changed },
				skillsSyncedTickBySession: { s1: 1 },
			},
			"w1",
			"s1",
		);
	expect(offers(hostRole("full"))).toBe(true);
	expect(offers(hostRole("full"), 1)).toBe(false);
	expect(offers(hostRole("prompter"))).toBe(false);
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

	test("a late answer names who gave it on the result it answers", () => {
		const answeredBy = { personId: "p_olya", name: "Olya" };
		const pending = { status: "done" as const, raw: { details: { kind: "ack" } } };
		const answered = reduceSessionEvent(
			{ ...EMPTY_RUNTIME, toolResults: { c1: pending } },
			{
				type: "message_end",
				message: {
					role: "custom",
					customType: "tool-response",
					content: "Keep it",
					display: false,
					details: { toolCallId: "c1", response: "Keep it" },
					timestamp: 2,
					answeredBy,
				},
			},
		);
		expect(answered.toolResponses.c1).toBe("Keep it");
		expect(answered.toolResults.c1).toEqual({ ...pending, answeredBy });
	});
});
