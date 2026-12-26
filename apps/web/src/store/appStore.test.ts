import { beforeEach, expect, spyOn, test } from "bun:test";
import {
	type AppConfig,
	DEFAULT_CONFIG,
	type ExtUiRequest,
	type HostUpdateNotice,
	type PiEvent,
	type Project,
	type SessionEventPayload,
	type SessionStateRecord,
	type SessionSummary,
	type SpecGraphNode,
	type WireModel,
	type Workspace,
	type WorkspaceFsChangedPayload,
	type WorkspaceSkillChange,
} from "@thinkrail/contracts";
import type { HydratedRuntime } from "../chat/hydrate";
import type { ChatTurn, FailureRecovery } from "../chat/types";
import { nullProto, userText } from "../lib";
import {
	BUILTIN_LAYOUT_PRESETS,
	emptyWorkspaceView,
	instantiateWorkbenchFrame,
	projectWorkspaceLayout,
	type WorkspaceLayoutDocument,
} from "../shell/layout";
import {
	captureCenterNavigation,
	chatTabId,
	type EditorTab,
	type ExtensionTab,
	editorSessionId,
	type FileTab,
	isCenterNavigationCurrent,
	isFileComparison,
	layoutOpenOptionsForNavigation,
	planSummarySessionIds,
	type SessionRuntime,
	shouldAdvanceAcceptedNavigation,
	toast,
	useAppStore,
} from "./appStore";
import type { PromptImage } from "./promptImageState";
import {
	selectActiveFilePath,
	selectChatAttended,
	selectCompactionTurnIds,
	selectComposerFocusRequested,
	selectComposerFocusRequestStale,
	selectCurrentRouteChatTarget,
	selectDiffScope,
	selectFilesTreeView,
	selectQuestionMayClaimFocus,
	selectReadyCompletionAck,
	selectSkillsStale,
	selectUnnamedChatFirstPrompts,
	selectWorkspaceNavTick,
	selectWorkspaceSessionIds,
	selectWorkspaceTick,
} from "./selectors";

const emptyHydration = (): HydratedRuntime => ({
	turns: [],
	toolResults: {},
	toolResponses: {},
	turnIdByMessageIndex: [],
});
const agentStart = { type: "agent_start" } as unknown as PiEvent;
const agentEnd = { type: "agent_end", willRetry: false, messages: [] } as unknown as PiEvent;
const agentSettled = (terminal: Extract<PiEvent, { type: "agent_settled" }>["terminal"] = null) =>
	({ type: "agent_settled", terminal }) as PiEvent;
const recoveredOverflow: PiEvent = {
	type: "compaction_end",
	reason: "overflow",
	result: undefined,
	aborted: false,
	willRetry: true,
};
const toolStart = (toolCallId: string) =>
	({ type: "tool_execution_start", toolCallId, toolName: "bash" }) as unknown as PiEvent;
const toolUpdate = (toolCallId: string, partialResult: unknown) =>
	({ type: "tool_execution_update", toolCallId, partialResult }) as unknown as PiEvent;
const toolEnd = (toolCallId: string, result: unknown, isError = false) =>
	({ type: "tool_execution_end", toolCallId, result, isError }) as unknown as PiEvent;
const retryStart = (attempt: number, maxAttempts: number, delayMs: number) =>
	({
		type: "auto_retry_start",
		attempt,
		maxAttempts,
		delayMs,
		errorMessage: "rate limit",
	}) as unknown as PiEvent;
const retryEnd = { type: "auto_retry_end", success: true, attempt: 1 } as unknown as PiEvent;
const summarizationScheduled = (
	attempt: number,
	maxAttempts: number,
	delayMs: number,
): PiEvent => ({
	type: "summarization_retry_scheduled",
	attempt,
	maxAttempts,
	delayMs,
	errorMessage: "stream dropped",
});
const summarizationFinished: PiEvent = { type: "summarization_retry_finished" };
const agentEndError = (errorMessage: string) =>
	({
		type: "agent_end",
		willRetry: false,
		messages: [{ role: "assistant", content: [], stopReason: "error", errorMessage }],
	}) as unknown as PiEvent;
const assistantStart = {
	type: "message_start",
	message: { role: "assistant" },
} as unknown as PiEvent;
const userStart = (text: string) =>
	({
		type: "message_start",
		message: { role: "user", content: [{ type: "text", text }], timestamp: 1 },
	}) as unknown as PiEvent;
const sessionTitleChanged = (name?: string): PiEvent => ({ type: "session_info_changed", name });
const assistantText = (text: string) =>
	({
		type: "message_update",
		assistantMessageEvent: {
			type: "text",
			partial: { role: "assistant", content: [{ type: "text", text }] },
		},
	}) as unknown as PiEvent;
const emptyBottomRegion = (): WorkspaceLayoutDocument["bottom"] => ({
	visible: false,
	height: 0.3,
	alignment: "center",
	groups: [],
});

function hostNotice(
	availableVersion = "0.2.0",
	status?: HostUpdateNotice["status"],
): HostUpdateNotice {
	return {
		currentVersion: "0.1.0",
		channel: "stable",
		availableVersion,
		...(status ? { status } : {}),
	};
}

beforeEach(() => {
	useAppStore.setState({
		status: "connecting",
		connectionGeneration: 0,
		welcomeGeneration: 0,
		protocolVersion: null,
		hostUpdate: null,
		routeChatTarget: null,
		routeChatTargetGeneration: 0,
		sessions: {},
		sessionStateByWorkspace: {},
		sessionStateClock: 0,
		sessionStateSnapshotInstalled: false,
		renderedCompletionBySession: {},
		obscuredChatSessions: {},
		extUiOrphans: [],
		workbenchFrame: null,
		workspaceViewsByWorkspace: {},
		layoutStateReady: false,
		layoutDocumentsByWorkspace: {},
		layoutAttentionByWorkspace: {},
		layoutProjectionEpoch: 0,
		layoutIntents: [],
		tabsByWorkspace: {},
		terminalsByWorkspace: {},
		activeTerminalByWorkspace: {},
		activeTabByWorkspace: {},
		previewTabByWorkspace: {},
		navTickByWorkspace: {},
		closedChatsByWorkspace: {},
		deletedSessionsByWorkspace: {},
		fsChangesByWorkspace: {},
		skillChangeTickByWorkspace: {},
		skillsSyncedTickBySession: {},
		projects: [],
		recentProjects: [],
		workspaces: {},
		removedWorkspaceIds: {},
		expandedProjectIds: {},
		collapsedPanelSections: {},
		selectedProjectId: null,
		activeWorkspaceId: null,
		workspaceSelectionHistory: [],
		activeLogin: null,
		settingsOpen: false,
		settingsSection: "providers",
		settingsTarget: null,
		settingsSectionOpen: false,
		surveyInvitationOpen: false,
		surveyWindowOpen: false,
		inAppSurvey: null,
		chatLineWidth: DEFAULT_CONFIG.chatLineWidth,
		fileLineWidth: DEFAULT_CONFIG.fileLineWidth,
		chatLineWidthBounded: DEFAULT_CONFIG.chatLineWidthBounded,
		fileLineWidthBounded: DEFAULT_CONFIG.fileLineWidthBounded,
		voiceInputEnabled: DEFAULT_CONFIG.voiceInputEnabled,
		chatMessageOrder: "oldest-first",
		toasts: [],
	});
});

test("layout projection epoch advances only when projection invalidation is requested", () => {
	const preset = BUILTIN_LAYOUT_PRESETS.find((candidate) => candidate.id === "balanced");
	if (!preset) throw new Error("missing Balanced preset");
	const frame = instantiateWorkbenchFrame(preset);
	const view = emptyWorkspaceView();
	const payload = {
		frame,
		viewsByWorkspace: { workspace: view },
		documentsByWorkspace: { workspace: projectWorkspaceLayout(frame, view) },
		attentionByWorkspace: {},
		preferences: useAppStore.getState().localLayoutPreferences,
	};
	const store = useAppStore.getState();
	store.applyLocalLayoutState(payload);
	expect(useAppStore.getState().layoutProjectionEpoch).toBe(0);
	useAppStore.getState().applyLocalLayoutState(payload, true);
	expect(useAppStore.getState().layoutProjectionEpoch).toBe(1);
	useAppStore.getState().applyLocalLayoutState(payload);
	expect(useAppStore.getState().layoutProjectionEpoch).toBe(1);
});

function rt(sessionId: string): SessionRuntime {
	const runtime = useAppStore.getState().sessions[sessionId];
	if (!runtime) throw new Error(`no runtime for ${sessionId}`);
	return runtime;
}

function failureRecovery(sessionId: string): FailureRecovery | undefined {
	const error = rt(sessionId).turns.find((turn) => turn.kind === "error");
	return error?.kind === "error" ? error.recovery : undefined;
}

test("connection transitions advance reconnect generations and invalidate old protocol capabilities", () => {
	const store = useAppStore.getState();
	store.setStatus("connected");
	store.installWelcomeSnapshot(55, [], []);
	expect(useAppStore.getState()).toMatchObject({
		status: "connected",
		connectionGeneration: 1,
		protocolVersion: 55,
	});
	store.setStatus("disconnected");
	expect(useAppStore.getState()).toMatchObject({
		status: "disconnected",
		connectionGeneration: 1,
		protocolVersion: null,
	});
	store.setStatus("connecting");
	store.setStatus("connected");
	expect(useAppStore.getState()).toMatchObject({
		status: "connected",
		connectionGeneration: 2,
		protocolVersion: null,
	});
	store.installWelcomeSnapshot(54, [], []);
	expect(useAppStore.getState().protocolVersion).toBe(54);
});

test("pi events route to the right session runtime; chats stay independent", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "high");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(toolStart("t1"), "a");
	expect(rt("a").isStreaming).toBe(true);
	expect(rt("a").toolResults.t1?.status).toBe("running");
	expect(rt("b").isStreaming).toBe(false);
	expect(Object.keys(rt("b").toolResults)).toHaveLength(0);

	store.handlePiEvent(agentStart, "b");
	expect(rt("a").isStreaming).toBe(true);
	expect(rt("b").isStreaming).toBe(true);

	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").isStreaming).toBe(true);
	expect(rt("a").turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(false);
	store.handlePiEvent(agentSettled(), "a");
	expect(rt("a").isStreaming).toBe(false);
	expect(rt("a").turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(true);
	expect(rt("b").isStreaming).toBe(true);
	expect(rt("b").turns).toHaveLength(0);
});

test("a run remembers when it started across retries and forgets it once it settles", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	const now = spyOn(Date, "now").mockReturnValue(10_000);
	try {
		expect(rt("a").runStartedAt).toBeNull();
		store.handlePiEvent(agentStart, "a");
		expect(rt("a").runStartedAt).toBe(10_000);
		now.mockReturnValue(15_000);
		store.handlePiEvent(
			{ type: "agent_end", willRetry: true, messages: [] } as unknown as PiEvent,
			"a",
		);
		store.handlePiEvent(agentStart, "a");
		expect(rt("a").runStartedAt).toBe(10_000);
		const from = rt("a").idleTurnCount ?? 0;
		store.handlePiEvent(agentSettled(), "a");
		expect(rt("a").runStartedAt).toBeNull();
		const settledRun = rt("a").settledRun;
		expect(settledRun).toMatchObject({ from, startedAt: 10_000, settledAt: 15_000 });
		expect(settledRun?.turns[settledRun.end]).toMatchObject({ kind: "system", endedAt: 15_000 });
		expect(settledRun?.turns.at(-1)).toBe(rt("a").turns.at(-1));
		now.mockReturnValue(20_000);
		store.handlePiEvent(agentStart, "a");
		expect(rt("a").runStartedAt).toBe(20_000);
	} finally {
		now.mockRestore();
	}
});

test("the idle turn count marks where the next run's turns begin, for live, hydrated and reconciled chats", () => {
	const store = useAppStore.getState();
	const summary: SessionSummary = {
		sessionId: "idle",
		workspaceId: "ws1",
		title: "Chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 2,
		updatedAt: 0,
		live: true,
	};
	const hydrated = (count: number): HydratedRuntime => ({
		...emptyHydration(),
		turns: Array.from({ length: count }, (_, index) => ({
			kind: "user" as const,
			id: `u${index}`,
			message: { role: "user" as const, content: "hi", timestamp: index },
		})),
	});
	store.hydrateSession(summary, hydrated(2));
	expect(rt("idle").idleTurnCount).toBe(2);
	store.handlePiEvent(agentStart, "idle");
	store.handlePiEvent(agentSettled(), "idle");
	expect(rt("idle").idleTurnCount).toBe(rt("idle").turns.length);
	store.handlePiEvent(agentStart, "idle");
	expect(
		store.reconcileSession(
			{ ...summary, isStreaming: true },
			hydrated(3),
			rt("idle").eventRevision,
			useAppStore.getState().connectionGeneration,
		),
	).toBe(true);
	expect(rt("idle").idleTurnCount).toBeNull();
	expect(
		store.reconcileSession(
			summary,
			hydrated(4),
			rt("idle").eventRevision,
			useAppStore.getState().connectionGeneration,
		),
	).toBe(true);
	expect(rt("idle").idleTurnCount).toBe(4);
	store.hydrateSession({ ...summary, sessionId: "busy", isStreaming: true }, hydrated(1));
	expect(rt("busy").idleTurnCount).toBeNull();
});

test("an ordered Pi-event batch commits once while preserving every session revision", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "high");
	const partial = { content: [{ type: "text", text: "partial" }] };
	const payloads: SessionEventPayload[] = [
		{ sessionId: "a", event: agentStart },
		{ sessionId: "a", event: toolStart("t1") },
		{ sessionId: "b", event: agentStart },
		{ sessionId: "a", event: toolUpdate("t1", partial) },
		{ sessionId: "a", event: agentEnd },
		{ sessionId: "missing", event: agentStart },
	];
	let commits = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		commits += 1;
	});

	store.handlePiEvents(payloads);
	unsubscribe();

	expect(commits).toBe(1);
	expect(rt("a").eventRevision).toBe(4);
	expect(rt("a").isStreaming).toBe(true);
	expect(rt("a").toolResults.t1).toEqual({ status: "running", raw: partial });
	expect(rt("b").eventRevision).toBe(1);
	expect(rt("b").isStreaming).toBe(true);
});

test("a settlement tick survives a batched false-to-false streaming endpoint", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	expect(rt("a").settlementTick).toBe(0);
	let commits = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		commits += 1;
	});

	store.handlePiEvents([
		{ sessionId: "a", event: agentStart },
		{ sessionId: "a", event: agentEnd },
		{ sessionId: "a", event: agentSettled() },
	]);
	unsubscribe();

	expect(commits).toBe(1);
	expect(rt("a").isStreaming).toBe(false);
	expect(rt("a").settlementTick).toBe(1);
	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").settlementTick).toBe(1);
	store.handlePiEvent(agentSettled(), "a");
	expect(rt("a").settlementTick).toBe(2);
});

test("stats refresh ticks survive batching at finalized Pi state boundaries", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	let commits = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		commits += 1;
	});

	store.handlePiEvents([
		{ sessionId: "a", event: agentStart },
		{ sessionId: "a", event: assistantStart },
		{ sessionId: "a", event: assistantText("streaming") },
		{
			sessionId: "a",
			event: {
				type: "message_end",
				message: { role: "toolResult" },
			} as unknown as PiEvent,
		},
		{ sessionId: "a", event: { type: "compaction_start", reason: "manual" } },
		{
			sessionId: "a",
			event: {
				type: "compaction_end",
				reason: "manual",
				result: { tokensBefore: 1_000, estimatedTokensAfter: 200 },
				aborted: false,
				willRetry: false,
			},
		},
		{ sessionId: "a", event: agentEnd },
		{ sessionId: "a", event: agentSettled() },
	]);
	unsubscribe();

	expect(commits).toBe(1);
	expect(rt("a").statsRefreshTick).toBe(3);
	store.handlePiEvent(toolEnd("t1", {}), "a");
	expect(rt("a").statsRefreshTick).toBe(3);
	store.handlePiEvent({ type: "entry_appended", entryType: "custom" }, "a");
	expect(rt("a").statsRefreshTick).toBe(3);
	for (const [index, entryType] of [
		"usage",
		"compaction",
		"branch_summary",
		"context_edit",
	].entries()) {
		store.handlePiEvent({ type: "entry_appended", entryType }, "a");
		expect(rt("a").statsRefreshTick).toBe(4 + index);
	}
});

test("a settled model switch invalidates the chat's stats like a usage boundary, and an unknown chat is untouched", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	const before = rt("a").statsRefreshTick;
	store.invalidateSessionStats("a");
	expect(rt("a").statsRefreshTick).toBe(before + 1);
	const sessions = useAppStore.getState().sessions;
	store.invalidateSessionStats("missing");
	expect(useAppStore.getState().sessions).toBe(sessions);
});

test("a settled resource reload invalidates the chat's stats together with marking its skills synced", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	const before = rt("a").statsRefreshTick;
	store.markSkillsSynced("a", 0);
	expect(rt("a").statsRefreshTick).toBe(before + 1);
	const sessions = useAppStore.getState().sessions;
	store.markSkillsSynced("missing", 0);
	expect(useAppStore.getState().sessions).toBe(sessions);
});

test("a host-fired USER message folds into the transcript; the composer's optimistic twin doesn't duplicate", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(userStart("<review pkg>"), "a");
	expect(rt("a").turns).toHaveLength(1);
	expect(rt("a").turns[0]?.kind).toBe("user");

	store.appendUserMessage("a", "fix the tests");
	store.handlePiEvent(userStart("fix the tests"), "a");
	expect(rt("a").turns.filter((t) => t.kind === "user")).toHaveLength(2);

	store.handlePiEvent(userStart("[thinkrail:todo-nudge] plan changed"), "a");
	expect(rt("a").turns.filter((t) => t.kind === "user")).toHaveLength(2);
});

test("a message sent at the same moment as someone else's shows once, after theirs", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "together", null, "medium");
	store.appendUserMessage("together", "mine");

	store.handlePiEvent(userStart("theirs"), "together");
	store.handlePiEvent(userStart("mine"), "together");

	const texts = rt("together").turns.flatMap((turn) =>
		turn.kind === "user" ? [userText(turn.message.content)] : [],
	);
	expect(texts).toEqual(["theirs", "mine"]);
});

test("sending a message works where crypto.randomUUID is unavailable (plain-http origin)", () => {
	const original = crypto.randomUUID;
	Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
	try {
		const store = useAppStore.getState();
		store.openChatSession("ws1", "insecure", null, "medium");
		store.appendUserMessage("insecure", "hello");
		expect(rt("insecure").turns.filter((t) => t.kind === "user")).toHaveLength(1);
	} finally {
		Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
	}
});

test("a matching user echo adopts the host clock while retaining optimistic identity and attachment labels", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "clock", null, "medium");
	store.appendUserMessage("clock", "fix the tests", [
		{ name: "screen.png", content: { type: "image", data: "test", mimeType: "image/png" } },
	]);
	const optimistic = rt("clock").turns[0];
	if (optimistic?.kind !== "user") throw new Error("optimistic turn missing");
	const message = {
		role: "user" as const,
		content: [{ type: "text" as const, text: "fix the tests" }],
		timestamp: 1_000,
	};
	store.handlePiEvent({ type: "message_start", message }, "clock");
	expect(rt("clock").turns).toEqual([
		{ kind: "user", id: optimistic.id, attachmentNames: ["screen.png"], message },
	]);
	expect(rt("clock").turns[0]).toMatchObject({ attachmentNames: ["screen.png"] });
});

test("a refused message stays its own when somebody else then sends the same text", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "refused", null, "medium");
	const image = { type: "image" as const, data: "mine", mimeType: "image/png" };
	const sentTurnId = store.appendUserMessage("refused", "", [{ name: "mine.png", content: image }]);
	store.appendErrorTurn("refused", "No API key", sentTurnId);
	const message = {
		role: "user" as const,
		content: [{ ...image, data: "theirs" }],
		author: { personId: "p_olya", name: "Olya" },
		timestamp: 1_000,
	};
	store.handlePiEvent({ type: "message_start", message }, "refused");
	expect(rt("refused").turns).toEqual([
		expect.objectContaining({ id: sentTurnId, attachmentNames: ["mine.png"] }),
		expect.objectContaining({ kind: "error" }),
		{ kind: "user", id: expect.any(String), message },
	]);
});

test("a message that may have run returns whole, and its warning outlives the transcript's re-read", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "unconfirmed", null, "medium");
	store.setChatDraft("unconfirmed", "next");
	const content = { type: "image" as const, data: "a", mimeType: "image/png" };
	store.returnPromptToComposer("unconfirmed", {
		text: "deploy",
		attachments: [{ name: "a.png", content }],
		notice: { kind: "unconfirmed" },
	});
	expect(
		store.reconcileSession(
			{
				sessionId: "unconfirmed",
				workspaceId: "ws1",
				title: "Chat",
				model: null,
				thinkingLevel: "medium",
				isStreaming: false,
				messageCount: 0,
				updatedAt: 2,
				live: true,
			},
			{ turns: [], turnIdByMessageIndex: [], toolResults: {}, toolResponses: {} },
			rt("unconfirmed").eventRevision,
			useAppStore.getState().connectionGeneration,
		),
	).toBe(true);
	expect(rt("unconfirmed").draft).toBe("deploy\n\nnext");
	expect(rt("unconfirmed").promptImages.images).toMatchObject([{ name: "a.png", content }]);
	store.returnPromptToComposer("unconfirmed", { text: "", attachments: [] });
	const warning = rt("unconfirmed").sendNotice;
	expect(warning).not.toBeNull();
	store.dismissSendNotice("unconfirmed", null);
	expect(rt("unconfirmed").sendNotice).toBe(warning);
	store.returnPromptToComposer("unconfirmed", {
		text: "again",
		attachments: [],
		notice: { kind: "unconfirmed" },
	});
	store.dismissSendNotice("unconfirmed", warning);
	expect(rt("unconfirmed").sendNotice).not.toBeNull();
	store.dismissSendNotice("unconfirmed", rt("unconfirmed").sendNotice);
	expect(rt("unconfirmed").sendNotice).toBeNull();
});

test("queue_update folds pi's queue into the runtime; the canonical echo lands the turn at its true position", () => {
	const queueUpdate = (steering: string[], followUp: string[], hasImages = false) =>
		({
			type: "queue_update",
			steering,
			followUp,
			...(hasImages ? { hasImages: true } : {}),
		}) as unknown as PiEvent;
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("first reply"), "a");

	store.handlePiEvent(queueUpdate(["course-correct"], ["queued question"], true), "a");
	expect(rt("a").queue).toEqual({
		steering: ["course-correct"],
		followUp: ["queued question"],
		hasImages: true,
	});
	expect(rt("a").turns.filter((t) => t.kind === "user")).toHaveLength(0);

	store.handlePiEvent(queueUpdate([], ["queued question"]), "a");
	store.handlePiEvent(userStart("course-correct"), "a");
	store.handlePiEvent(queueUpdate([], []), "a");
	store.handlePiEvent(userStart("queued question"), "a");

	const turns = rt("a").turns;
	expect(turns.map((t) => t.kind)).toEqual(["assistant", "user", "user"]);
	expect(rt("a").queue).toEqual({ steering: [], followUp: [] });
});

test("normalized session snapshots and pushes gate acknowledgement on the exact rendered result", () => {
	const record = (completionId: string): SessionStateRecord => ({
		sessionId: "state-session",
		workspaceId: "state-workspace",
		projectId: "state-project",
		state: {
			execution: "idle",
			runId: "run",
			needsInput: null,
			completion: { completionId, outcome: "succeeded" },
			completionUnread: true,
			queuedCount: 0,
			backgroundWork: false,
		},
	});
	const ready = () =>
		selectReadyCompletionAck(useAppStore.getState(), "state-workspace", "state-session");
	const store = useAppStore.getState();
	store.setStatus("connected");
	store.openChatSession("state-workspace", "state-session", null, "medium");
	store.installSessionStateSnapshot([record("completion:one")]);
	expect(useAppStore.getState().sessions["state-session"]?.hostState).toEqual(
		record("completion:one").state,
	);
	expect(ready()).toBeNull();
	store.noteRenderedCompletion("state-session", "completion:one");
	expect(ready()).toBe("completion:one");

	store.applySessionState(record("completion:two"));
	expect(ready()).toBeNull();
	store.noteRenderedCompletion("state-session", "completion:one");
	expect(ready()).toBeNull();
	store.noteRenderedCompletion("state-session", "completion:two");
	expect(ready()).toBe("completion:two");

	store.setStatus("disconnected");
	store.setStatus("connected");
	expect(ready()).toBeNull();

	store.deleteChat("state-workspace", "state-session");
	expect(
		useAppStore.getState().sessionStateByWorkspace["state-workspace"]?.["state-session"],
	).toBeUndefined();
	expect(ready()).toBeNull();
});

test("hydrateSession seeds the queue from the summary snapshot", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const summary: SessionSummary = {
		sessionId: "q1",
		workspaceId: "ws1",
		title: "Chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: true,
		messageCount: 1,
		updatedAt: 0,
		live: true,
		queue: { steering: [], followUp: ["waiting in line"] },
	};
	store.hydrateSession(summary, emptyHydration());
	expect(rt("q1").queue).toEqual({ steering: [], followUp: ["waiting in line"] });

	const { queue, ...bare } = summary;
	void queue;
	store.hydrateSession({ ...bare, sessionId: "q2" }, emptyHydration());
	expect(rt("q2").queue).toEqual({ steering: [], followUp: [] });
});

test("Pi's expanded skill echo replaces its matching optimistic slash command in place", () => {
	const expanded =
		'<skill name="review" location="/repo/.pi/skills/review/SKILL.md">\nReferences are relative to /repo/.pi/skills/review.\n\n# Review\n\nInspect the diff.\n</skill>\n\nFocus on src/app.ts.';
	const store = useAppStore.getState();
	store.openChatSession("ws1", "skill", null, "medium");
	store.appendUserMessage("skill", "/skill:review Focus on src/app.ts.");
	const optimistic = rt("skill").turns[0];
	if (optimistic?.kind !== "user") throw new Error("optimistic turn missing");

	store.handlePiEvent(userStart(expanded), "skill");
	const turns = rt("skill").turns;
	expect(turns).toHaveLength(1);
	const canonical = turns[0];
	expect(canonical?.id).toBe(optimistic.id);
	expect(canonical?.kind === "user" && userText(canonical.message.content)).toBe(expanded);

	store.openChatSession("ws1", "mismatch", null, "medium");
	store.appendUserMessage("mismatch", "/skill:other Focus on src/app.ts.");
	store.handlePiEvent(userStart(expanded), "mismatch");
	expect(rt("mismatch").turns.filter((turn) => turn.kind === "user")).toHaveLength(2);
});

test("an assistant turn is built (and replaced, not duplicated) from message_update partials", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("po"), "a");
	store.handlePiEvent(assistantText("pong"), "a");

	const assistants = rt("a").turns.filter((t) => t.kind === "assistant");
	expect(assistants).toHaveLength(1);
	const turn = assistants[0];
	expect(turn?.kind === "assistant" && turn.streaming).toBe(true);
	expect(turn?.kind === "assistant" && turn.message.content[0]?.type === "text").toBe(true);

	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").isStreaming).toBe(true);
	store.handlePiEvent(agentSettled(), "a");
	const after = rt("a");
	expect(after.isStreaming).toBe(false);
	expect(after.currentAssistantId).toBeNull();
	expect(after.turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(true);
});

test("a multi-message turn leaves no assistant turn flagged streaming (no stray live indicator)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("first"), "a");
	store.handlePiEvent(assistantStart, "a");
	expect(rt("a").turns.filter((t) => t.kind === "assistant" && t.streaming)).toHaveLength(0);
	store.handlePiEvent(assistantText("second"), "a");
	const streamingMid = rt("a").turns.filter((t) => t.kind === "assistant" && t.streaming);
	expect(streamingMid).toHaveLength(1);

	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").turns.some((t) => t.kind === "assistant" && t.streaming)).toBe(true);
	store.handlePiEvent(agentSettled(), "a");
	const after = rt("a");
	expect(after.turns.filter((t) => t.kind === "assistant")).toHaveLength(2);
	expect(after.turns.some((t) => t.kind === "assistant" && t.streaming)).toBe(false);
	expect(after.isStreaming).toBe(false);
});

test("message_end finalizes the turn the moment its message completes (not at agent_end)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("asking…"), "a");
	expect(rt("a").turns.some((t) => t.kind === "assistant" && t.streaming)).toBe(true);

	const finalMessage = {
		role: "assistant",
		content: [{ type: "toolCall", id: "ask1", name: "ask_user_question", arguments: {} }],
		stopReason: "toolUse",
	};
	store.handlePiEvent({ type: "message_end", message: finalMessage } as unknown as PiEvent, "a");

	const after = rt("a");
	expect(after.isStreaming).toBe(true);
	expect(after.currentAssistantId).toBeNull();
	const turn = after.turns.find((t) => t.kind === "assistant");
	expect(turn?.kind === "assistant" && turn.streaming).toBe(false);
	expect(turn?.kind === "assistant" && turn.message.stopReason).toBe("toolUse");

	const before = rt("a");
	store.handlePiEvent(
		{ type: "message_end", message: { role: "toolResult" } } as unknown as PiEvent,
		"a",
	);
	const ignored = rt("a");
	expect(ignored.turns).toBe(before.turns);
	expect(ignored.eventRevision).toBe(before.eventRevision + 1);
});

test("a tool-response custom message_end indexes into toolResponses (never the turn list)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const response = { answers: [{ questionIndex: 0, question: "Q?", kind: "text", answer: "A" }] };
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "tool-response",
				content: "User has answered your questions: …",
				display: true,
				details: { toolCallId: "ask1", response },
			},
		} as unknown as PiEvent,
		"a",
	);
	expect(rt("a").toolResponses.ask1).toEqual(response);
	expect(rt("a").turns.filter((t) => t.kind === "assistant" || t.kind === "user")).toHaveLength(0);

	// The response value is opaque to the store — whatever the tool's extension chose rides through.
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "tool-response",
				content: "free text",
				display: true,
				details: { toolCallId: "ask2", response: "free text" },
			},
		} as unknown as PiEvent,
		"a",
	);
	expect(rt("a").toolResponses).toEqual({ ask1: response, ask2: "free text" });

	const before = rt("a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: { role: "custom", customType: "other", content: "x", display: false },
		} as unknown as PiEvent,
		"a",
	);
	const ignored = rt("a");
	expect(ignored.turns).toBe(before.turns);
	expect(ignored.toolResponses).toBe(before.toolResponses);
	expect(ignored.eventRevision).toBe(before.eventRevision + 1);
});

test("a legacy ask-user-answers custom message_end (details.result) indexes into toolResponses too", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const result = {
		answers: [{ questionIndex: 0, question: "Q?", kind: "option", answer: "A" }],
		cancelled: false,
	};
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "ask-user-answers",
				content: "User has answered your questions: …",
				display: true,
				details: { toolCallId: "ask1", result },
			},
		} as unknown as PiEvent,
		"a",
	);
	expect(rt("a").toolResponses.ask1).toEqual(result);
	expect(rt("a").turns.filter((t) => t.kind === "assistant" || t.kind === "user")).toHaveLength(0);
});

test("a subagent-completion custom message_end appends a subagentCompletion turn", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const details = {
		childSessionId: "child-1",
		roleName: "scout",
		task: "map the repo",
		status: "completed",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.01,
			turns: 3,
			contextTokens: 15,
		},
		durationMs: 4200,
	};
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "subagent-completion",
				content: 'Subagent "scout" (child-1) completed:\n\nthe report',
				display: true,
				details,
				timestamp: 4_200,
			},
		} as unknown as PiEvent,
		"a",
	);
	const turn = rt("a").turns.at(-1);
	expect(turn?.kind).toBe("subagentCompletion");
	expect(turn?.kind === "subagentCompletion" && turn.details.childSessionId).toBe("child-1");
	expect(turn?.kind === "subagentCompletion" && turn.text).toContain("the report");
	expect(turn?.kind === "subagentCompletion" && turn.timestamp).toBe(4_200);

	const before = rt("a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "subagent-completion",
				content: "x",
				display: true,
				details: { nope: true },
			},
		} as unknown as PiEvent,
		"a",
	);
	const ignored = rt("a");
	expect(ignored.turns).toBe(before.turns);
	expect(ignored.eventRevision).toBe(before.eventRevision + 1);
});

test("a todo-review-fix custom message_end appends a reviewFix turn", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const details = {
		itemId: "t_1",
		itemTitle: "Wire the login redirect",
		reviewId: "rev_1",
		note: "Two findings below.",
		comments: [{ id: "c_1", kind: "inline", body: "off-by-one", path: "src/a.ts", startLine: 4 }],
	};
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "todo-review-fix",
				content: "Address each review comment above.",
				display: true,
				details,
			},
		} as unknown as PiEvent,
		"a",
	);
	const turn = rt("a").turns.at(-1);
	expect(turn?.kind).toBe("reviewFix");
	expect(turn?.kind === "reviewFix" && turn.details.itemId).toBe("t_1");
	expect(turn?.kind === "reviewFix" && turn.details.comments[0]?.id).toBe("c_1");
	expect(turn?.kind === "reviewFix" && turn.text).toContain("Address each review comment");

	const reviewBefore = rt("a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "custom",
				customType: "todo-review-fix",
				content: "x",
				display: true,
				details: { itemId: "t_1" },
			},
		} as unknown as PiEvent,
		"a",
	);
	const reviewIgnored = rt("a");
	expect(reviewIgnored.turns).toBe(reviewBefore.turns);
	expect(reviewIgnored.eventRevision).toBe(reviewBefore.eventRevision + 1);
});

test("a continuation request and a handoff message_end append their cards", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	const custom = (customType: string, details: unknown) =>
		({
			type: "message_end",
			message: { role: "custom", customType, content: "x", display: true, details, timestamp: 5 },
		}) as unknown as PiEvent;
	store.handlePiEvent(
		custom("continue-in-workspace-request", {
			operationId: "op1",
			projectId: "p1",
			projectName: "repo",
		}),
		"a",
	);
	store.handlePiEvent(
		custom("chat-handoff", {
			operationId: "op1",
			sourceWorkspaceId: "chat-1",
			sourceSessionId: "s-chat",
			summary: "The brief.",
		}),
		"a",
	);
	const [request, handoff] = rt("a").turns.slice(-2);
	expect(request?.kind === "continuationRequest" && request.details.projectName).toBe("repo");
	expect(handoff?.kind === "handoff" && handoff.details.summary).toBe("The brief.");
});

test("the tool lifecycle folds into toolResults (the status + raw the renderers read)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(toolStart("t1"), "a");
	expect(rt("a").toolResults.t1).toEqual({ status: "running", raw: undefined });

	const partial = { content: [{ type: "text", text: "partial" }] };
	store.handlePiEvent(toolUpdate("t1", partial), "a");
	expect(rt("a").toolResults.t1).toEqual({ status: "running", raw: partial });

	const final = { content: [{ type: "text", text: "done" }] };
	store.handlePiEvent(toolEnd("t1", final), "a");
	expect(rt("a").toolResults.t1).toEqual({ status: "done", raw: final });
});

test("a failed tool ends in the error status (the red-path the renderers branch on)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(toolStart("t1"), "a");
	const errResult = { content: [{ type: "text", text: "boom" }] };
	store.handlePiEvent(toolEnd("t1", errResult, true), "a");
	expect(rt("a").toolResults.t1).toEqual({ status: "error", raw: errResult });
});

test("auto-retry adds a countdown turn, and resolving it clears the indicator", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(retryStart(2, 3, 5_000), "a");
	const retry = rt("a").turns.find((t) => t.kind === "retry");
	expect(retry?.kind === "retry" && retry.source).toBe("turn");
	expect(retry?.kind === "retry" && retry.attempt).toBe(2);
	expect(retry?.kind === "retry" && retry.maxAttempts).toBe(3);
	expect(retry?.kind === "retry" && retry.delayMs).toBe(5_000);

	store.handlePiEvent(retryEnd, "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(false);
});

test("summarization retries show their own countdown; re-scheduling replaces, finished clears", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(summarizationScheduled(1, 3, 2_000), "a");
	const first = rt("a").turns.find((t) => t.kind === "retry");
	expect(first?.kind === "retry" && first.source).toBe("summarization");
	expect(first?.kind === "retry" && first.attempt).toBe(1);

	store.handlePiEvent(summarizationScheduled(2, 3, 4_000), "a");
	const retries = rt("a").turns.filter((t) => t.kind === "retry");
	expect(retries.length).toBe(1);
	expect(retries[0]?.kind === "retry" && retries[0].attempt).toBe(2);

	store.handlePiEvent(summarizationFinished, "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(false);
});

test("overlapping turn + summarization retries never clear each other", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(retryStart(1, 3, 1_000), "a");
	store.handlePiEvent(summarizationScheduled(1, 3, 2_000), "a");
	expect(rt("a").turns.filter((t) => t.kind === "retry").length).toBe(2);

	store.handlePiEvent(retryEnd, "a");
	const left = rt("a").turns.filter((t) => t.kind === "retry");
	expect(left.length).toBe(1);
	expect(left[0]?.kind === "retry" && left[0].source).toBe("summarization");

	store.handlePiEvent(summarizationFinished, "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(false);
});

test("a lingering retry countdown is swept up only when the run settles", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(retryStart(1, 3, 1_000), "a");
	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(true);
	store.handlePiEvent(agentSettled(), "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(false);
	expect(rt("a").turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(true);
});

test("auto-retry drops the failed attempt's turn — the retried message must not render twice", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("The answer is"), "a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "The answer is" }],
				stopReason: "error",
				errorMessage: "fetch failed",
			},
		} as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(
		{ type: "agent_end", willRetry: true, messages: [] } as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(retryStart(1, 3, 2_000), "a");
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(true);

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("The answer is 4"), "a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "The answer is 4" }],
				stopReason: "stop",
			},
		} as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(agentSettled(), "a");

	const after = rt("a");
	const assistants = after.turns.filter((t) => t.kind === "assistant");
	expect(assistants).toHaveLength(1);
	expect(
		assistants[0]?.kind === "assistant" &&
			assistants[0].message.content.some((c) => c.type === "text" && c.text === "The answer is 4"),
	).toBe(true);
	expect(after.turns.some((t) => t.kind === "retry")).toBe(false);
	expect(after.turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(true);
});

test("auto-retry with no assistant message yet (error before message_start) drops nothing", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.appendUserMessage("a", "hi");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(
		{ type: "agent_end", willRetry: true, messages: [] } as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(retryStart(1, 3, 2_000), "a");
	expect(rt("a").turns.filter((t) => t.kind === "user")).toHaveLength(1);
	expect(rt("a").turns.some((t) => t.kind === "retry")).toBe(true);
});

test("a turn that ends in a provider error surfaces the error (not a false Done)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEndError("model 'gpt-5.5' not found"), "a");
	expect(rt("a").isStreaming).toBe(true);
	store.handlePiEvent(
		agentSettled({ stopReason: "error", errorMessage: "model 'gpt-5.5' not found" }),
		"a",
	);

	const after = rt("a");
	expect(after.isStreaming).toBe(false);
	const err = after.turns.find((t) => t.kind === "error");
	expect(err?.kind === "error" && err.text).toContain("gpt-5.5");
	expect(failureRecovery("a")).toBe("try-again");
	expect(after.turns.some((t) => t.kind === "system" && t.text === undefined)).toBe(false);
});

test("a run's closer lands before a mid-run result that woke nobody, as hydration orders it", () => {
	const store = useAppStore.getState();
	const stopped = {
		type: "message_end",
		message: {
			role: "custom",
			customType: "background-command-completion",
			content: "Cancelled background command",
			display: true,
			timestamp: 3,
			details: {
				id: "bg-1",
				sessionId: "a",
				name: "e2e",
				status: "stopped",
				startedAt: 1,
				finishedAt: 3,
				exitCode: null,
				output: { text: "", truncated: false },
			},
		},
	} as unknown as PiEvent;
	for (const [terminal, closer] of [
		[{ stopReason: "error", errorMessage: "provider overloaded" }, "error"],
		[null, "system"],
	] as const) {
		store.openChatSession("ws1", "a", null, "medium");
		store.handlePiEvent(agentStart, "a");
		store.handlePiEvent(stopped, "a");
		store.handlePiEvent(agentEnd, "a");
		store.handlePiEvent(agentSettled(terminal), "a");
		expect(
			rt("a")
				.turns.map((turn) => turn.kind)
				.slice(-2),
		).toEqual([closer, "backgroundCommandCompletion"]);
		store.closeChatRuntime("a");
	}
});

test("a terminal length stop is a visible failure, never a false Done", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(agentSettled({ stopReason: "length" }), "a");

	const after = rt("a");
	const error = after.turns.find((turn) => turn.kind === "error");
	expect(error?.kind === "error" && error.failure).toBe("truncated");
	expect(failureRecovery("a")).toBe("try-again");
	expect(after.turns.some((turn) => turn.kind === "system" && turn.text === undefined)).toBe(false);
	expect(after.isStreaming).toBe(false);
});

test("a local follow-on consumes only its session's failure recovery", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	for (const sessionId of ["a", "b"]) {
		store.handlePiEvent(
			agentSettled({ stopReason: "error", errorMessage: "fetch failed" }),
			sessionId,
		);
	}

	store.appendUserMessage("a", "Try again.");

	expect(failureRecovery("a")).toBeUndefined();
	expect(failureRecovery("b")).toBe("try-again");
});

test("another client's agent start consumes only its session's failure recovery", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	for (const sessionId of ["a", "b"]) {
		store.handlePiEvent(
			agentSettled({ stopReason: "error", errorMessage: "fetch failed" }),
			sessionId,
		);
	}

	store.handlePiEvent(agentStart, "b");

	expect(failureRecovery("a")).toBe("try-again");
	expect(failureRecovery("b")).toBeUndefined();
});

test("a successful overflow compaction removes the superseded assistant attempt", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("incomplete"), "a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "incomplete" }],
				stopReason: "length",
			},
		} as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(agentEnd, "a");
	expect(rt("a").turns.filter((turn) => turn.kind === "assistant")).toHaveLength(1);

	store.handlePiEvent(recoveredOverflow, "a");
	expect(rt("a").turns.filter((turn) => turn.kind === "assistant")).toHaveLength(0);
	expect(rt("a").isStreaming).toBe(true);
});

test("overflow recovery never removes an older failure when this attempt was not observed", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("old failed answer"), "a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "old failed answer" }],
				stopReason: "error",
				errorMessage: "old failure",
			},
		} as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(agentEndError("old failure"), "a");
	store.handlePiEvent(agentSettled({ stopReason: "error", errorMessage: "old failure" }), "a");
	expect(rt("a").turns.filter((turn) => turn.kind === "assistant")).toHaveLength(1);

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(recoveredOverflow, "a");

	expect(rt("a").turns.filter((turn) => turn.kind === "assistant")).toHaveLength(1);
});

const compactionStart = (reason: "manual" | "threshold" | "overflow" = "threshold"): PiEvent => ({
	type: "compaction_start",
	reason,
});
const compactionEnd = (over: Partial<Extract<PiEvent, { type: "compaction_end" }>> = {}): PiEvent =>
	({
		type: "compaction_end",
		reason: "threshold",
		result: { tokensBefore: 268_909, estimatedTokensAfter: 12_000 },
		aborted: false,
		willRetry: false,
		...over,
	}) as PiEvent;
const compactionTurns = (sessionId: string) =>
	rt(sessionId).turns.filter(
		(turn): turn is Extract<ChatTurn, { kind: "compaction" }> => turn.kind === "compaction",
	);

test("compaction lifecycle: a running notice settles in place (same id) with the token figures", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(compactionStart(), "a");
	const running = compactionTurns("a");
	expect(running).toMatchObject([{ status: "running" }]);
	expect(rt("a").isStreaming).toBe(true);
	expect(
		rt("a").turns.filter((turn) => turn.kind === "system" && turn.text === undefined),
	).toHaveLength(0);

	store.handlePiEvent(compactionEnd(), "a");
	expect(compactionTurns("a")).toMatchObject([
		{ id: running[0]?.id, status: "done", tokensBefore: 268_909, tokensAfter: 12_000 },
	]);

	store.handlePiEvent(agentSettled(), "a");
	const turns = rt("a").turns;
	expect(turns.at(-1)).toMatchObject({ kind: "system" });
	expect(turns.at(-2)).toMatchObject({ kind: "compaction", status: "done" });
});

test("the incident sequence: truncated response → compacting → compacted-resuming, never a misleading Done", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText(""), "a");
	store.handlePiEvent(
		{
			type: "message_end",
			message: { role: "assistant", content: [], stopReason: "length" },
		} as unknown as PiEvent,
		"a",
	);
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(compactionStart("overflow"), "a");
	expect(compactionTurns("a")).toMatchObject([{ status: "running" }]);

	store.handlePiEvent(
		compactionEnd({ reason: "overflow", willRetry: true, result: { tokensBefore: 268_909 } }),
		"a",
	);
	expect(compactionTurns("a")).toMatchObject([
		{ status: "done", resuming: true, tokensBefore: 268_909 },
	]);
	expect(rt("a").turns.filter((turn) => turn.kind === "assistant")).toHaveLength(0);
	expect(rt("a").isStreaming).toBe(true);
	expect(
		rt("a").turns.filter((turn) => turn.kind === "system" && turn.text === undefined),
	).toHaveLength(0);

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("finished the rebase"), "a");
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(agentSettled(), "a");
	expect(rt("a").turns.at(-1)).toMatchObject({ kind: "system" });
	expect(rt("a").isStreaming).toBe(false);
	expect(compactionTurns("a")[0]?.resuming).toBeUndefined();
});

test("a failed compaction settles into a visible, actionable notice — and a cancelled one into a muted record", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(compactionStart("manual"), "a");
	store.handlePiEvent(
		compactionEnd({ reason: "manual", result: undefined, errorMessage: "Compaction failed: boom" }),
		"a",
	);
	expect(compactionTurns("a")).toMatchObject([
		{ status: "failed", detail: "Compaction failed: boom" },
	]);

	store.handlePiEvent(compactionStart("manual"), "a");
	store.handlePiEvent(compactionEnd({ reason: "manual", result: undefined, aborted: true }), "a");
	expect(compactionTurns("a")).toMatchObject([{ status: "failed" }, { status: "cancelled" }]);
});

test("manual compaction rejection appends one failed row only when no lifecycle was observed", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const beforeEarlyFailure = selectCompactionTurnIds(useAppStore.getState(), "a");
	store.appendCompactionFailureUnlessObserved("a", beforeEarlyFailure, "host unavailable");
	expect(compactionTurns("a")).toMatchObject([{ status: "failed", detail: "host unavailable" }]);

	const beforePiFailure = selectCompactionTurnIds(useAppStore.getState(), "a");
	store.handlePiEvent(compactionStart("manual"), "a");
	store.handlePiEvent(
		compactionEnd({ reason: "manual", result: undefined, errorMessage: "Nothing to compact" }),
		"a",
	);
	store.appendCompactionFailureUnlessObserved("a", beforePiFailure, "request rejected");

	expect(compactionTurns("a")).toMatchObject([
		{ status: "failed", detail: "host unavailable" },
		{ status: "failed", detail: "Nothing to compact" },
	]);
});

test("a compaction_end with no observed start still lands a settled notice (connected mid-compaction)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(compactionEnd(), "a");
	expect(compactionTurns("a")).toMatchObject([
		{ status: "done", tokensBefore: 268_909, tokensAfter: 12_000 },
	]);
});

test("compact-and-retry produces one completion marker at final settlement", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEnd, "a");
	store.handlePiEvent(recoveredOverflow, "a");
	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(agentEnd, "a");
	expect(
		rt("a").turns.filter((turn) => turn.kind === "system" && turn.text === undefined),
	).toHaveLength(0);

	store.handlePiEvent(agentSettled(), "a");
	expect(
		rt("a").turns.filter((turn) => turn.kind === "system" && turn.text === undefined),
	).toHaveLength(1);
});

test("appendErrorTurn surfaces a failed send (a rejected prompt) as a visible error turn", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.appendUserMessage("a", "do the thing");
	store.appendErrorTurn("a", "No API key configured for provider openai");

	const err = rt("a").turns.find((t) => t.kind === "error");
	expect(err?.kind === "error" && err.text).toContain("No API key");
	expect(failureRecovery("a")).toBeUndefined();
	expect(rt("a").isStreaming).toBe(false);
});

test("a rejected queued send cannot settle work the host is still running", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.handlePiEvent(agentStart, "a");
	store.handlePiEvent(assistantStart, "a");
	store.handlePiEvent(assistantText("still working"), "a");
	const currentAssistantId = rt("a").currentAssistantId;

	store.appendErrorTurn("a", "follow-up rejected");

	expect(rt("a").isStreaming).toBe(true);
	expect(rt("a").currentAssistantId).toBe(currentAssistantId);
	expect(rt("a").turns.at(-1)).toMatchObject({ kind: "error", text: "follow-up rejected" });
});

test("a message_update with no prior message_start still builds the turn (mid-stream hydration)", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.handlePiEvent(assistantText("partial reply"), "a");
	expect(rt("a").turns.filter((t) => t.kind === "assistant")).toHaveLength(1);
	expect(rt("a").currentAssistantId).not.toBeNull();

	store.handlePiEvent(assistantText("partial reply"), "a");
	expect(rt("a").turns.filter((t) => t.kind === "assistant")).toHaveLength(1);
});

test("a mid-stream client given only the newest partial before message_end keeps the finished answer", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "held", null, "medium");
	const final = { role: "assistant", content: [{ type: "text", text: "whole reply" }] };

	store.handlePiEvent({ type: "message_end", message: final } as unknown as PiEvent, "held");
	expect(rt("held").turns.filter((t) => t.kind === "assistant")).toHaveLength(0);

	store.handlePiEvent(assistantText("whole re"), "held");
	store.handlePiEvent({ type: "message_end", message: final } as unknown as PiEvent, "held");
	const assistants = rt("held").turns.filter((t) => t.kind === "assistant");
	expect(assistants).toHaveLength(1);
	expect(assistants[0]).toMatchObject({ streaming: false, message: final });
});

test("a durable session title event renames an open chat without moving attention", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "named", null, "medium");
	const before = useAppStore.getState();
	const activeTab = before.activeTabByWorkspace.ws1;
	const navTick = before.navTickByWorkspace.ws1;

	store.handlePiEvent(sessionTitleChanged("Fix auth redirect"), "named");

	const after = useAppStore.getState();
	expect(
		after.tabsByWorkspace.ws1?.find((tab) => tab.kind === "chat" && tab.sessionId === "named")
			?.name,
	).toBe("Fix auth redirect");
	expect(after.activeTabByWorkspace.ws1).toBe(activeTab);
	expect(after.navTickByWorkspace.ws1).toBe(navTick);
	expect(rt("named").eventRevision).toBe(1);
});

test("a durable session title event renames the chat's plan tab with it, open or closed", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "planned", null, "medium");
	store.openDoc({
		kind: "plan",
		id: "ws1:plan:planned",
		workspaceId: "ws1",
		name: "",
		sessionId: "planned",
	});
	const planName = () =>
		useAppStore
			.getState()
			.tabsByWorkspace.ws1?.find((tab) => tab.kind === "plan" && tab.sessionId === "planned")?.name;
	const queuedPlanName = () => {
		const queued = useAppStore
			.getState()
			.layoutIntents.find(
				(intent) =>
					intent.kind === "open" &&
					intent.tab.kind === "plan" &&
					intent.tab.sessionId === "planned",
			);
		return queued?.kind === "open" ? queued.tab.name : undefined;
	};

	store.handlePiEvent(sessionTitleChanged("Auth refactor"), "planned");
	expect(planName()).toBe("Auth refactor");
	expect(queuedPlanName()).toBe("Auth refactor");

	store.closeChatToHistory("planned", true, "ws1");
	store.handlePiEvent(sessionTitleChanged("Auth refactor, take two"), "planned");
	expect(planName()).toBe("Auth refactor, take two");
	expect(useAppStore.getState().closedChatsByWorkspace.ws1?.[0]?.title).toBe(
		"Auth refactor, take two",
	);
});

test("a durable title refreshes a placed plan document's name without requesting activation", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "placed-plan", null, "medium");
	useAppStore.setState((state) => ({
		tabsByWorkspace: {
			...state.tabsByWorkspace,
			ws1: [
				...(state.tabsByWorkspace.ws1 ?? []),
				{ kind: "plan", id: "plan-cache", workspaceId: "ws1", name: "", sessionId: "placed-plan" },
			],
		},
		layoutIntents: [],
		layoutDocumentsByWorkspace: {
			ws1: {
				version: 2,
				center: {
					kind: "group",
					id: "center",
					tabs: [
						{ kind: "chat", id: "chat-placement", name: "", sessionId: "placed-plan" },
						{
							kind: "document",
							id: "plan-placement",
							name: "",
							documentKind: "todo-plan",
							sourceId: "placed-plan",
							docPath: "TODO.md",
						},
					],
				},
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: emptyBottomRegion(),
				toolRestoreTargets: {},
			},
		},
	}));

	store.handlePiEvent(sessionTitleChanged("Auth refactor"), "placed-plan");

	const state = useAppStore.getState();
	expect(state.tabsByWorkspace.ws1?.find((tab) => tab.id === "plan-cache")?.name).toBe(
		"Auth refactor",
	);
	expect(state.layoutIntents).toHaveLength(2);
	expect(state.layoutIntents).toContainEqual(
		expect.objectContaining({
			kind: "open",
			intent: "keep",
			activate: false,
			tab: expect.objectContaining({ kind: "plan", id: "plan-placement", name: "Auth refactor" }),
		}),
	);
	expect(state.layoutIntents).toContainEqual(
		expect.objectContaining({
			tab: expect.objectContaining({ kind: "chat", id: "chat-placement", name: "Auth refactor" }),
		}),
	);
});

test("a durable session title event renames closed history and clears it back to untitled", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "closed-title", null, "medium");
	store.closeChatToHistory("closed-title", true, "ws1");

	store.handlePiEvent(sessionTitleChanged("Closed work"), "closed-title");
	expect(useAppStore.getState().closedChatsByWorkspace.ws1?.[0]?.title).toBe("Closed work");
	store.handlePiEvent(sessionTitleChanged(), "closed-title");
	expect(useAppStore.getState().closedChatsByWorkspace.ws1?.[0]?.title).toBe("");
});

test("a durable title updates a known tab without conjuring a runtime or title-event buffer", () => {
	useAppStore.setState({
		tabsByWorkspace: {
			ws1: [
				{
					kind: "chat",
					id: chatTabId("ws1", "tab-only-title"),
					workspaceId: "ws1",
					name: "Chat",
					sessionId: "tab-only-title",
				},
			],
		},
	});
	const sessions = useAppStore.getState().sessions;

	useAppStore
		.getState()
		.handlePiEvent(sessionTitleChanged("Named before hydrate"), "tab-only-title");

	const after = useAppStore.getState();
	expect(after.tabsByWorkspace.ws1?.[0]?.name).toBe("Named before hydrate");
	expect(after.sessions).toBe(sessions);
	expect(after.extUiOrphans).toEqual([]);
});

test("an event for an unknown session is a no-op (no runtime is conjured)", () => {
	const before = useAppStore.getState();
	before.handlePiEvent(agentStart, "ghost");
	useAppStore.getState().handlePiEvent(sessionTitleChanged("Ghost title"), "ghost");
	const after = useAppStore.getState();
	expect(after.sessions).toBe(before.sessions);
	expect(after.sessions.ghost).toBeUndefined();
	expect(after.tabsByWorkspace).toBe(before.tabsByWorkspace);
	expect(after.extUiOrphans).toEqual([]);
});

test("closeChatRuntime drops only its own runtime", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	store.handlePiEvent(agentStart, "b");

	store.closeChatRuntime("a");
	expect(useAppStore.getState().sessions.a).toBeUndefined();
	expect(rt("b").isStreaming).toBe(true);
});

test("extension editor text waits for the addressed composer and a replacement can clear it", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	store.setChatDraft("a", "Old draft");
	store.setChatDraft("b", "Other chat");
	store.applyExtUi({
		id: "edit-a",
		sessionId: "a",
		kind: "setEditorText",
		text: "New 中文\ndraft",
	});
	expect(rt("a").composerEdit).toEqual({ id: "edit-a", kind: "replace", text: "New 中文\ndraft" });
	expect(rt("a").draft).toBe("Old draft");
	expect(rt("b").composerEdit).toBeNull();
	store.applyExtUi({ id: "clear-a", sessionId: "a", kind: "setEditorText", text: "" });
	expect(rt("a").composerEdit).toEqual({ id: "clear-a", kind: "replace", text: "" });
	store.consumeComposerEdit("a", "edit-a");
	expect(rt("a").composerEdit?.id).toBe("clear-a");
	store.consumeComposerEdit("a", "clear-a");
	expect(rt("a").composerEdit).toBeNull();
});

test("pending extension pastes fold into the edit a composer applies once", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.applyExtUi({ id: "p1", sessionId: "a", kind: "pasteToEditor", text: "one" });
	store.applyExtUi({ id: "p2", sessionId: "a", kind: "pasteToEditor", text: " two" });
	expect(rt("a").composerEdit).toEqual({ id: "p2", kind: "paste", text: "one two" });
	store.applyExtUi({ id: "r", sessionId: "a", kind: "setEditorText", text: "Base" });
	store.applyExtUi({ id: "p3", sessionId: "a", kind: "pasteToEditor", text: " tail" });
	expect(rt("a").composerEdit).toEqual({ id: "p3", kind: "replace", text: "Base tail" });
});

test("extension editor text received before a chat opens is applied in order", () => {
	const store = useAppStore.getState();
	store.applyExtUi({ id: "edit-first", sessionId: "later", kind: "setEditorText", text: "First" });
	store.applyExtUi({ id: "paste-last", sessionId: "later", kind: "pasteToEditor", text: " last" });
	store.openChatSession("ws1", "other", null, "medium");
	expect(rt("other").composerEdit).toBeNull();
	store.openChatSession("ws1", "later", null, "medium");
	expect(rt("later").composerEdit).toEqual({
		id: "paste-last",
		kind: "replace",
		text: "First last",
	});
	expect(useAppStore.getState().extUiOrphans).toEqual([]);
});

test("image drafts stay with their own runtime and unknown-session updates are ignored", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	const image: PromptImage = {
		id: "picked",
		name: "picked.png",
		content: { type: "image", mimeType: "image/png", data: "eA==" },
	};
	store.updateChatPromptImages("a", (current) => ({ ...current, images: [image], pending: 1 }));
	store.setChatDraft("a", "keep this image");
	expect(rt("a").promptImages.images).toEqual([image]);
	expect(rt("a").promptImages.pending).toBe(1);
	expect(rt("b").promptImages.images).toEqual([]);
	expect(rt("b").promptImages.pending).toBe(0);
	store.updateChatPromptImages("missing", () => {
		throw new Error("a missing runtime must not run an image update");
	});
	expect(useAppStore.getState().sessions.missing).toBeUndefined();
});

test("closing a chat drops its image draft and reopening gets a new decode generation", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.updateChatPromptImages("a", (current) => ({ ...current, pending: 1 }));
	const generation = rt("a").promptImages.generation;
	store.closeChatRuntime("a");
	store.updateChatPromptImages("a", () => {
		throw new Error("a late decode must not resurrect its closed runtime");
	});
	expect(useAppStore.getState().sessions.a).toBeUndefined();
	store.openChatSession("ws1", "a", null, "medium");
	expect(rt("a").promptImages.generation).not.toBe(generation);
	expect(rt("a").promptImages.images).toEqual([]);
	expect(rt("a").promptImages.pending).toBe(0);
	expect(rt("a").promptImages.errors).toEqual([]);
});

test("applyExtUi routes a dialog to its session; the reply clears only that one", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");

	const dialog: ExtUiRequest = {
		id: "d1",
		sessionId: "a",
		kind: "confirm",
		title: "Proceed?",
		message: "Apply?",
	};
	store.applyExtUi(dialog);
	expect(rt("a").pendingExtUi?.id).toBe("d1");
	expect(rt("b").pendingExtUi).toBeNull();

	store.clearPendingExtUi("a", "d1");
	expect(rt("a").pendingExtUi).toBeNull();
});

test("applyExtUi reads a notify's level: only an error becomes an error turn", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	store.applyExtUi({
		id: "n1",
		sessionId: "a",
		kind: "notify",
		message: "Just so you know",
		level: "info",
	});
	store.applyExtUi({
		id: "n2",
		sessionId: "a",
		kind: "notify",
		message: "Careful",
		level: "warning",
	});
	store.applyExtUi({
		id: "n3",
		sessionId: "a",
		kind: "notify",
		message: "Extension theme-probe.ts failed on session_start: theme.fg is not a function",
		level: "error",
	});

	expect(rt("a").turns.slice(-3)).toMatchObject([
		{ kind: "system", text: "Just so you know" },
		{ kind: "system", text: "Careful" },
		{
			kind: "error",
			text: "Extension theme-probe.ts failed on session_start: theme.fg is not a function",
		},
	]);
});

test("an ext-UI frame that beats its session.create response is replayed, not dropped", () => {
	const store = useAppStore.getState();

	store.applyExtUi({
		id: "s1",
		sessionId: "late",
		kind: "setStatus",
		key: "test",
		text: "Theme works",
	});
	store.applyExtUi({
		id: "n1",
		sessionId: "late",
		kind: "notify",
		message: "Extension theme-probe.ts failed on session_start: theme.fg is not a function",
		level: "error",
	});
	expect(useAppStore.getState().sessions.late).toBeUndefined();

	store.openChatSession("ws1", "late", null, "medium");

	expect(rt("late").extUiStatus).toEqual({ test: "Theme works" });
	expect(rt("late").turns.at(-1)).toMatchObject({
		kind: "error",
		text: "Extension theme-probe.ts failed on session_start: theme.fg is not a function",
	});
	expect(useAppStore.getState().extUiOrphans).toEqual([]);
});

test("an extra-usage notice survives the create race, dismisses per chat, and silences every chat", () => {
	const store = useAppStore.getState();
	store.applyExtUi({ id: "x1", sessionId: "a", kind: "notice", notice: "anthropicExtraUsage" });
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	store.openChatSession("ws1", "c", null, "medium");
	store.applyExtUi({ id: "x2", sessionId: "b", kind: "notice", notice: "anthropicExtraUsage" });
	store.applyExtUi({ id: "x3", sessionId: "c", kind: "notice", notice: "anthropicExtraUsage" });
	expect(rt("a").notice).toBe("anthropicExtraUsage");

	store.dismissSessionNotice("a");
	expect(rt("a").notice).toBeNull();
	expect(rt("b").notice).toBe("anthropicExtraUsage");

	store.silenceNotice("anthropicExtraUsage");
	expect(rt("b").notice).toBeNull();
	expect(rt("c").notice).toBeNull();
});

test("Don't warn again also drops a buffered notice for a chat not opened yet", () => {
	const store = useAppStore.getState();
	store.applyExtUi({ id: "x4", sessionId: "later", kind: "notice", notice: "anthropicExtraUsage" });
	store.applyExtUi({ id: "s4", sessionId: "later", kind: "setStatus", key: "k", text: "kept" });
	store.silenceNotice("anthropicExtraUsage");
	store.openChatSession("ws1", "later", null, "medium");
	expect(rt("later").notice).toBeNull();
	expect(rt("later").extUiStatus).toEqual({ k: "kept" });
});

test("a dialog for an unknown session is dropped, never replayed as a phantom", () => {
	const store = useAppStore.getState();

	store.applyExtUi({
		id: "d-late",
		sessionId: "dialog",
		kind: "confirm",
		title: "Proceed?",
		message: "Apply?",
	});
	expect(useAppStore.getState().extUiOrphans).toEqual([]);

	store.openChatSession("ws1", "dialog", null, "medium");
	expect(rt("dialog").pendingExtUi).toBeNull();
	expect(rt("dialog").extUiQueue).toEqual([]);
});

test("an exact host-authored pending dialog replays when its session hydrates", () => {
	const store = useAppStore.getState();
	const request = {
		id: "d-authoritative",
		sessionId: "dialog-authoritative",
		kind: "confirm" as const,
		title: "Proceed?",
		message: "Apply?",
	};
	store.installSessionStateSnapshot([
		{
			sessionId: request.sessionId,
			workspaceId: "ws1",
			projectId: "p1",
			state: {
				execution: "running",
				runId: "run-dialog",
				needsInput: {
					interactionId: `dialog:${request.id}`,
					kind: "dialog",
					request,
				},
				completion: null,
				completionUnread: false,
				queuedCount: 0,
				backgroundWork: false,
			},
		},
	]);
	store.applyExtUi(request);
	expect(useAppStore.getState().extUiOrphans).toEqual([request]);

	store.openChatSession("ws1", request.sessionId, null, "medium");
	expect(rt(request.sessionId).pendingExtUi).toEqual(request);
	expect(useAppStore.getState().extUiOrphans).toEqual([]);
	store.applySessionState({
		sessionId: request.sessionId,
		workspaceId: "ws1",
		projectId: "p1",
		state: {
			execution: "running",
			runId: "run-dialog",
			needsInput: null,
			completion: null,
			completionUnread: false,
			queuedCount: 0,
			backgroundWork: false,
		},
	});
	expect(rt(request.sessionId).pendingExtUi).toBeNull();
});

test("a peer-cleared host dialog cannot replay from the orphan buffer", () => {
	const store = useAppStore.getState();
	const request = {
		id: "d-peer-cleared",
		sessionId: "dialog-peer-cleared",
		kind: "confirm" as const,
		title: "Proceed?",
		message: "Apply?",
	};
	const base = {
		sessionId: request.sessionId,
		workspaceId: "ws1",
		projectId: "p1",
	};
	store.applySessionState({
		...base,
		state: {
			execution: "running",
			runId: "run-dialog",
			needsInput: {
				interactionId: `dialog:${request.id}`,
				kind: "dialog",
				request,
			},
			completion: null,
			completionUnread: false,
			queuedCount: 0,
			backgroundWork: false,
		},
	});
	store.applyExtUi(request);
	expect(useAppStore.getState().extUiOrphans).toEqual([request]);
	store.applySessionState({
		...base,
		state: {
			execution: "running",
			runId: "run-dialog",
			needsInput: null,
			completion: null,
			completionUnread: false,
			queuedCount: 0,
			backgroundWork: false,
		},
	});
	expect(useAppStore.getState().extUiOrphans).toEqual([]);
	store.openChatSession("ws1", request.sessionId, null, "medium");
	expect(rt(request.sessionId).pendingExtUi).toBeNull();
});

test("a frame for a chat closed to history still applies, and orphans stay bounded", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "closed", null, "medium");
	store.closeChatToHistory("closed", true, "ws1");

	store.applyExtUi({ id: "t1", sessionId: "closed", kind: "setTitle", title: "Renamed later" });
	const closed = useAppStore
		.getState()
		.closedChatsByWorkspace.ws1?.find((chat) => chat.sessionId === "closed");
	expect(closed?.title).toBe("Renamed later");
	expect(useAppStore.getState().extUiOrphans).toEqual([]);

	for (let i = 0; i < 70; i++) {
		store.applyExtUi({
			id: `f${i}`,
			sessionId: "never-opened",
			kind: "setStatus",
			key: "k",
			text: String(i),
		});
	}
	const orphans = useAppStore.getState().extUiOrphans;
	expect(orphans).toHaveLength(64);
	expect(orphans.at(-1)).toMatchObject({ id: "f69" });
});

test("a frame for a chat known only as a tab is buffered, never silently dropped", () => {
	const store = useAppStore.getState();
	useAppStore.setState({
		tabsByWorkspace: {
			ws1: [
				{
					kind: "chat",
					id: chatTabId("ws1", "tab-only"),
					workspaceId: "ws1",
					name: "Chat",
					sessionId: "tab-only",
				},
			],
		},
	});

	store.applyExtUi({
		id: "s1",
		sessionId: "tab-only",
		kind: "setStatus",
		key: "test",
		text: "Theme works",
	});

	expect(useAppStore.getState().sessions["tab-only"]).toBeUndefined();
	expect(useAppStore.getState().extUiOrphans).toMatchObject([{ id: "s1" }]);
});

test("a frame that beats a reopened chat's transcript is replayed by hydrateSession", () => {
	const store = useAppStore.getState();

	store.applyExtUi({
		id: "s1",
		sessionId: "reopened",
		kind: "setStatus",
		key: "test",
		text: "Theme works",
	});
	expect(useAppStore.getState().extUiOrphans).toMatchObject([{ id: "s1" }]);

	const summary: SessionSummary = {
		sessionId: "reopened",
		workspaceId: "ws1",
		title: "Chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 0,
		updatedAt: 0,
		live: true,
	};
	store.hydrateSession(summary, emptyHydration());

	expect(rt("reopened").extUiStatus).toEqual({ test: "Theme works" });
	expect(useAppStore.getState().extUiOrphans).toEqual([]);
});

test("setTitle refreshes shared chat metadata without requesting activation", () => {
	const store = useAppStore.getState();
	const cacheId = chatTabId("ws1", "a");
	const placementId = "legacy-chat-placement";
	store.openChatSession("ws1", "a", null, "medium");
	useAppStore.setState({
		layoutIntents: [],
		layoutDocumentsByWorkspace: {
			ws1: {
				version: 2,
				center: {
					kind: "group",
					id: "center",
					tabs: [{ kind: "chat", id: placementId, name: "Chat", sessionId: "a" }],
				},
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: emptyBottomRegion(),
				toolRestoreTargets: {},
			},
		},
	});

	store.applyExtUi({ id: "title-1", sessionId: "a", kind: "setTitle", title: "Migration plan" });
	const state = useAppStore.getState();
	expect(state.tabsByWorkspace.ws1?.find((tab) => tab.id === cacheId)?.name).toBe("Migration plan");
	expect(state.layoutIntents).toHaveLength(1);
	expect(state.layoutIntents[0]).toMatchObject({
		kind: "open",
		workspaceId: "ws1",
		intent: "keep",
		activate: false,
		tab: { id: placementId, name: "Migration plan", sessionId: "a" },
	});

	const staleDocument = state.layoutDocumentsByWorkspace.ws1;
	if (!staleDocument) throw new Error("missing title layout fixture");
	useAppStore.setState({
		layoutIntents: [],
		layoutDocumentsByWorkspace: {
			ws1: {
				...staleDocument,
				center: {
					kind: "group",
					id: "center",
					tabs: [{ kind: "chat", id: placementId, name: "Stale", sessionId: "a" }],
				},
			},
		},
	});
	store.applyExtUi({ id: "title-1b", sessionId: "a", kind: "setTitle", title: "Migration plan" });
	expect(useAppStore.getState().layoutIntents[0]).toMatchObject({
		kind: "open",
		tab: { id: placementId, name: "Migration plan", sessionId: "a" },
	});

	const cache = useAppStore.getState().tabsByWorkspace.ws1?.find((tab) => tab.id === cacheId);
	if (!cache) throw new Error("missing title cache fixture");
	useAppStore.setState({ layoutIntents: [] });
	store.openTab(cache, "keep", true, { activate: false });
	expect(useAppStore.getState().layoutIntents[0]).toMatchObject({ tab: { id: cacheId } });
	store.applyExtUi({ id: "title-1c", sessionId: "a", kind: "setTitle", title: "Migration plan" });
	expect(useAppStore.getState().layoutIntents[0]).toMatchObject({
		kind: "open",
		tab: { id: placementId, name: "Migration plan", sessionId: "a" },
	});
});

test("setTitle without a string title falls back to the untitled name", () => {
	const store = useAppStore.getState();
	const cacheId = chatTabId("ws1", "a");
	store.openChatSession("ws1", "a", null, "medium");

	for (const title of [undefined, null, 42]) {
		store.applyExtUi({
			id: `named-${title}`,
			sessionId: "a",
			kind: "setTitle",
			title: "Migration plan",
		});
		store.applyExtUi({ id: `title-${title}`, sessionId: "a", kind: "setTitle", title } as never);
		const tab = useAppStore.getState().tabsByWorkspace.ws1?.find((t) => t.id === cacheId);
		expect(tab?.name).toBe("");
		expect(() => selectUnnamedChatFirstPrompts(useAppStore.getState(), "ws1")).not.toThrow();
	}
});

test("setTitle cannot restore a cache whose structural close is already accepted", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	useAppStore.setState({
		layoutIntents: [],
		layoutDocumentsByWorkspace: {
			ws1: {
				version: 2,
				center: { kind: "group", id: "center", tabs: [] },
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: emptyBottomRegion(),
				toolRestoreTargets: {},
			},
		},
	});
	store.applyExtUi({ id: "title-2", sessionId: "a", kind: "setTitle", title: "Closed title" });
	expect(useAppStore.getState().layoutIntents).toEqual([]);
	expect(useAppStore.getState().tabsByWorkspace.ws1?.[0]?.name).toBe("Closed title");
});

test("setTitle repairs the title of a still-live chat in local history", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");
	store.closeChatToHistory("a", true, "ws1");
	store.applyExtUi({ id: "title-3", sessionId: "a", kind: "setTitle", title: "Finished title" });
	expect(useAppStore.getState().closedChatsByWorkspace.ws1?.[0]?.title).toBe("Finished title");
});

test("a second dialog for a busy session queues instead of orphaning the first", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "a", null, "medium");

	const mk = (id: string): ExtUiRequest => ({
		id,
		sessionId: "a",
		kind: "input",
		title: "name?",
	});
	store.applyExtUi(mk("d1"));
	store.applyExtUi(mk("d2"));
	expect(rt("a").pendingExtUi?.id).toBe("d1");
	expect(rt("a").extUiQueue.map((q) => q.id)).toEqual(["d2"]);

	store.clearPendingExtUi("a", "d1");
	expect(rt("a").pendingExtUi?.id).toBe("d2");
	expect(rt("a").extUiQueue).toHaveLength(0);
});

test("closing a chat moves it to history with its runtime kept; reopening restores full state", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "a", null, "medium");
	store.handlePiEvent(agentStart, "a");
	useAppStore.setState({
		chatLocationRequest: {
			workspaceId: "ws1",
			projectId: "p1",
			sessionId: "a",
			messageIndex: 0,
			anchorText: "target",
		},
		historyOpenRequest: { id: "history-a", sessionId: "a" },
	});

	store.closeChatToHistory("a");
	let st = useAppStore.getState();
	expect(st.tabsByWorkspace.ws1?.some((t) => t.kind === "chat" && t.sessionId === "a")).toBe(false);
	expect(st.closedChatsByWorkspace.ws1?.map((c) => c.sessionId)).toEqual(["a"]);
	expect(st.sessions.a).toBeDefined();
	expect(st.sessions.a?.isStreaming).toBe(true);
	expect(st.chatLocationRequest).toBeNull();
	expect(st.historyOpenRequest).toBeNull();

	const activeAfterClose = st.activeTabByWorkspace.ws1;
	const placedId = "legacy:chat:a";
	store.restorePlacedChatCache("ws1", placedId, "a", "Restored chat");
	st = useAppStore.getState();
	expect(st.tabsByWorkspace.ws1?.some((tab) => tab.id === placedId)).toBe(true);
	expect(st.closedChatsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(st.activeTabByWorkspace.ws1).toBe(activeAfterClose);
	store.restorePlacedChatCache("ws1", placedId, "a", "Peer-renamed chat");
	st = useAppStore.getState();
	expect(st.tabsByWorkspace.ws1?.find((tab) => tab.id === placedId)?.name).toBe(
		"Peer-renamed chat",
	);
	store.closeChatToHistory("a");
	expect(useAppStore.getState().closedChatsByWorkspace.ws1?.[0]?.title).toBe("Peer-renamed chat");

	store.reopenChat("ws1", "a");
	st = useAppStore.getState();
	expect(st.tabsByWorkspace.ws1?.some((t) => t.kind === "chat" && t.sessionId === "a")).toBe(true);
	expect(st.activeTabByWorkspace.ws1).toBe(chatTabId("ws1", "a"));
	expect(st.closedChatsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(st.sessions.a?.isStreaming).toBe(true);
});

test("reopening a chat targets its captured workspace after the user switches away", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "captured", null, "medium");
	store.closeChatToHistory("captured");
	useAppStore.setState({ activeWorkspaceId: "ws2" });
	store.reopenChat("ws1", "captured", { activate: false });
	const state = useAppStore.getState();
	expect(
		state.tabsByWorkspace.ws1?.some((tab) => tab.kind === "chat" && tab.sessionId === "captured"),
	).toBe(true);
	expect(state.tabsByWorkspace.ws2).toBeUndefined();
	expect(state.activeWorkspaceId).toBe("ws2");
});

test("deleteChat removes history/runtime state and falls back when deleting the active tab", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");

	store.closeChatToHistory("a");
	store.deleteChat("ws1", "a");
	let st = useAppStore.getState();
	expect(st.closedChatsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(st.sessions.a).toBeUndefined();
	expect(st.skillsSyncedTickBySession.a).toBeUndefined();
	expect(st.sessions.b).toBeDefined();

	store.openChatSession("ws1", "c", null, "medium");
	const beforeNav = useAppStore.getState().navTickByWorkspace.ws1 ?? 0;
	store.deleteChat("ws1", "c");
	st = useAppStore.getState();
	expect(st.tabsByWorkspace.ws1?.some((t) => t.kind === "chat" && t.sessionId === "c")).toBe(false);
	expect(st.activeTabByWorkspace.ws1).toBe(chatTabId("ws1", "b"));
	expect(st.navTickByWorkspace.ws1).toBe(beforeNav + 1);
	expect(st.sessions.c).toBeUndefined();
});

test("session-list reconciliation removes missed deletions without deleting a chat created mid-read", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "stale", null, "medium");
	const baseline = selectWorkspaceSessionIds(useAppStore.getState(), "ws1");

	store.openChatSession("ws1", "newcomer", null, "medium");
	store.reconcileWorkspaceSessions("ws1", baseline, []);

	const state = useAppStore.getState();
	expect(state.sessions.stale).toBeUndefined();
	expect(state.deletedSessionsByWorkspace.ws1?.stale).toBe(true);
	expect(
		state.tabsByWorkspace.ws1?.some((tab) => tab.kind === "chat" && tab.sessionId === "stale"),
	).toBe(false);
	expect(state.sessions.newcomer).toBeDefined();
	expect(state.activeTabByWorkspace.ws1).toBe(chatTabId("ws1", "newcomer"));
});

test("authoritative session reconciliation never impersonates user navigation", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "missing", null, "medium");
	const baseline = selectWorkspaceSessionIds(useAppStore.getState(), "ws1");
	const before = useAppStore.getState().navTickByWorkspace.ws1 ?? 0;
	store.reconcileWorkspaceSessions("ws1", baseline, []);
	const state = useAppStore.getState();
	expect(state.activeTabByWorkspace.ws1).toBeNull();
	expect(state.navTickByWorkspace.ws1 ?? 0).toBe(before);
});

test("session deletion drops queued chat and live-plan opens before pruning placement", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "queued", null, "medium");
	store.openDoc({
		kind: "plan",
		id: "queued-plan",
		workspaceId: "ws1",
		name: "Queued plan",
		sessionId: "queued",
	});
	store.deleteChat("ws1", "queued", false);
	const afterDeletion = useAppStore.getState();
	const intents = afterDeletion.layoutIntents;
	expect(afterDeletion.tabsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(
		intents.some(
			(intent) =>
				intent.kind === "open" &&
				(intent.tab.kind === "chat" || intent.tab.kind === "plan") &&
				intent.tab.sessionId === "queued",
		),
	).toBe(false);
	expect(intents.at(-1)).toMatchObject({
		kind: "remove-session",
		workspaceId: "ws1",
		sessionId: "queued",
	});
});

test("a deletion that beats session.create prevents its late response from restoring the chat", () => {
	const store = useAppStore.getState();

	store.deleteChat("ws1", "late");
	store.openChatSession("ws1", "late", null, "medium");
	store.openTab(
		{
			kind: "chat",
			id: "late-cache",
			workspaceId: "ws1",
			name: "Late cache",
			sessionId: "late",
		},
		"keep",
		false,
	);
	store.openDoc({
		kind: "doc",
		id: "late-todo",
		workspaceId: "ws1",
		name: "Late TODO",
		content: "# Late",
		docPath: "TODO.md",
		sourceId: "late",
	});
	store.requestChatLocation({
		workspaceId: "ws1",
		projectId: "p1",
		sessionId: "late",
		messageIndex: 0,
		anchorText: "late",
	});
	store.requestHistoryOpen({ workspaceId: "ws1", sessionId: "late", tabId: "late" });

	const state = useAppStore.getState();
	expect(state.sessions.late).toBeUndefined();
	expect(state.tabsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(
		state.layoutIntents.some((intent) => intent.kind === "open" && intent.workspaceId === "ws1"),
	).toBe(false);
	expect(state.chatLocationRequest).toBeNull();
	expect(state.historyOpenRequest).toBeNull();
});

test("a deletion that beats getMessages prevents its late hydrate from restoring the chat", () => {
	const store = useAppStore.getState();
	const summary: SessionSummary = {
		sessionId: "late",
		workspaceId: "ws1",
		title: "Deleted chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 1,
		updatedAt: 1,
		live: true,
	};

	store.deleteChat("ws1", "late");
	store.hydrateSession(summary, {
		turns: [],
		toolResults: {},
		toolResponses: {},
		turnIdByMessageIndex: [],
	});

	const state = useAppStore.getState();
	expect(state.sessions.late).toBeUndefined();
	expect(state.tabsByWorkspace.ws1 ?? []).toHaveLength(0);
});

test("a page-lifetime deletion tombstone survives workspace cleanup until late hydration settles", () => {
	const store = useAppStore.getState();
	const summary: SessionSummary = {
		sessionId: "late",
		workspaceId: "ws1",
		title: "Deleted chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 1,
		updatedAt: 1,
		live: true,
	};

	store.deleteChat("ws1", "late");
	store.clearWorkspaceTabs("ws1");
	store.hydrateSession(summary, emptyHydration());

	expect(useAppStore.getState().sessions.late).toBeUndefined();
});

test("a deletion that beats session.list prevents its late history row from returning", () => {
	const store = useAppStore.getState();

	store.deleteChat("ws1", "late");
	store.noteClosedChats("ws1", [{ sessionId: "late", title: "Deleted chat", closedAt: 1 }]);

	expect(useAppStore.getState().closedChatsByWorkspace.ws1 ?? []).toHaveLength(0);
});

test("hydrateSession rebuilds a runtime + tab on connect, and never clobbers a live one", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const summary: SessionSummary = {
		sessionId: "h1",
		workspaceId: "ws1",
		title: "Chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 1,
		updatedAt: 0,
		live: true,
	};
	store.hydrateSession(summary, {
		turns: [{ kind: "user", id: "u1", message: { role: "user", content: "hi", timestamp: 0 } }],
		toolResults: {},
		toolResponses: {},
		turnIdByMessageIndex: ["u1"],
	});
	const st = useAppStore.getState();
	expect(st.sessions.h1?.turns).toHaveLength(1);
	expect(st.sessions.h1?.turnIdByMessageIndex).toEqual(["u1"]);
	expect(st.tabsByWorkspace.ws1?.some((t) => t.kind === "chat" && t.sessionId === "h1")).toBe(true);

	store.hydrateSession({ ...summary, messageCount: 99 }, emptyHydration());
	expect(useAppStore.getState().sessions.h1?.turns).toHaveLength(1);
});

test("reconcileSession replaces stale host state while preserving browser-local state", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "sync", null, "medium");
	store.setChatDraft("sync", "keep my draft");
	store.updateChatPromptImages("sync", (current) => ({ ...current, pending: 1 }));
	store.setChatReadingAnchor("sync", { rowId: "row-1", offset: -24 });
	store.appendUserMessage("sync", "old summarized prompt");
	store.handlePiEvent(agentStart, "sync");
	store.handlePiEvent({ type: "compaction_start", reason: "overflow" }, "sync");
	store.handlePiEvent(
		{
			type: "compaction_end",
			reason: "overflow",
			result: { tokensBefore: 268_000, estimatedTokensAfter: 24_000 },
			aborted: false,
			willRetry: true,
		},
		"sync",
	);

	const before = rt("sync");
	const liveCompaction = before.turns.findLast((turn) => turn.kind === "compaction");
	if (liveCompaction?.kind !== "compaction") throw new Error("live compaction missing");
	const summary: SessionSummary = {
		sessionId: "sync",
		workspaceId: "ws1",
		title: "Chat",
		model: null,
		thinkingLevel: "high",
		isStreaming: true,
		messageCount: 2,
		updatedAt: 2,
		live: true,
		queue: { steering: [], followUp: ["continue afterward"] },
	};
	const applied = store.reconcileSession(
		summary,
		{
			turns: [
				{
					kind: "compaction",
					id: "persisted-compaction",
					status: "done",
					summary: "## Earlier work\nFinished the investigation.",
					tokensBefore: 268_000,
				},
			],
			toolResults: {},
			toolResponses: {},
			turnIdByMessageIndex: [null],
		},
		before.eventRevision,
		7,
	);

	expect(applied).toBe(true);
	const after = rt("sync");
	expect(after.turns).toHaveLength(1);
	expect(after.turns[0]).toEqual({
		kind: "compaction",
		id: liveCompaction.id,
		status: "done",
		summary: "## Earlier work\nFinished the investigation.",
		tokensBefore: 268_000,
		tokensAfter: 24_000,
		resuming: true,
	});
	expect(after.draft).toBe("keep my draft");
	expect(after.promptImages).toBe(before.promptImages);
	expect(after.readingAnchor).toEqual({ rowId: "row-1", offset: -24 });
	expect(after.queue).toEqual({ steering: [], followUp: ["continue afterward"] });
	expect(after.thinkingLevel).toBe("high");
	expect(after.runningSnapshotGeneration).toBe(7);
	expect(after.syncedConnectionGeneration).toBe(before.syncedConnectionGeneration);
	expect(after.eventRevision).toBe(before.eventRevision + 1);
	expect(after.statsRefreshTick).toBe(before.statsRefreshTick);
});

const runningSummary: SessionSummary = {
	sessionId: "away",
	workspaceId: "ws1",
	title: "Chat",
	model: null,
	thinkingLevel: "medium",
	isStreaming: true,
	messageCount: 1,
	updatedAt: 2,
	live: true,
};
const replyAt = (timestamp: number, text: string) =>
	({ role: "assistant", content: [{ type: "text", text }], timestamp }) as unknown as Extract<
		ChatTurn,
		{ kind: "assistant" }
	>["message"];
const replyStart = (timestamp: number) =>
	({ type: "message_start", message: replyAt(timestamp, "") }) as unknown as PiEvent;
const replyUpdate = (timestamp: number, text: string) =>
	({
		type: "message_update",
		assistantMessageEvent: { type: "text_delta", partial: replyAt(timestamp, text) },
	}) as unknown as PiEvent;
const replyEnd = (timestamp: number, text: string) =>
	({ type: "message_end", message: replyAt(timestamp, text) }) as unknown as PiEvent;
const snapshotOf = (...replies: [number, string][]): HydratedRuntime => ({
	...emptyHydration(),
	turns: replies.map(([timestamp, text]) => ({
		kind: "assistant",
		id: `snapshot-${timestamp}`,
		message: replyAt(timestamp, text),
		streaming: false,
	})),
});
const replyTexts = (sessionId: string) =>
	rt(sessionId).turns.flatMap((turn) =>
		turn.kind === "assistant"
			? turn.message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))
			: [],
	);

test("a running snapshot keeps the reply still streaming, which its later deltas continue", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	store.handlePiEvents(
		[agentStart, replyStart(20), replyUpdate(20, "second ha"), toolUpdate("t1", "half")].map(
			(event) => ({ sessionId: "away", event }),
		),
	);
	const streamingId = rt("away").currentAssistantId;

	expect(store.reconcileSession(runningSummary, snapshotOf([10, "first"]), 0, 3)).toBe(true);
	expect(replyTexts("away")).toEqual(["first", "second ha"]);
	expect(rt("away").currentAssistantId).toBe(streamingId);
	expect(rt("away").toolResults.t1).toEqual({ status: "running", raw: "half" });

	store.handlePiEvent(replyUpdate(20, "second half"), "away");
	store.handlePiEvent(replyEnd(20, "second half"), "away");
	expect(replyTexts("away")).toEqual(["first", "second half"]);
});

test("a running snapshot replaces a partial reply that finished while its events were not heard", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	store.handlePiEvent(agentStart, "away");
	store.handlePiEvent(replyStart(10), "away");
	store.handlePiEvent(replyUpdate(10, "fir"), "away");

	store.reconcileSession(runningSummary, snapshotOf([10, "first"]), rt("away").eventRevision, 3);
	expect(replyTexts("away")).toEqual(["first"]);

	store.handlePiEvent(replyEnd(10, "first"), "away");
	store.handlePiEvent(replyEnd(20, "started while away"), "away");
	expect(replyTexts("away")).toEqual(["first", "started while away"]);
});

test("a running snapshot never revives a run that settled before it arrived", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	store.handlePiEvent(agentStart, "away");
	const expectedRevision = rt("away").eventRevision;
	store.handlePiEvent(agentSettled(), "away");

	expect(store.reconcileSession(runningSummary, snapshotOf(), expectedRevision, 3)).toBe(false);
	expect(rt("away").isStreaming).toBe(false);
});

test("a running snapshot installs over crossed events in a chat this client thought idle", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	const expectedRevision = rt("away").eventRevision;
	store.handlePiEvent(replyUpdate(20, "live"), "away");

	expect(
		store.reconcileSession(runningSummary, snapshotOf([10, "first"]), expectedRevision, 3),
	).toBe(true);
	expect(replyTexts("away")).toEqual(["first", "live"]);
	expect(rt("away").isStreaming).toBe(true);
});

test("a read sent before the client stopped hearing a chat no longer installs", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	store.handlePiEvent(agentStart, "away");
	const expectedRevision = rt("away").eventRevision;
	store.markTranscriptsStale(["away"]);

	for (const isStreaming of [true, false]) {
		const summary = { ...runningSummary, isStreaming };
		expect(store.reconcileSession(summary, snapshotOf([10, "old"]), expectedRevision, 3)).toBe(
			false,
		);
	}
	expect(rt("away").runningSnapshotGeneration).toBe(0);
	expect(rt("away").syncedConnectionGeneration).toBe(0);
});

test("markTranscriptsStale asks again for a chat read while it ran", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "away", null, "medium");
	store.reconcileSession(runningSummary, snapshotOf(), rt("away").eventRevision, 3);
	expect(rt("away").runningSnapshotGeneration).toBe(3);

	store.markTranscriptsStale(["away"]);
	expect(rt("away").runningSnapshotGeneration).toBe(0);
	expect(rt("away").syncedConnectionGeneration).toBe(0);
});

test("setChatReadingAnchor stores a detached reading position and skips an identical write", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "reading", null, "medium");
	expect(rt("reading").readingAnchor).toBeNull();

	store.setChatReadingAnchor("reading", { rowId: "row-3", offset: -40 });
	const saved = rt("reading");
	expect(saved.readingAnchor).toEqual({ rowId: "row-3", offset: -40 });
	store.setChatReadingAnchor("reading", { rowId: "row-3", offset: -40 });
	expect(rt("reading")).toBe(saved);

	store.setChatReadingAnchor("reading", null);
	expect(rt("reading").readingAnchor).toBeNull();
});

test("reconcileSession rejects a transcript read crossed by even a UI-ignored Pi event", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "sync-race", null, "medium");
	store.appendUserMessage("sync-race", "keep this turn");
	const expectedRevision = rt("sync-race").eventRevision;

	store.handlePiEvent({ type: "turn_start" } as PiEvent, "sync-race");
	const crossed = rt("sync-race");
	expect(crossed.eventRevision).toBe(expectedRevision + 1);

	const applied = store.reconcileSession(
		{
			sessionId: "sync-race",
			workspaceId: "ws1",
			title: "Chat",
			model: null,
			thinkingLevel: "medium",
			isStreaming: false,
			messageCount: 0,
			updatedAt: 2,
			live: true,
		},
		emptyHydration(),
		expectedRevision,
		3,
	);

	expect(applied).toBe(false);
	expect(rt("sync-race").turns).toHaveLength(1);
	expect(rt("sync-race").syncedConnectionGeneration).not.toBe(3);
});

test("noteClosedChats surfaces disk-only sessions in history, skipping live/open/known ones", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "live1", null, "medium");

	store.noteClosedChats("ws1", [
		{ sessionId: "disk1", title: "Old chat", closedAt: 200 },
		{ sessionId: "disk2", title: "Older chat", closedAt: 100 },
		{ sessionId: "live1", title: "dup of open tab", closedAt: 300 },
	]);
	let history = useAppStore.getState().closedChatsByWorkspace.ws1 ?? [];
	expect(history.map((c) => c.sessionId)).toEqual(["disk1", "disk2"]);

	store.noteClosedChats("ws1", [{ sessionId: "disk1", title: "Old chat", closedAt: 200 }]);
	history = useAppStore.getState().closedChatsByWorkspace.ws1 ?? [];
	expect(history).toHaveLength(2);
	store.noteClosedChats("ws1", [{ sessionId: "disk1", title: "Renamed chat", closedAt: 400 }]);
	history = useAppStore.getState().closedChatsByWorkspace.ws1 ?? [];
	expect(history.find((chat) => chat.sessionId === "disk1")).toEqual({
		sessionId: "disk1",
		title: "Renamed chat",
		closedAt: 200,
	});
	store.noteClosedChats("ws1", [
		{ sessionId: "disk2", title: "", firstPrompt: "the older prompt", closedAt: 100 },
	]);
	history = useAppStore.getState().closedChatsByWorkspace.ws1 ?? [];
	expect(history.find((chat) => chat.sessionId === "disk2")).toEqual({
		sessionId: "disk2",
		title: "",
		firstPrompt: "the older prompt",
		closedAt: 100,
	});
	store.noteClosedChats("ws1", [{ sessionId: "disk2", title: "", closedAt: 100 }]);
	expect(
		useAppStore.getState().closedChatsByWorkspace.ws1?.find((chat) => chat.sessionId === "disk2")
			?.firstPrompt,
	).toBe("the older prompt");

	store.openChatSession("ws1", "disk1", null, "medium");
	history = useAppStore.getState().closedChatsByWorkspace.ws1 ?? [];
	expect(history.map((chat) => chat.sessionId)).toEqual(["disk2"]);
});

test("opening a chat never steals another resource's canonical cache id", () => {
	const collidingId = chatTabId("ws1", "collision-session");
	const file: FileTab = {
		kind: "file",
		id: collidingId,
		workspaceId: "ws1",
		name: "collision.ts",
		path: "collision.ts",
		content: "kept",
	};
	useAppStore.setState({ tabsByWorkspace: { ws1: [file] }, layoutIntents: [] });
	useAppStore.getState().openChatSession("ws1", "collision-session", null, "medium");
	const tabs = useAppStore.getState().tabsByWorkspace.ws1 ?? [];
	const openedChat = tabs.find((tab) => tab.kind === "chat");

	expect(tabs.find((tab) => tab.kind === "file")).toEqual(file);
	expect(openedChat?.sessionId).toBe("collision-session");
	expect(openedChat?.id).not.toBe(file.id);
	expect(useAppStore.getState().layoutIntents.at(-1)).toMatchObject({
		kind: "open",
		tab: { id: openedChat?.id, sessionId: "collision-session" },
	});
});

test("restoring a stable chat placement never steals another resource's cache id", () => {
	const file = fileTab("ws1", "stable-placement-id");
	useAppStore.setState({ tabsByWorkspace: { ws1: [file] } });
	useAppStore.getState().restorePlacedChatCache("ws1", file.id, "collision-session", "Chat");
	const tabs = useAppStore.getState().tabsByWorkspace.ws1 ?? [];
	const restoredFile = tabs.find((tab) => tab.kind === "file");
	const restoredChat = tabs.find((tab) => tab.kind === "chat");

	expect(restoredFile).toEqual(file);
	expect(restoredChat?.sessionId).toBe("collision-session");
	expect(restoredChat?.id).not.toBe(file.id);
});

test("hydrateSession preserves the stable id of an already-restored shared placement", () => {
	const store = useAppStore.getState();
	const summary: SessionSummary = {
		sessionId: "legacy-session",
		workspaceId: "ws1",
		title: "Restored",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 0,
		updatedAt: 1,
		live: true,
	};
	store.restorePlacedChatCache("ws1", "legacy-placement-id", summary.sessionId, summary.title);
	store.hydrateSession(summary, emptyHydration(), false);
	const chats = useAppStore.getState().tabsByWorkspace.ws1?.filter((tab) => tab.kind === "chat");
	expect(chats).toHaveLength(1);
	expect(chats?.[0]?.id).toBe("legacy-placement-id");
});

test("hydrateSession(activate) reopens a disk-only chat: builds it, focuses it, and drops it from history", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "other", null, "medium");
	store.noteClosedChats("ws1", [{ sessionId: "disk1", title: "Old", closedAt: 1 }]);

	const summary: SessionSummary = {
		sessionId: "disk1",
		workspaceId: "ws1",
		title: "Old",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 2,
		updatedAt: 1,
		live: true,
	};
	store.hydrateSession(summary, emptyHydration(), true);

	const st = useAppStore.getState();
	expect(st.sessions.disk1).toBeDefined();
	expect(st.closedChatsByWorkspace.ws1 ?? []).toHaveLength(0);
	expect(st.activeTabByWorkspace.ws1).toBe(chatTabId("ws1", "disk1"));
});

test("clearWorkspaceTabs drops both open and closed chat runtimes + clears history", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	store.openChatSession("ws1", "a", null, "medium");
	store.openChatSession("ws1", "b", null, "medium");
	store.closeChatToHistory("a");
	for (const id of ["a", "b", "elsewhere"]) store.updatePlanDraft(id, () => "typed");

	store.clearWorkspaceTabs("ws1");
	const st = useAppStore.getState();
	expect(st.planDrafts).toEqual({ elsewhere: "typed" });
	expect(st.sessions.a).toBeUndefined();
	expect(st.sessions.b).toBeUndefined();
	expect(st.closedChatsByWorkspace.ws1).toBeUndefined();
	expect(st.tabsByWorkspace.ws1).toBeUndefined();
});

test("requestChatLocation sets the jump deep link AND switches project+workspace atomically; clearChatLocation drops it", () => {
	const store = useAppStore.getState();
	useAppStore.setState({ selectedProjectId: "p1", activeWorkspaceId: "ws1" });

	store.requestChatLocation({
		workspaceId: "ws2",
		projectId: "p2",
		sessionId: "s1",
		messageIndex: 3,
		anchorText: "deploy the docs",
	});
	let st = useAppStore.getState();
	expect(st.chatLocationRequest).toEqual({
		workspaceId: "ws2",
		projectId: "p2",
		sessionId: "s1",
		messageIndex: 3,
		anchorText: "deploy the docs",
	});
	expect(st.activeWorkspaceId).toBe("ws2");
	expect(st.selectedProjectId).toBe("p2");

	store.clearChatLocation();
	st = useAppStore.getState();
	expect(st.chatLocationRequest).toBeNull();
	expect(st.activeWorkspaceId).toBe("ws2");
	expect(st.selectedProjectId).toBe("p2");
});

test("requestChatLocation captures an already-hydrated destination before switching workspaces", () => {
	useAppStore.setState({
		activeWorkspaceId: "ws1",
		layoutAttentionByWorkspace: {
			ws2: {
				selectedByGroup: { destination: "chat" },
				lastFocusedCenterGroupId: "destination",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { destination: 4 },
			},
		},
	});
	useAppStore.getState().requestChatLocation({
		workspaceId: "ws2",
		projectId: "p2",
		sessionId: "session",
		messageIndex: 1,
		anchorText: "target",
	});
	expect(useAppStore.getState().chatLocationRequest?.navigation).toEqual({
		groupId: "destination",
		clock: 5,
	});
	expect(
		useAppStore.getState().layoutAttentionByWorkspace.ws2?.navigationClockByGroup.destination,
	).toBe(5);
});

function project(over: Partial<Project> = {}): Project {
	return {
		id: "p1",
		name: "Project one",
		path: "/projects/one",
		slug: "project-one",
		lastOpened: 100,
		...over,
	};
}

test("installProjectSnapshot sorts both projections and repairs navigation after an off-screen close", () => {
	const p1 = project();
	const p2 = project({
		id: "p2",
		name: "Project two",
		path: "/projects/two",
		slug: "project-two",
		lastOpened: 200,
		closed: true,
	});
	const workspace = pushedWorkspace({ id: "w2", projectId: "p2" });
	const tabs = {
		w2: [{ kind: "file", id: "w2:a", workspaceId: "w2", name: "a", path: "a", content: "" }],
	} satisfies Record<string, FileTab[]>;
	useAppStore.setState({
		projects: [p2],
		recentProjects: [p2],
		workspaces: { p2: [workspace] },
		selectedProjectId: "p2",
		activeWorkspaceId: "w2",
		tabsByWorkspace: tabs,
	});

	useAppStore.getState().installProjectSnapshot([p1], [p1, p2]);

	const state = useAppStore.getState();
	expect(state.projects.map((candidate) => candidate.id)).toEqual(["p1"]);
	expect(state.recentProjects.map((candidate) => candidate.id)).toEqual(["p2", "p1"]);
	expect(state.selectedProjectId).toBe("p1");
	expect(state.activeWorkspaceId).toBeNull();
	expect(state.workspaces.p2).toEqual([workspace]);
	expect(state.tabsByWorkspace).toBe(tabs);
});

test("projects-rail expansion: gestures reveal, restore stays neutral, the chevron toggles", () => {
	const p1 = project();
	const p2 = project({ id: "p2", name: "Project two", path: "/projects/two", slug: "project-two" });
	useAppStore.setState({ projects: [p1, p2], recentProjects: [p1, p2] });
	const store = useAppStore.getState();

	store.selectProject("p1");
	expect(useAppStore.getState().expandedProjectIds).toEqual({});
	store.selectProject("p1", { reveal: true });
	expect(useAppStore.getState().expandedProjectIds).toEqual({ p1: true });
	const before = useAppStore.getState().expandedProjectIds;
	store.expandProject("p1");
	expect(useAppStore.getState().expandedProjectIds).toBe(before);
	store.toggleProjectExpanded("p1");
	expect(useAppStore.getState().expandedProjectIds).toEqual({});
	store.toggleProjectExpanded("p2");
	expect(useAppStore.getState().expandedProjectIds).toEqual({ p2: true });
	useAppStore.getState().applyProjectUpdated({ ...p2, closed: true });
	expect(useAppStore.getState().expandedProjectIds).toEqual({});
});

test("panel-section collapse: the header toggles, reveal is idempotent, hydration seeds the mirror", () => {
	const store = useAppStore.getState();

	store.togglePanelSection("chats");
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true });
	store.togglePanelSection("projects");
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true, projects: true });
	store.togglePanelSection("chats");
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ projects: true });

	const before = useAppStore.getState().collapsedPanelSections;
	store.expandPanelSection("chats");
	expect(useAppStore.getState().collapsedPanelSections).toBe(before);
	store.expandPanelSection("projects");
	expect(useAppStore.getState().collapsedPanelSections).toEqual({});

	store.hydrateCollapsedPanelSections(["chats"]);
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true });

	store.togglePanelSection("projects");
	store.selectProject("p1");
	expect(useAppStore.getState().collapsedPanelSections.projects).toBe(true);
	store.selectProject("p1", { reveal: true });
	expect(useAppStore.getState().collapsedPanelSections).toEqual({ chats: true });
});

test("hydrateExpandedProjects seeds the persisted mirror; the welcome snapshot prunes to the open rail", () => {
	const p1 = project();
	useAppStore.getState().hydrateExpandedProjects(["p1", "stale-closed-project"]);
	expect(useAppStore.getState().expandedProjectIds).toEqual({
		p1: true,
		"stale-closed-project": true,
	});
	useAppStore.getState().installWelcomeSnapshot(1, [p1], [p1]);
	expect(useAppStore.getState().expandedProjectIds).toEqual({ p1: true });
});

test("applyProjectUpdated closes a background project without moving the current workspace", () => {
	const p1 = project();
	const p2 = project({
		id: "p2",
		name: "Project two",
		path: "/projects/two",
		slug: "project-two",
		lastOpened: 50,
	});
	useAppStore.setState({
		projects: [p1, p2],
		recentProjects: [p1, p2],
		workspaces: { p1: [pushedWorkspace()] },
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
	});

	useAppStore.getState().applyProjectUpdated({ ...p2, closed: true });

	const state = useAppStore.getState();
	expect(state.projects.map((candidate) => candidate.id)).toEqual(["p1"]);
	expect(state.recentProjects.find((candidate) => candidate.id === "p2")?.closed).toBe(true);
	expect(state.selectedProjectId).toBe("p1");
	expect(state.activeWorkspaceId).toBe("w1");
});

test("applyProjectUpdated closes the current project to the next Home and preserves its view maps", () => {
	const p1 = project();
	const p2 = project({
		id: "p2",
		name: "Project two",
		path: "/projects/two",
		slug: "project-two",
		lastOpened: 50,
	});
	const workspace = pushedWorkspace();
	const tabs = {
		w1: [{ kind: "file", id: "w1:a", workspaceId: "w1", name: "a", path: "a", content: "" }],
	} satisfies Record<string, FileTab[]>;
	useAppStore.setState({
		projects: [p1, p2],
		recentProjects: [p1, p2],
		workspaces: { p1: [workspace] },
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		tabsByWorkspace: tabs,
	});

	useAppStore.getState().applyProjectUpdated({ ...p1, closed: true });

	const state = useAppStore.getState();
	expect(state.projects.map((candidate) => candidate.id)).toEqual(["p2"]);
	expect(state.selectedProjectId).toBe("p2");
	expect(state.activeWorkspaceId).toBeNull();
	expect(state.workspaces.p1).toEqual([workspace]);
	expect(state.tabsByWorkspace).toBe(tabs);
});

test("applyProjectUpdated reopens and reorders the same project without duplicating it", () => {
	const p1 = project();
	const closed = project({
		id: "p2",
		name: "Project two",
		path: "/projects/two",
		slug: "project-two",
		lastOpened: 50,
		closed: true,
	});
	useAppStore.setState({ projects: [p1], recentProjects: [p1, closed] });
	const { closed: _closed, ...reopened } = closed;

	useAppStore.getState().applyProjectUpdated({ ...reopened, lastOpened: 200 });

	const state = useAppStore.getState();
	expect(state.projects.map((candidate) => candidate.id)).toEqual(["p2", "p1"]);
	expect(state.recentProjects.map((candidate) => candidate.id)).toEqual(["p2", "p1"]);
	expect(state.projects.filter((candidate) => candidate.id === "p2")).toHaveLength(1);
	expect(state.recentProjects[0]?.closed).toBeUndefined();
});

test("open projects follow the host's rank while Recents stay newest opened first", () => {
	const p1 = project();
	const p2 = project({ id: "p2", path: "/projects/two", slug: "project-two", lastOpened: 200 });
	useAppStore.getState().installProjectSnapshot([p1, p2], [p1, p2]);
	expect(useAppStore.getState().projects.map((candidate) => candidate.id)).toEqual(["p2", "p1"]);

	useAppStore.getState().applyProjectUpdated({ ...p1, rank: 201 });

	const state = useAppStore.getState();
	expect(state.projects.map((candidate) => candidate.id)).toEqual(["p1", "p2"]);
	expect(state.recentProjects.map((candidate) => candidate.id)).toEqual(["p2", "p1"]);
});

test("applyProjectUpdated closes the last project to the no-project state", () => {
	const p1 = project();
	useAppStore.setState({
		projects: [p1],
		recentProjects: [p1],
		selectedProjectId: "p1",
		activeWorkspaceId: null,
	});

	useAppStore.getState().applyProjectUpdated({ ...p1, closed: true });

	const state = useAppStore.getState();
	expect(state.projects).toEqual([]);
	expect(state.selectedProjectId).toBeNull();
	expect(state.activeWorkspaceId).toBeNull();
});

function pushedWorkspace(over: Partial<Workspace> = {}): Workspace {
	return {
		id: "w1",
		projectId: "p1",
		name: "add-login-flow",
		branch: "add-login-flow",
		worktreePath: "/tmp/worktrees/p/workspace-1",
		baseBranch: "main",
		renamed: true,
		...over,
	};
}

function selectedChatLayout(sessionId: string): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: {
			kind: "group",
			id: "center",
			tabs: [{ kind: "chat", id: `chat:${sessionId}`, name: "Chat", sessionId }],
		},
		left: { visible: false, width: 0.2, groups: [] },
		right: { visible: false, width: 0.2, groups: [] },
		bottom: emptyBottomRegion(),
		toolRestoreTargets: {},
	};
}

test("project and workspace navigation update both scope ids atomically", () => {
	useAppStore.setState({ selectedProjectId: "p1", activeWorkspaceId: "w1" });
	const transitions: [string | null, string | null][] = [];
	const unsubscribe = useAppStore.subscribe((state) => {
		transitions.push([state.selectedProjectId, state.activeWorkspaceId]);
	});

	useAppStore.getState().selectProject("p2");
	expect(transitions).toEqual([["p2", null]]);

	transitions.length = 0;
	useAppStore.getState().activateWorkspace(pushedWorkspace({ id: "w3", projectId: "p3" }));
	expect(transitions).toEqual([["p3", "w3"]]);
	unsubscribe();
});

test("the selected chat of an entered workspace is attended once layout attention converges", () => {
	const workspace = pushedWorkspace();
	const sessionId = "workspace-entry-chat";
	useAppStore.setState({
		layoutDocumentsByWorkspace: { [workspace.id]: selectedChatLayout(sessionId) },
	});
	const attended = () => selectChatAttended(useAppStore.getState(), workspace.id, sessionId);

	const store = useAppStore.getState();
	store.activateWorkspace(workspace);
	expect(attended()).toBe(false);
	store.setLayoutAttention(workspace.id, {
		selectedByGroup: { center: `chat:${sessionId}` },
		lastFocusedCenterGroupId: "center",
		lastFocusedSideGroupId: {},
		navigationClockByGroup: { center: 0 },
	});
	expect(attended()).toBe(true);
	store.setChatObscured(sessionId, true);
	expect(attended()).toBe(false);
	store.setChatObscured(sessionId, false);
	store.selectMain();
	expect(attended()).toBe(false);
});

test("a result marked unread in the attended chat stays held until the chat is left", () => {
	const workspace = pushedWorkspace();
	const sessionId = "marked-unread-chat";
	const completionId = "completion:marked";
	useAppStore.setState({
		layoutDocumentsByWorkspace: { [workspace.id]: selectedChatLayout(sessionId) },
	});
	const store = useAppStore.getState();
	store.setStatus("connected");
	store.activateWorkspace(workspace);
	store.setLayoutAttention(workspace.id, {
		selectedByGroup: { center: `chat:${sessionId}` },
		lastFocusedCenterGroupId: "center",
		lastFocusedSideGroupId: {},
		navigationClockByGroup: { center: 0 },
	});
	store.openChatSession(workspace.id, sessionId, null, "medium");
	const record = (completionUnread: boolean): SessionStateRecord => ({
		sessionId,
		workspaceId: workspace.id,
		projectId: workspace.projectId,
		state: {
			execution: "idle",
			runId: "run",
			needsInput: null,
			completion: { completionId, outcome: "succeeded" },
			completionUnread,
			queuedCount: 0,
			backgroundWork: false,
		},
	});
	store.installSessionStateSnapshot([record(false)]);
	store.noteRenderedCompletion(sessionId, completionId);
	const ready = () => selectReadyCompletionAck(useAppStore.getState(), workspace.id, sessionId);

	expect(store.beginMarkWorkspaceUnread(workspace.id)).toBe(true);
	expect(store.beginMarkWorkspaceUnread(workspace.id)).toBe(false);
	store.applySessionState(record(true));
	expect(ready()).toBeNull();
	store.finishMarkWorkspaceUnread(workspace.id, record(true));
	expect(useAppStore.getState().markingUnreadWorkspaces).toEqual({});
	expect(useAppStore.getState().markedUnreadBySession[sessionId]).toMatchObject({ held: true });
	expect(ready()).toBeNull();

	store.setChatObscured(sessionId, true);
	expect(useAppStore.getState().markedUnreadBySession[sessionId]).toMatchObject({ held: false });
	store.setChatObscured(sessionId, false);
	expect(ready()).toBe(completionId);

	store.applySessionState(record(false));
	store.beginMarkWorkspaceUnread(workspace.id);
	expect(useAppStore.getState().markingUnreadWorkspaces[workspace.id]).toEqual({
		candidates: { [sessionId]: completionId },
		attendedSessionId: sessionId,
	});
	store.applySessionState(record(true));
	store.setChatObscured(sessionId, true);
	store.setChatObscured(sessionId, false);
	expect(
		useAppStore.getState().markingUnreadWorkspaces[workspace.id]?.attendedSessionId,
	).toBeNull();
	expect(ready()).toBeNull();
	store.finishMarkWorkspaceUnread(workspace.id, record(true));
	expect(useAppStore.getState().markedUnreadBySession[sessionId]).toMatchObject({ held: false });
	expect(ready()).toBe(completionId);
});

test("a mark started away from a chat never holds it, even if the chat is entered mid-request", () => {
	const workspace = pushedWorkspace();
	const sessionId = "entered-mid-mark";
	const completionId = "completion:entered";
	useAppStore.setState({
		layoutDocumentsByWorkspace: { [workspace.id]: selectedChatLayout(sessionId) },
	});
	const store = useAppStore.getState();
	store.setStatus("connected");
	store.activateWorkspace(workspace);
	store.setLayoutAttention(workspace.id, {
		selectedByGroup: { center: `chat:${sessionId}` },
		lastFocusedCenterGroupId: "center",
		lastFocusedSideGroupId: {},
		navigationClockByGroup: { center: 0 },
	});
	const record: SessionStateRecord = {
		sessionId,
		workspaceId: workspace.id,
		projectId: workspace.projectId,
		state: {
			execution: "idle",
			runId: "run",
			needsInput: null,
			completion: { completionId, outcome: "succeeded" },
			completionUnread: false,
			queuedCount: 0,
			backgroundWork: false,
		},
	};
	store.installSessionStateSnapshot([record]);
	store.setChatObscured(sessionId, true);
	store.beginMarkWorkspaceUnread(workspace.id);
	expect(
		useAppStore.getState().markingUnreadWorkspaces[workspace.id]?.attendedSessionId,
	).toBeNull();
	store.setChatObscured(sessionId, false);
	store.finishMarkWorkspaceUnread(workspace.id, {
		...record,
		state: { ...record.state, completionUnread: true },
	});
	expect(useAppStore.getState().markedUnreadBySession[sessionId]).toMatchObject({ held: false });
});

test("workspace selection history tracks ordinary, route, and history-search activation", () => {
	const w1 = pushedWorkspace();
	const w2 = pushedWorkspace({ id: "w2", projectId: "p2" });
	useAppStore.setState({
		projects: [project(), project({ id: "p2" })],
		workspaces: { p1: [w1], p2: [w2] },
	});

	useAppStore.getState().activateWorkspace(w1);
	useAppStore.getState().activateWorkspace(w2);
	expect(useAppStore.getState().workspaceSelectionHistory).toEqual(["w2", "w1"]);

	useAppStore.getState().activateWorkspaceFromRoute(w1);
	expect(useAppStore.getState().workspaceSelectionHistory).toEqual(["w1", "w2"]);

	useAppStore.getState().requestChatLocation({
		workspaceId: "w2",
		projectId: "p2",
		sessionId: "session",
		messageIndex: 0,
		anchorText: "target",
	});
	expect(useAppStore.getState().workspaceSelectionHistory).toEqual(["w2", "w1"]);

	useAppStore.getState().selectProject("p1");
	expect(useAppStore.getState().workspaceSelectionHistory).toEqual(["w2", "w1"]);
});

test("installWelcomeSnapshot lands one complete snapshot and advances its own generation", () => {
	const p1 = project();
	const closed = project({
		id: "p2",
		path: "/projects/two",
		slug: "two",
		lastOpened: 50,
		closed: true,
	});
	let notifications = 0;
	const unsubscribe = useAppStore.subscribe((state) => {
		notifications += 1;
		expect(state).toMatchObject({
			protocolVersion: 44,
			theme: "test-theme",
			welcomeGeneration: 1,
		});
		expect(state.projects.map((candidate) => candidate.id)).toEqual(["p1"]);
		expect(state.recentProjects.map((candidate) => candidate.id)).toEqual(["p1", "p2"]);
	});

	useAppStore.getState().installWelcomeSnapshot(44, [p1, closed], [p1, closed], {
		...DEFAULT_CONFIG,
		theme: "test-theme",
		analyticsEnabled: false,
		terminalReplayKb: 256,
	});
	unsubscribe();
	expect(notifications).toBe(1);

	useAppStore.getState().installWelcomeSnapshot(44, [p1], [p1]);
	expect(useAppStore.getState().welcomeGeneration).toBe(2);
});

test("welcome replaces and clears the synchronized host update notice", () => {
	useAppStore.getState().installWelcomeSnapshot(62, [], [], undefined, undefined, hostNotice());
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice());

	useAppStore
		.getState()
		.installWelcomeSnapshot(62, [], [], undefined, undefined, hostNotice("0.3.0"));
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice("0.3.0"));

	useAppStore.getState().installWelcomeSnapshot(62, [], []);
	expect(useAppStore.getState().hostUpdate).toBeNull();
});

test("host update pushes replace the same slot with each optional lifecycle snapshot", () => {
	useAppStore.getState().applyHostUpdate(hostNotice("0.2.0", "available"));
	useAppStore.getState().applyHostUpdate(hostNotice("0.2.0", "running"));
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice("0.2.0", "running"));

	useAppStore.getState().applyHostUpdate(hostNotice("0.2.0", "failed"));
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice("0.2.0", "failed"));

	useAppStore.getState().applyHostUpdate(hostNotice("0.3.0", "available"));
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice("0.3.0", "available"));

	useAppStore.getState().applyHostUpdate(hostNotice());
	expect(useAppStore.getState().hostUpdate).toEqual(hostNotice());
});

test("temporary connection changes retain the host update notice until the next welcome", () => {
	useAppStore.getState().installWelcomeSnapshot(62, [], [], undefined, undefined, hostNotice());
	for (const status of ["disconnected", "connecting", "connected"] as const) {
		useAppStore.getState().setStatus(status);
		expect(useAppStore.getState().hostUpdate).toEqual(hostNotice());
	}

	useAppStore.getState().installWelcomeSnapshot(62, [], []);
	expect(useAppStore.getState().hostUpdate).toBeNull();
});

test("installWelcomeSnapshot reconciles stale project navigation", () => {
	const p1 = project();
	useAppStore.setState({
		projects: [project({ id: "p2", path: "/projects/two", slug: "two" })],
		selectedProjectId: "p2",
		activeWorkspaceId: null,
	});

	useAppStore.getState().installWelcomeSnapshot(44, [p1], [p1]);
	expect(useAppStore.getState().selectedProjectId).toBe("p1");
});

test("no route enters a chat whose deletion did not finish, while the one already open stays open", () => {
	const repo = pushedWorkspace();
	const pending = pushedWorkspace({
		id: "c1",
		projectId: "chats",
		kind: "chat",
		deletionPending: true,
	});
	useAppStore.setState({
		projects: [
			{ id: "p1", name: "p1", path: "/p1", slug: "p1", lastOpened: 0 },
			{ id: "chats", name: "Chats", path: "/chats", slug: "chats", lastOpened: 0, kind: "chats" },
		],
		workspaces: { p1: [repo], chats: [pending] },
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		chatLocationRequest: null,
		historyOpenRequest: null,
	});
	const store = useAppStore.getState();
	store.activateWorkspace(pending);
	store.activateWorkspaceFromRoute(pending, "s1");
	store.requestChatLocation({
		workspaceId: "c1",
		projectId: "chats",
		sessionId: "s1",
		messageIndex: 0,
		anchorText: "keep this",
	});
	store.requestHistoryOpen({ workspaceId: "c1", sessionId: "s1", tabId: "s1" });
	expect(useAppStore.getState()).toMatchObject({
		activeWorkspaceId: "w1",
		routeChatTarget: null,
		chatLocationRequest: null,
		historyOpenRequest: null,
	});

	useAppStore.setState({ selectedProjectId: "chats", activeWorkspaceId: "c1" });
	useAppStore.getState().activateWorkspaceFromRoute(pending, "s1");
	expect(useAppStore.getState().routeChatTarget?.workspaceId).toBe("c1");

	useAppStore.setState({
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		workspaceSelectionHistory: ["w1", "c1", "w2"],
		workspaces: { p1: [repo, pushedWorkspace({ id: "w2" })], chats: [pending] },
	});
	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");
	expect(useAppStore.getState().activeWorkspaceId).toBe("w2");
});

test("activateWorkspaceFromRoute atomically stamps exact-chat intent", () => {
	const workspace = pushedWorkspace();
	useAppStore.setState({ workspaces: { p1: [workspace] }, navTickByWorkspace: { w1: 3 } });

	useAppStore.getState().activateWorkspaceFromRoute(workspace, "s1");
	expect(useAppStore.getState()).toMatchObject({
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		routeChatTarget: {
			workspaceId: "w1",
			sessionId: "s1",
			navTick: 4,
			navigation: null,
			validated: false,
		},
		routeChatTargetGeneration: 1,
	});

	useAppStore.getState().activateWorkspaceFromRoute(workspace);
	expect(useAppStore.getState().routeChatTarget).toBeNull();
	expect(selectWorkspaceNavTick(useAppStore.getState(), "w1")).toBe(5);
	expect(useAppStore.getState().routeChatTargetGeneration).toBe(1);
	const before = useAppStore.getState();
	useAppStore.getState().clearRouteChatTarget();
	expect(useAppStore.getState()).toBe(before);
});

test("a composer focus request targets the attended chat until navigation overtakes it", () => {
	const workspace = pushedWorkspace();
	useAppStore.setState({
		workspaces: { p1: [workspace] },
		layoutDocumentsByWorkspace: { w1: selectedChatLayout("s1") },
		layoutAttentionByWorkspace: {
			w1: {
				selectedByGroup: { center: "chat:s1" },
				lastFocusedCenterGroupId: "center",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { center: 0 },
			},
		},
	});
	const requested = (sessionId = "s1") =>
		selectComposerFocusRequested(useAppStore.getState(), "w1", sessionId);
	const store = useAppStore.getState();

	store.activateWorkspaceFromRoute(workspace);
	expect(requested()).toBe(false);
	store.requestComposerFocus("w1");
	expect(requested()).toBe(true);
	store.clearComposerFocusRequest();
	expect(requested()).toBe(false);

	store.requestComposerFocus("w1", "s2");
	expect(requested()).toBe(false);
	store.requestComposerFocus("w1", "s1");
	expect(requested()).toBe(true);

	store.noteNavigation("w1");
	expect(requested()).toBe(false);

	store.requestComposerFocus("w1");
	store.selectProject("p1");
	expect(requested()).toBe(false);
});

test("a composer focus request goes stale once the destination settles on anything but its chat", () => {
	const workspace = pushedWorkspace();
	const document = selectedChatLayout("s1");
	if (document.center.kind !== "group") throw new Error("expected one center group");
	document.center.tabs.push({ kind: "file", id: "file:a.ts", name: "a.ts", path: "a.ts" });
	const attention = (selected: string) => ({
		selectedByGroup: { center: selected },
		lastFocusedCenterGroupId: "center",
		lastFocusedSideGroupId: {},
		navigationClockByGroup: { center: 0 },
	});
	const stale = () => selectComposerFocusRequestStale(useAppStore.getState(), "w1");
	useAppStore.setState({ workspaces: { p1: [workspace] } });
	const store = useAppStore.getState();

	store.activateWorkspaceFromRoute(workspace);
	store.requestComposerFocus("w1");
	expect(stale()).toBe(false);

	useAppStore.setState({
		layoutDocumentsByWorkspace: { w1: document },
		layoutAttentionByWorkspace: { w1: attention("chat:s1") },
	});
	expect(stale()).toBe(false);

	useAppStore.setState({ layoutAttentionByWorkspace: { w1: attention("file:a.ts") } });
	expect(stale()).toBe(true);

	store.activateWorkspaceFromRoute(workspace, "s2");
	store.requestComposerFocus("w1", "s2");
	expect(stale()).toBe(false);
	store.clearRouteChatTarget();
	expect(stale()).toBe(true);

	store.requestComposerFocus("w1");
	store.noteNavigation("w1");
	expect(stale()).toBe(true);
	expect(selectComposerFocusRequestStale(useAppStore.getState(), "w2")).toBe(false);
});

test("a served composer focus request wins over the question waiting then, never a later one", () => {
	const mayClaim = (toolCallId: string) =>
		selectQuestionMayClaimFocus(useAppStore.getState(), "s1", toolCallId);
	const store = useAppStore.getState();
	store.openChatSession("w1", "s1", null, "medium");
	expect(mayClaim("ask-1")).toBe(true);

	store.requestComposerFocus("w1", "s1");
	store.serveComposerFocusRequest("s1", "ask-1");
	expect(useAppStore.getState().composerFocusRequest).toBeNull();
	expect(mayClaim("ask-1")).toBe(false);
	expect(mayClaim("ask-2")).toBe(true);
	expect(selectQuestionMayClaimFocus(useAppStore.getState(), "s2", "ask-1")).toBe(true);

	store.serveComposerFocusRequest("s1", "ask-2");
	expect(mayClaim("ask-1")).toBe(true);
	expect(mayClaim("ask-2")).toBe(false);

	store.serveComposerFocusRequest("s1", null);
	expect(mayClaim("ask-2")).toBe(true);
});

test("the question a composer focus request won over outlives a remount's transcript reconcile", () => {
	const store = useAppStore.getState();
	store.openChatSession("w1", "s1", null, "medium");
	store.serveComposerFocusRequest("s1", "ask-1");
	const applied = store.reconcileSession(
		{
			sessionId: "s1",
			workspaceId: "w1",
			title: "Chat",
			model: null,
			thinkingLevel: "medium",
			isStreaming: false,
			messageCount: 0,
			updatedAt: 1,
			live: true,
		},
		{ turns: [], toolResults: {}, toolResponses: {}, turnIdByMessageIndex: [] },
		rt("s1").eventRevision,
		0,
	);
	expect(applied).toBe(true);
	expect(selectQuestionMayClaimFocus(useAppStore.getState(), "s1", "ask-1")).toBe(false);
});

test("closeChatToHistory keeps a route target for the closed session", () => {
	const workspace = pushedWorkspace();
	useAppStore.setState({ workspaces: { p1: [workspace] } });
	useAppStore.getState().openChatSession("w1", "s1", null, "medium");
	useAppStore.getState().activateWorkspaceFromRoute(workspace, "s1");
	const target = useAppStore.getState().routeChatTarget;
	expect(target?.sessionId).toBe("s1");

	useAppStore.getState().closeChatToHistory("s1", false, "w1", false);
	expect(useAppStore.getState().closedChatsByWorkspace.w1?.[0]?.sessionId).toBe("s1");
	expect(useAppStore.getState().routeChatTarget).toBe(target);
});

test("selectCurrentRouteChatTarget rejects overtaken or off-workspace intent", () => {
	const workspace = pushedWorkspace();
	useAppStore.setState({ workspaces: { p1: [workspace] } });
	useAppStore.getState().activateWorkspaceFromRoute(workspace, "s1");
	expect(selectCurrentRouteChatTarget(useAppStore.getState())?.sessionId).toBe("s1");

	useAppStore.getState().noteNavigation("w1");
	expect(selectCurrentRouteChatTarget(useAppStore.getState())).toBeNull();

	useAppStore.getState().activateWorkspaceFromRoute(workspace, "s1");
	useAppStore.getState().selectProject("p1");
	expect(selectCurrentRouteChatTarget(useAppStore.getState())).toBeNull();
});

test("updateWorkspace applies a pushed snapshot authoritatively: dropped fields clear", () => {
	useAppStore.setState({
		workspaces: {
			p1: [
				{
					...pushedWorkspace(),
					diffBase: "release",
					skillOverrides: { "spec-graph": "off" },
					subagentsOverride: "off",
					diffStats: { added: 3, removed: 1 },
				},
			],
		},
	});
	useAppStore.getState().updateWorkspace(pushedWorkspace());

	const ws = useAppStore.getState().workspaces.p1?.[0];
	expect(ws?.diffBase).toBeUndefined();
	expect(ws?.skillOverrides).toBeUndefined();
	expect(ws?.subagentsOverride).toBeUndefined();
	expect(ws?.diffStats).toEqual({ added: 3, removed: 1 });
});

test("updateWorkspace applies the pushed snapshot by id, keeping the computed diffStats aggregate", () => {
	const { renamed: _renamed, ...unrenamed } = pushedWorkspace({
		name: "workspace-1",
		branch: "workspace-1",
	});
	useAppStore.setState({
		workspaces: { p1: [{ ...unrenamed, diffStats: { added: 3, removed: 1 } }] },
	});
	useAppStore.getState().updateWorkspace(pushedWorkspace());

	const ws = useAppStore.getState().workspaces.p1?.[0];
	expect(ws?.name).toBe("add-login-flow");
	expect(ws?.renamed).toBe(true);
	expect(ws?.diffStats).toEqual({ added: 3, removed: 1 });
});

test("a list asked without stats keeps each row's known diffStats; any other list replaces them", () => {
	const { diffStats: _none, ...listed } = { ...pushedWorkspace(), diffStats: undefined };
	const counted = { ...pushedWorkspace({ name: "old name" }), diffStats: { added: 3, removed: 1 } };
	useAppStore.setState({ workspaces: { p1: [counted] } });
	useAppStore.getState().setWorkspaces("p1", [listed], { withoutStats: true });
	expect(useAppStore.getState().workspaces.p1?.[0]?.name).toBe("add-login-flow");
	expect(useAppStore.getState().workspaces.p1?.[0]?.diffStats).toEqual({ added: 3, removed: 1 });

	useAppStore.getState().setWorkspaces("p1", [listed]);
	expect(useAppStore.getState().workspaces.p1?.[0]?.diffStats).toBeUndefined();
});

test("a stats reply sets or clears diffStats for the rows it returns and touches nothing else", () => {
	const { diffStats: _none, ...omitted } = { ...pushedWorkspace(), diffStats: undefined };
	const other = { ...pushedWorkspace({ id: "w-other" }), diffStats: { added: 9, removed: 9 } };
	useAppStore.setState({
		workspaces: { p1: [{ ...pushedWorkspace(), diffStats: { added: 3, removed: 1 } }, other] },
	});
	useAppStore
		.getState()
		.mergeWorkspaceDiffStats("p1", [
			{ ...pushedWorkspace({ name: "stale name" }), diffStats: { added: 5, removed: 2 } },
		]);
	expect(useAppStore.getState().workspaces.p1?.[0]?.name).toBe("add-login-flow");
	expect(useAppStore.getState().workspaces.p1?.[0]?.diffStats).toEqual({ added: 5, removed: 2 });

	useAppStore.getState().mergeWorkspaceDiffStats("p1", [omitted]);
	expect(useAppStore.getState().workspaces.p1?.[0]?.diffStats).toBeUndefined();
	expect(useAppStore.getState().workspaces.p1?.[1]?.diffStats).toEqual({ added: 9, removed: 9 });

	useAppStore.setState({ workspaces: {} });
	useAppStore
		.getState()
		.mergeWorkspaceDiffStats("p1", [{ ...omitted, diffStats: { added: 1, removed: 0 } }]);
	expect(useAppStore.getState().workspaces.p1).toBeUndefined();
});

test("updateWorkspace is a no-op for a project whose list was never fetched", () => {
	useAppStore.setState({ workspaces: {} });
	useAppStore.getState().updateWorkspace(pushedWorkspace());
	expect(useAppStore.getState().workspaces).toEqual({});
});

test("updateWorkspace never appends an unknown id to a fetched list", () => {
	const existing = pushedWorkspace({ id: "other", name: "workspace-2", branch: "workspace-2" });
	useAppStore.setState({ workspaces: { p1: [existing] } });
	useAppStore.getState().updateWorkspace(pushedWorkspace());

	const list = useAppStore.getState().workspaces.p1;
	expect(list).toHaveLength(1);
	expect(list?.[0]?.id).toBe("other");
});

test("removeWorkspace optimistically drops the row, leaving siblings; unknown project/id is a no-op", () => {
	const keep = pushedWorkspace({ id: "other", name: "workspace-2", branch: "workspace-2" });
	useAppStore.setState({ workspaces: { p1: [pushedWorkspace(), keep] } });

	useAppStore.getState().removeWorkspace("p1", "w1");
	expect(useAppStore.getState().workspaces.p1?.map((w) => w.id)).toEqual(["other"]);

	useAppStore.getState().removeWorkspace("p1", "missing");
	expect(useAppStore.getState().workspaces.p1).toHaveLength(1);
	useAppStore.getState().removeWorkspace("p2", "w1");
	expect(useAppStore.getState().workspaces.p2).toBeUndefined();
});

test("addWorkspace upserts into a fetched list (append if absent, merge if present)", () => {
	const other = pushedWorkspace({ id: "other", name: "workspace-2", branch: "workspace-2" });
	useAppStore.setState({ workspaces: { p1: [other] } });

	useAppStore.getState().addWorkspace(pushedWorkspace());
	expect(useAppStore.getState().workspaces.p1?.map((w) => w.id)).toEqual(["other", "w1"]);

	useAppStore.getState().addWorkspace(pushedWorkspace({ name: "renamed-later" }));
	const list = useAppStore.getState().workspaces.p1;
	expect(list).toHaveLength(2);
	expect(list?.find((w) => w.id === "w1")?.name).toBe("renamed-later");
});

test("addWorkspace is a no-op for a project whose list was never fetched", () => {
	useAppStore.setState({ workspaces: {} });
	useAppStore.getState().addWorkspace(pushedWorkspace());
	expect(useAppStore.getState().workspaces).toEqual({});
});

test("applyWorkspaceRemoved restores the most-recent workspace across projects", () => {
	const removed = pushedWorkspace();
	const previous = pushedWorkspace({ id: "w2", projectId: "p2", name: "previous" });
	const previousSessionId = "passive-fallback-chat";
	useAppStore.setState({
		projects: [project(), project({ id: "p2" })],
		workspaces: { p1: [removed], p2: [previous] },
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		workspaceSelectionHistory: ["w1", "w2"],
		sessionStateByWorkspace: {
			w2: {
				[previousSessionId]: {
					workspaceId: "w2",
					projectId: "p2",
					sessionId: previousSessionId,
					state: {
						execution: "idle",
						runId: "run",
						needsInput: null,
						completion: { completionId: "completion:fallback", outcome: "succeeded" },
						completionUnread: true,
						queuedCount: 0,
						backgroundWork: false,
					},
				},
			},
		},
		layoutDocumentsByWorkspace: { w2: selectedChatLayout(previousSessionId) },
		layoutAttentionByWorkspace: {
			w2: {
				selectedByGroup: { center: `chat:${previousSessionId}` },
				lastFocusedCenterGroupId: "center",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { center: 0 },
			},
		},
		toasts: [],
	});

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");

	const state = useAppStore.getState();
	expect(state.activeWorkspaceId).toBe("w2");
	expect(state.selectedProjectId).toBe("p2");
	expect(state.workspaceSelectionHistory).toEqual(["w2"]);
	expect(state.toasts).toHaveLength(1);
});

test("applyWorkspaceRemoved skips missing, tombstoned, and closed-project history entries", () => {
	const removed = pushedWorkspace();
	const tombstoned = pushedWorkspace({ id: "tombstoned", projectId: "p3" });
	const closed = pushedWorkspace({ id: "closed", projectId: "p2" });
	const valid = pushedWorkspace({ id: "valid", projectId: "p3" });
	useAppStore.setState({
		projects: [project(), project({ id: "p3" })],
		workspaces: { p1: [removed], p2: [closed], p3: [tombstoned, valid] },
		removedWorkspaceIds: { tombstoned: true },
		selectedProjectId: "p1",
		activeWorkspaceId: "w1",
		workspaceSelectionHistory: ["w1", "missing", "tombstoned", "closed", "valid"],
	});

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");

	expect(useAppStore.getState().activeWorkspaceId).toBe("valid");
	expect(useAppStore.getState().selectedProjectId).toBe("p3");
});

test("applyWorkspaceRemoved drops the row, clears its tabs, and returns the active client to Welcome + toast when history is empty", () => {
	useAppStore.setState({
		workspaces: { p1: [pushedWorkspace()] },
		selectedProjectId: "stale-project",
		activeWorkspaceId: "w1",
		tabsByWorkspace: {
			w1: [{ kind: "file", id: "w1:a", workspaceId: "w1", name: "a", path: "a", content: "" }],
		},
		activeTabByWorkspace: { w1: "w1:a" },
		terminalsByWorkspace: {
			w1: [{ tabKey: "terminal-before-removal", workspaceId: "w1", title: "Terminal" }],
		},
		changesRequest: { workspaceId: "w1", path: "a", navTick: 0, navigation: null },
		specRequest: { workspaceId: "w1", path: "SPEC.md", navigation: null },
		filesRevealRequest: { workspaceId: "w1", path: "src" },
		chatLocationRequest: {
			workspaceId: "w1",
			projectId: "p1",
			sessionId: "removed-chat",
			messageIndex: 0,
			anchorText: "removed",
		},
		historyOpenRequest: { id: "history", sessionId: "removed-chat" },
		reviewFocusRequest: {
			workspaceId: "w1",
			commentId: "comment",
			surface: { kind: "diff", scope: { kind: "branch" } },
			moveFocus: true,
		},
		closedChatsByWorkspace: {
			w1: [{ sessionId: "removed-chat", title: "Removed", closedAt: 1 }],
		},
		toasts: [],
	});
	let cleanupSubscriberAttempted = false;
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (
			cleanupSubscriberAttempted ||
			!previous.terminalsByWorkspace.w1 ||
			state.terminalsByWorkspace.w1
		) {
			return;
		}
		cleanupSubscriberAttempted = true;
		state.setWorkspaceTerminals("w1", [{ tabKey: "late-terminal", title: "Late terminal" }]);
	});

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");
	unsubscribe();

	const s = useAppStore.getState();
	expect(cleanupSubscriberAttempted).toBe(true);
	expect(s.workspaces.p1).toEqual([]);
	expect(s.tabsByWorkspace.w1).toBeUndefined();
	expect(s.activeWorkspaceId).toBeNull();
	expect(s.selectedProjectId).toBe("p1");
	expect(s.toasts).toHaveLength(1);
	expect(s.toasts[0]?.message).toContain("add-login-flow");
	expect(s.changesRequest).toBeNull();
	expect(s.specRequest).toBeNull();
	expect(s.filesRevealRequest).toBeNull();
	expect(s.chatLocationRequest).toBeNull();
	expect(s.historyOpenRequest).toBeNull();
	expect(s.reviewFocusRequest).toBeNull();

	s.setLayoutAttention("w1", {
		selectedByGroup: {},
		lastFocusedCenterGroupId: "center",
		lastFocusedSideGroupId: {},
		navigationClockByGroup: { center: 0 },
	});
	s.openTab(
		{
			kind: "file",
			id: "late-file",
			workspaceId: "w1",
			name: "late",
			path: "late",
			content: "",
		},
		"keep",
	);
	s.setWorkspaceTerminals("w1", [{ tabKey: "late-terminal", title: "Late terminal" }]);
	s.closeTerminalTab("w1", "late-terminal");
	s.setWorkspaceSpecs("w1", []);
	s.noteFsChanged({ workspaceId: "w1", paths: ["late"], truncated: false, skillChange: "none" });
	s.requestToolView("w1", "files");
	s.reconcileWorkspaceSessions("w1", ["removed-chat"], []);
	s.noteClosedChats("w1", [{ sessionId: "late-chat", title: "Late", closedAt: 2 }]);
	s.requestChatLocation({
		workspaceId: "w1",
		projectId: "p1",
		sessionId: "late-chat",
		messageIndex: 0,
		anchorText: "late",
	});
	s.activateWorkspace(pushedWorkspace());
	s.setWorkspaces("p1", [pushedWorkspace()]);
	const afterLateArrivals = useAppStore.getState();
	expect(afterLateArrivals.layoutDocumentsByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.layoutAttentionByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.layoutIntents).toEqual([]);
	expect(afterLateArrivals.tabsByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.closedChatsByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.terminalsByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.specsByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.fsChangesByWorkspace.w1).toBeUndefined();
	expect(afterLateArrivals.chatLocationRequest).toBeNull();
	expect(afterLateArrivals.activeWorkspaceId).toBeNull();
	expect(afterLateArrivals.workspaces.p1).toEqual([]);
});

test("applyWorkspaceRemoved on a non-active workspace drops the row silently (no toast, active untouched)", () => {
	const keep = pushedWorkspace({ id: "other", name: "workspace-2", branch: "workspace-2" });
	useAppStore.setState({
		workspaces: { p1: [pushedWorkspace(), keep] },
		activeWorkspaceId: "other",
		workspaceSelectionHistory: ["other", "w1"],
		toasts: [],
	});

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");

	const s = useAppStore.getState();
	expect(s.workspaces.p1?.map((w) => w.id)).toEqual(["other"]);
	expect(s.activeWorkspaceId).toBe("other");
	expect(s.workspaceSelectionHistory).toEqual(["other"]);
	expect(s.toasts).toHaveLength(0);
});

test("applyWorkspaceRemoved drops the removed workspace's cached spec graph", () => {
	const keep = pushedWorkspace({ id: "other", name: "workspace-2", branch: "workspace-2" });
	useAppStore.setState({
		workspaces: { p1: [pushedWorkspace(), keep] },
		activeWorkspaceId: "other",
		specsByWorkspace: { w1: [], other: [] },
		toasts: [],
	});

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");

	const s = useAppStore.getState();
	expect(s.specsByWorkspace.w1).toBeUndefined();
	expect(s.specsByWorkspace.other).toEqual([]);
});

test("files tree state keeps per-workspace folders and scroll, and drops a removed workspace", () => {
	useAppStore.setState({
		filesTreeByWorkspace: {},
		fileClipboard: { workspaceId: "w1", path: "src/a.ts" },
		removedWorkspaceIds: nullProto<Record<string, true>>(),
		workspaces: { p1: [pushedWorkspace()] },
	});
	const view = () => selectFilesTreeView(useAppStore.getState(), "w1");
	const store = useAppStore.getState();

	store.setFilesTreeExpanded("w1", ["src", "src/auth"], true);
	const expanded = view().expanded;
	store.setFilesTreeExpanded("w1", ["src"], true);
	expect(view().expanded).toBe(expanded);
	store.setFilesTreeExpanded("w1", ["src/auth"], false);
	expect(view().expanded).toEqual(["src"]);
	store.collapseAllFiles("w1");
	expect(view().expanded).toEqual([]);

	store.setChangedTreeCollapsed("w1", ["apps/web"], true);
	store.setFilesTreeScroll("w1", "changedTree", 120, "branch");
	expect(view()).toMatchObject({
		changedCollapsed: ["apps/web"],
		scroll: { changedTree: { top: 120, scope: "branch" } },
	});
	expect(selectFilesTreeView(useAppStore.getState(), "w2").expanded).toEqual([]);

	useAppStore.getState().applyWorkspaceRemoved("p1", "w1");
	expect(useAppStore.getState().filesTreeByWorkspace.w1).toBeUndefined();
	expect(useAppStore.getState().fileClipboard).toBeNull();
	useAppStore.getState().setFilesTreeExpanded("w1", ["src"], true);
	expect(useAppStore.getState().filesTreeByWorkspace.w1).toBeUndefined();
});

test("revealInFiles expands every ancestor folder and records the revealed file", () => {
	useAppStore.setState({
		filesTreeByWorkspace: {},
		removedWorkspaceIds: nullProto<Record<string, true>>(),
	});
	useAppStore.getState().setFilesTreeExpanded("w1", ["docs"], true);
	useAppStore.getState().revealInFiles("w1", "src/auth/login.ts");
	const view = selectFilesTreeView(useAppStore.getState(), "w1");
	expect(view.expanded).toEqual(["docs", "src", "src/auth"]);
	expect(view.seenActivePath).toBe("src/auth/login.ts");
	useAppStore.getState().revealInFiles("w1", "src/auth/login.ts");
	expect(selectFilesTreeView(useAppStore.getState(), "w1")).toBe(view);
});

test("revealFolderInFiles shows the folder in All files without touching the active-file reveal", () => {
	useAppStore.setState({
		filesTreeByWorkspace: {},
		filesMode: "changed",
		filesRevealRequest: null,
		layoutIntents: [],
		removedWorkspaceIds: nullProto<Record<string, true>>(),
	});
	useAppStore.getState().revealFolderInFiles("w1", "src/auth");
	const state = useAppStore.getState();
	expect(state.filesMode).toBe("all");
	expect(selectFilesTreeView(state, "w1").expanded).toEqual(["src", "src/auth"]);
	expect(selectFilesTreeView(state, "w1").seenActivePath).toBeNull();
	expect(state.filesRevealRequest).toEqual({ workspaceId: "w1", path: "src/auth" });
	expect(state.layoutIntents).toEqual([
		expect.objectContaining({ kind: "reveal-tool", workspaceId: "w1", tool: "files" }),
	]);
	useAppStore.getState().clearFilesRevealRequest();
	expect(useAppStore.getState().filesRevealRequest).toBeNull();

	useAppStore.setState({
		removedWorkspaceIds: { ...nullProto<Record<string, true>>(), gone: true },
	});
	useAppStore.getState().revealFolderInFiles("gone", "src");
	expect(useAppStore.getState().filesRevealRequest).toBeNull();
});

test("a pending folder reveal is dropped once another workspace becomes active", () => {
	const other = pushedWorkspace({ id: "w2", name: "w2" });
	useAppStore.setState({
		workspaces: { p1: [pushedWorkspace(), other] },
		activeWorkspaceId: "w1",
		filesRevealRequest: null,
		removedWorkspaceIds: nullProto<Record<string, true>>(),
	});
	useAppStore.getState().revealFolderInFiles("w1", "src");
	useAppStore.getState().activateWorkspace(pushedWorkspace());
	expect(useAppStore.getState().filesRevealRequest).toMatchObject({ workspaceId: "w1" });
	useAppStore.getState().activateWorkspace(other);
	expect(useAppStore.getState().activeWorkspaceId).toBe("w2");
	expect(useAppStore.getState().filesRevealRequest).toBeNull();

	useAppStore.getState().revealFolderInFiles("w2", "src");
	useAppStore.getState().selectMain();
	expect(useAppStore.getState().filesRevealRequest).toBeNull();
});

test("selectActiveFilePath follows the active file tab and ignores other tabs", () => {
	const file: FileTab = {
		kind: "file",
		id: "f",
		workspaceId: "w1",
		name: "a",
		path: "./src/a.ts",
		content: "",
	};
	const tabsByWorkspace = { w1: [file] };
	expect(selectActiveFilePath({ tabsByWorkspace, activeTabByWorkspace: { w1: "f" } }, "w1")).toBe(
		"src/a.ts",
	);
	expect(
		selectActiveFilePath({ tabsByWorkspace, activeTabByWorkspace: { w1: "chat" } }, "w1"),
	).toBeNull();
});

test("revealChanges and requestChangesView reveal Files in Changed mode", () => {
	useAppStore.setState({ filesMode: "all", layoutIntents: [] });
	useAppStore.getState().revealChanges("w1");
	expect(useAppStore.getState().filesMode).toBe("changed");
	expect(useAppStore.getState().layoutIntents).toMatchObject([
		{ kind: "reveal-tool", workspaceId: "w1", tool: "files" },
	]);

	useAppStore.setState({ filesMode: "all", layoutIntents: [] });
	useAppStore.getState().requestChangesView("w1", null);
	expect(useAppStore.getState().filesMode).toBe("changed");
});

test("a reveal can leave focus where it is, as the turn divider's chips need", () => {
	useAppStore.setState({ filesMode: "all", layoutIntents: [] });
	useAppStore.getState().revealChanges("w1", { focus: false });
	useAppStore.getState().requestToolView("w1", "specs", { focus: false });
	useAppStore.getState().requestToolView("w1", "artifacts");
	expect(useAppStore.getState().filesMode).toBe("changed");
	const intents = useAppStore.getState().layoutIntents;
	expect(intents).toMatchObject([
		{ kind: "reveal-tool", workspaceId: "w1", tool: "files", focus: false },
		{ kind: "reveal-tool", workspaceId: "w1", tool: "specs", focus: false },
		{ kind: "reveal-tool", workspaceId: "w1", tool: "artifacts" },
	]);
	expect(intents[2]).not.toHaveProperty("focus");
});

test("requestChangesView / requestSpecView pair independent path requests with reveal intents", () => {
	useAppStore.setState({ changesRequest: null, specRequest: null, layoutIntents: [] });

	useAppStore.getState().requestChangesView("w1", "src/a.ts");
	useAppStore.getState().requestSpecView("w1", ".thinkrail/context/TASK-x.md");

	const s = useAppStore.getState();
	expect(s.changesRequest).toEqual({
		workspaceId: "w1",
		path: "src/a.ts",
		navTick: 1,
		navigation: null,
	});
	expect(s.specRequest).toEqual({
		workspaceId: "w1",
		path: ".thinkrail/context/TASK-x.md",
		navigation: null,
	});
	expect(
		s.layoutIntents.map(({ kind, workspaceId, ...intent }) => ({ kind, workspaceId, ...intent })),
	).toMatchObject([
		{ kind: "reveal-tool", workspaceId: "w1", tool: "files" },
		{ kind: "reveal-tool", workspaceId: "w1", tool: "specs" },
	]);

	const first = useAppStore.getState().specRequest;
	useAppStore.getState().requestSpecView("w1", ".thinkrail/context/TASK-x.md");
	expect(useAppStore.getState().specRequest).not.toBe(first);
	expect(useAppStore.getState().specRequest).toEqual(first);

	useAppStore.getState().requestSpecView("w1", "SPEC.md", 42);
	expect(useAppStore.getState().specRequest).toEqual({
		workspaceId: "w1",
		path: "SPEC.md",
		line: 42,
		navigation: null,
	});
});

test("requestToolView reveals a tool without fabricating a path request", () => {
	useAppStore.setState({ layoutIntents: [], changesRequest: null, specRequest: null });

	useAppStore.getState().requestToolView("w1", "specs");

	const first = useAppStore.getState().layoutIntents[0];
	expect(first).toMatchObject({ kind: "reveal-tool", workspaceId: "w1", tool: "specs" });
	expect(useAppStore.getState().specRequest).toBeNull();
	expect(useAppStore.getState().changesRequest).toBeNull();

	useAppStore.getState().requestToolView("w1", "specs");
	const second = useAppStore.getState().layoutIntents[1];
	expect(second).toMatchObject({ kind: "reveal-tool", workspaceId: "w1", tool: "specs" });
	expect(second?.id).not.toBe(first?.id);
});

test("clearSpecRequest consumes the spec intent once — it opens a tab, so it must not replay", () => {
	useAppStore.setState({ specRequest: null, changesRequest: null });
	useAppStore.getState().requestSpecView("w1", "docs/SPEC.md");

	useAppStore.getState().clearSpecRequest();

	expect(useAppStore.getState().specRequest).toBeNull();
	useAppStore.getState().clearSpecRequest();
	expect(useAppStore.getState().specRequest).toBeNull();
	useAppStore.getState().requestChangesView("w1", "src/a.ts");
	useAppStore.getState().clearSpecRequest();
	expect(useAppStore.getState().changesRequest).toEqual({
		workspaceId: "w1",
		path: "src/a.ts",
		navTick: 2,
		navigation: null,
	});
});

test("the Changes deep link stamps the nav count at the click, so a later navigation still wins", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1", changesRequest: null, layoutIntents: [] });
	const s = () => useAppStore.getState();

	s().openTab(fileTab("ws1", "a.ts"), "keep");
	s().setActiveTab("ws1:a.ts");
	const beforeClick = selectWorkspaceNavTick(s(), "ws1");

	s().requestChangesView("ws1", "src/b.ts");
	const request = s().changesRequest;
	if (!request) throw new Error("expected a changes request");
	expect(request.navTick).toBe(beforeClick + 1);

	expect(selectWorkspaceNavTick(s(), "ws1")).toBe(request.navTick);

	s().setActiveTab("ws1:a.ts");
	expect(selectWorkspaceNavTick(s(), "ws1")).not.toBe(request.navTick);
});

test("legacy selection reconciliation does not count as user navigation", () => {
	useAppStore.setState({
		tabsByWorkspace: { ws1: [fileTab("ws1", "a.ts"), fileTab("ws1", "b.ts")] },
		activeTabByWorkspace: { ws1: "ws1:a.ts" },
		navTickByWorkspace: { ws1: 7 },
	});
	useAppStore.getState().syncLegacySelection("ws1", { kind: "editor", tabId: "ws1:b.ts" });
	expect(useAppStore.getState().activeTabByWorkspace.ws1).toBe("ws1:b.ts");
	expect(useAppStore.getState().activeTerminalByWorkspace.ws1).toBeNull();
	expect(useAppStore.getState().navTickByWorkspace.ws1).toBe(7);

	useAppStore.setState({
		terminalsByWorkspace: {
			ws1: [{ tabKey: "terminal", workspaceId: "ws1", title: "Terminal" }],
		},
	});
	useAppStore.getState().syncLegacySelection("ws1", {
		kind: "terminal",
		tabKey: "terminal",
	});
	expect(useAppStore.getState().activeTabByWorkspace.ws1).toBeNull();
	expect(useAppStore.getState().activeTerminalByWorkspace.ws1).toBe("terminal");
	useAppStore.getState().syncLegacySelection("ws1", null);
	expect(useAppStore.getState().activeTabByWorkspace.ws1).toBeNull();
	expect(useAppStore.getState().activeTerminalByWorkspace.ws1).toBeNull();
	expect(useAppStore.getState().navTickByWorkspace.ws1).toBe(7);
});

test("deferred center navigation clocks are isolated by destination group", () => {
	useAppStore.setState({
		activeWorkspaceId: "ws1",
		layoutAttentionByWorkspace: {
			ws1: {
				selectedByGroup: { a: "file-a", b: "file-b" },
				lastFocusedCenterGroupId: "a",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { a: 4, b: 9 },
			},
		},
	});

	const passive = captureCenterNavigation(useAppStore.getState(), "ws1");
	expect(passive).toEqual({ groupId: "a", clock: 4 });
	const fromA = useAppStore.getState().beginCenterNavigation("ws1");
	expect(fromA).toEqual({ groupId: "a", clock: 5 });
	expect(isCenterNavigationCurrent(useAppStore.getState(), "ws1", fromA)).toBe(true);
	useAppStore.setState({ activeWorkspaceId: "ws2" });
	expect(layoutOpenOptionsForNavigation(useAppStore.getState(), "ws1", fromA)).toEqual({
		targetGroupId: "a",
		activate: false,
		navigation: fromA,
	});
	useAppStore.setState({ activeWorkspaceId: "ws1" });

	useAppStore.getState().beginCenterNavigation("ws1", "b");
	expect(isCenterNavigationCurrent(useAppStore.getState(), "ws1", fromA)).toBe(true);
	expect(layoutOpenOptionsForNavigation(useAppStore.getState(), "ws1", fromA)).toEqual({
		targetGroupId: "a",
		activate: false,
		navigation: fromA,
	});
	const withOtherGroupFocused = useAppStore.getState().layoutAttentionByWorkspace.ws1;
	if (!withOtherGroupFocused) throw new Error("missing attention fixture");
	expect(shouldAdvanceAcceptedNavigation(withOtherGroupFocused, fromA)).toBe(false);

	useAppStore.getState().beginCenterNavigation("ws1", "a");
	expect(isCenterNavigationCurrent(useAppStore.getState(), "ws1", fromA)).toBe(false);

	const withoutA = useAppStore.getState().layoutAttentionByWorkspace.ws1;
	if (!withoutA) throw new Error("missing attention fixture");
	const onlyB = {
		...withoutA,
		navigationClockByGroup: { b: withoutA.navigationClockByGroup.b ?? 0 },
	};
	useAppStore.setState({ layoutAttentionByWorkspace: { ws1: onlyB } });
	expect(layoutOpenOptionsForNavigation(useAppStore.getState(), "ws1", fromA)).toEqual({
		targetGroupId: "a",
		navigation: fromA,
	});
	expect(shouldAdvanceAcceptedNavigation(onlyB, fromA)).toBe(true);
	const rerouted = useAppStore.getState().beginCenterNavigation("ws1", "removed-group");
	expect(rerouted?.groupId).toBe("b");
	expect(
		Object.hasOwn(
			useAppStore.getState().layoutAttentionByWorkspace.ws1?.navigationClockByGroup ?? {},
			"removed-group",
		),
	).toBe(false);
});

test("a request-time center navigation is not counted again when its chat cache lands", () => {
	useAppStore.setState({
		activeWorkspaceId: "ws1",
		layoutAttentionByWorkspace: {
			ws1: {
				selectedByGroup: {},
				lastFocusedCenterGroupId: "center",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { center: 3 },
			},
		},
		navTickByWorkspace: { ws1: 7 },
	});
	const navigation = useAppStore.getState().beginCenterNavigation("ws1");
	const afterRequest = useAppStore.getState().navTickByWorkspace.ws1;
	useAppStore
		.getState()
		.openChatSession(
			"ws1",
			"session-requested",
			null,
			"medium",
			undefined,
			layoutOpenOptionsForNavigation(useAppStore.getState(), "ws1", navigation),
		);

	expect(useAppStore.getState().navTickByWorkspace.ws1).toBe(afterRequest);
	expect(useAppStore.getState().layoutIntents.at(-1)).toMatchObject({
		kind: "open",
		navigation,
	});
});

test("clearChangesRequest consumes the Changes intent once — it opens a diff tab, so it must not replay", () => {
	useAppStore.setState({ specRequest: null, changesRequest: null });
	useAppStore.getState().requestChangesView("w1", "src/a.ts");

	useAppStore.getState().clearChangesRequest();

	expect(useAppStore.getState().changesRequest).toBeNull();
	useAppStore.getState().requestSpecView("w1", "docs/SPEC.md");
	useAppStore.getState().clearChangesRequest();
	expect(useAppStore.getState().changesRequest).toBeNull();
	expect(useAppStore.getState().specRequest).toEqual({
		workspaceId: "w1",
		path: "docs/SPEC.md",
		navigation: null,
	});
});

const specNode = (over: Partial<SpecGraphNode> = {}): SpecGraphNode => ({
	id: "task-x",
	type: "task-spec",
	title: "X",
	path: ".thinkrail/context/TASK-x.md",
	dependsOn: [],
	references: [],
	implements: [],
	tags: [],
	...over,
});

test("setWorkspaceSpecs records a snapshot per workspace without touching its siblings", () => {
	const node = specNode();
	useAppStore.setState({ specsByWorkspace: { other: [] } });

	useAppStore.getState().setWorkspaceSpecs("w1", [node]);

	const s = useAppStore.getState();
	expect(s.specsByWorkspace.w1).toEqual([node]);
	expect(s.specsByWorkspace.other).toEqual([]);
});

test("setWorkspaceSpecs keeps the previous array identity when the re-read found no change", () => {
	useAppStore.setState({ specsByWorkspace: {} });
	useAppStore.getState().setWorkspaceSpecs("w1", [specNode()]);
	const first = useAppStore.getState().specsByWorkspace.w1;

	useAppStore.getState().setWorkspaceSpecs("w1", [specNode()]);
	expect(useAppStore.getState().specsByWorkspace.w1).toBe(first);

	useAppStore.getState().setWorkspaceSpecs("w1", [specNode({ status: "active" })]);
	expect(useAppStore.getState().specsByWorkspace.w1).not.toBe(first);

	const withStatus = useAppStore.getState().specsByWorkspace.w1;
	useAppStore.getState().setWorkspaceSpecs("w1", [specNode({ status: "active", tags: ["v1"] })]);
	expect(useAppStore.getState().specsByWorkspace.w1).not.toBe(withStatus);

	useAppStore.getState().setWorkspaceSpecs("w1", []);
	expect(useAppStore.getState().specsByWorkspace.w1).toEqual([]);
});

test("beginLogin opens a fresh active login; frames accumulate (url + paste prompt coexist)", () => {
	const s = useAppStore.getState();
	s.beginLogin("l1", "anthropic");
	expect(useAppStore.getState().activeLogin).toEqual({
		loginId: "l1",
		providerId: "anthropic",
		status: "active",
	});

	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "authUrl", url: "https://x/auth" },
	});
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "prompt", message: "Paste the code", placeholder: "code" },
	});
	expect(useAppStore.getState().activeLogin).toMatchObject({
		url: "https://x/auth",
		input: { kind: "prompt", message: "Paste the code", placeholder: "code" },
	});
});

test("a prompt frame's allowEmpty folds through (Copilot's blank-for-github.com GHE prompt)", () => {
	const s = useAppStore.getState();
	s.beginLogin("l1", "github-copilot");
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "github-copilot",
		frame: {
			kind: "prompt",
			message: "GitHub Enterprise URL/domain (blank for github.com)",
			placeholder: "company.ghe.com",
			allowEmpty: true,
		},
	});
	expect(useAppStore.getState().activeLogin?.input).toMatchObject({
		kind: "prompt",
		allowEmpty: true,
	});
});

test("a frame that beats the loginStart response creates the login; beginLogin then no-ops", () => {
	const s = useAppStore.getState();
	s.applyLoginFrame({
		loginId: "l9",
		providerId: "openai-codex",
		frame: { kind: "authUrl", url: "https://y" },
	});
	expect(useAppStore.getState().activeLogin).toMatchObject({ loginId: "l9", url: "https://y" });

	s.beginLogin("l9", "openai-codex");
	expect(useAppStore.getState().activeLogin).toMatchObject({ loginId: "l9", url: "https://y" });
});

test("frames for a different still-active login are ignored (modal — one at a time)", () => {
	const s = useAppStore.getState();
	s.beginLogin("l1", "anthropic");
	s.applyLoginFrame({
		loginId: "other",
		providerId: "google",
		frame: { kind: "authUrl", url: "https://nope" },
	});
	expect(useAppStore.getState().activeLogin).toMatchObject({
		loginId: "l1",
		providerId: "anthropic",
	});
	expect(useAppStore.getState().activeLogin?.url).toBeUndefined();
});

test("clearLoginInput drops the live input; success is terminal; clearLogin dismisses", () => {
	const s = useAppStore.getState();
	s.beginLogin("l1", "anthropic");
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "select", message: "Pick", options: [{ id: "max", label: "Max" }] },
	});
	expect(useAppStore.getState().activeLogin?.input).toBeDefined();

	s.clearLoginInput();
	expect(useAppStore.getState().activeLogin?.input).toBeUndefined();

	s.applyLoginFrame({ loginId: "l1", providerId: "anthropic", frame: { kind: "success" } });
	expect(useAppStore.getState().activeLogin?.status).toBe("success");

	s.clearLogin();
	expect(useAppStore.getState().activeLogin).toBeNull();
});

test("openSettings deep-links to a section, else reopens the remembered one (first ever: providers)", () => {
	const s = useAppStore.getState();
	s.openSettings();
	expect(useAppStore.getState().settingsOpen).toBe(true);
	expect(useAppStore.getState().settingsSection).toBe("providers");

	s.openSettings("github");
	expect(useAppStore.getState().settingsSection).toBe("github");

	s.setSettingsSection("terminal");
	s.closeSettings();
	expect(useAppStore.getState().settingsOpen).toBe(false);
	expect(useAppStore.getState().settingsSection).toBe("terminal");

	s.openSettings();
	expect(useAppStore.getState()).toMatchObject({
		settingsOpen: true,
		settingsSection: "terminal",
		settingsTarget: null,
	});
});

test("an open names its section or setting, or not", () => {
	const s = useAppStore.getState();
	s.openSettings();
	expect(useAppStore.getState().settingsSectionOpen).toBe(false);
	s.openSettings("people");
	expect(useAppStore.getState().settingsSectionOpen).toBe(true);
	s.openSettings();
	expect(useAppStore.getState().settingsSectionOpen).toBe(false);
	s.openSettings(undefined, "double-shift");
	expect(useAppStore.getState().settingsSectionOpen).toBe(true);
	s.closeSettingsSection();
	expect(useAppStore.getState().settingsSectionOpen).toBe(false);
});

test("picking a section after closing another opens it in one update", () => {
	const s = useAppStore.getState();
	s.openSettings("people");
	s.closeSettingsSection();
	const seen: [string, boolean][] = [];
	const unsubscribe = useAppStore.subscribe((state) =>
		seen.push([state.settingsSection, state.settingsSectionOpen]),
	);
	s.setSettingsSection("keyboard");
	unsubscribe();
	expect(seen).toEqual([["keyboard", true]]);
});

test("a setting target is set with its section and consumed once", () => {
	const s = useAppStore.getState();
	let updates = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		updates += 1;
	});
	s.openSettings("keyboard", "double-shift");
	expect(updates).toBe(1);
	expect(useAppStore.getState()).toMatchObject({
		settingsOpen: true,
		settingsSection: "keyboard",
		settingsTarget: "double-shift",
	});

	expect(s.consumeSettingsTarget()).toBe("double-shift");
	expect(useAppStore.getState().settingsTarget).toBeNull();
	expect(s.consumeSettingsTarget()).toBeNull();
	expect(updates).toBe(2);

	s.openSettings("text", "chat-line-width");
	s.openSettings("chat");
	expect(useAppStore.getState().settingsTarget).toBeNull();

	s.openSettings("text", "chat-line-width");
	s.closeSettings();
	expect(useAppStore.getState().settingsTarget).toBeNull();
	unsubscribe();
});

test("the survey invitation show action is idempotent and hide clears it", () => {
	let updates = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		updates += 1;
	});

	useAppStore.getState().showSurveyInvitation();
	useAppStore.getState().showSurveyInvitation();
	expect(useAppStore.getState().surveyInvitationOpen).toBe(true);
	expect(updates).toBe(1);

	useAppStore.getState().hideSurveyInvitation();
	expect(useAppStore.getState().surveyInvitationOpen).toBe(false);
	expect(updates).toBe(2);
	unsubscribe();
});

test("opening the survey window closes the invitation and Settings in one update", () => {
	useAppStore.setState({ surveyInvitationOpen: true, settingsOpen: true });
	let updates = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		updates += 1;
	});
	useAppStore.getState().openSurveyWindow();
	expect(useAppStore.getState()).toMatchObject({
		surveyWindowOpen: true,
		surveyInvitationOpen: false,
		settingsOpen: false,
	});
	expect(updates).toBe(1);
	useAppStore.getState().closeSurveyWindow();
	expect(useAppStore.getState().surveyWindowOpen).toBe(false);
	unsubscribe();
});

test("an error frame is terminal: sets status/error and clears the live input + progress", () => {
	const s = useAppStore.getState();
	s.beginLogin("l1", "anthropic");
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "progress", message: "…" },
	});
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "prompt", message: "code" },
	});
	s.applyLoginFrame({
		loginId: "l1",
		providerId: "anthropic",
		frame: { kind: "error", message: "Scope revoked by provider" },
	});
	const login = useAppStore.getState().activeLogin;
	expect(login).toMatchObject({ status: "error", error: "Scope revoked by provider" });
	expect(login?.input).toBeUndefined();
	expect(login?.progress).toBeUndefined();
});

test("pushToast appends with a fresh id and dismissToast removes only that toast", () => {
	const store = useAppStore.getState();
	const id1 = store.pushToast({ variant: "error", message: "boom" });
	const id2 = store.pushToast({ variant: "info", message: "fyi", title: "Heads up" });
	expect(id1).not.toBe(id2);
	expect(useAppStore.getState().toasts).toMatchObject([
		{ id: id1, variant: "error", message: "boom" },
		{ id: id2, variant: "info", message: "fyi", title: "Heads up" },
	]);
	expect(useAppStore.getState().toasts[0]).not.toHaveProperty("title");

	store.dismissToast(id1);
	expect(useAppStore.getState().toasts).toMatchObject([{ id: id2 }]);
});

test("dismissToast for an unknown id is a no-op (same array ref, no churn)", () => {
	const store = useAppStore.getState();
	store.pushToast({ variant: "success", message: "done" });
	const before = useAppStore.getState().toasts;
	store.dismissToast("ghost");
	expect(useAppStore.getState().toasts).toBe(before);
});

test("pushToast coalesces an identical live actionless toast", () => {
	const store = useAppStore.getState();
	const id1 = store.pushToast({ variant: "error", message: "boom", title: "Failed" });
	const twin = store.pushToast({ variant: "error", message: "boom", title: "Failed" });
	expect(twin).toBe(id1);
	expect(useAppStore.getState().toasts).toHaveLength(1);

	store.pushToast({ variant: "info", message: "boom", title: "Failed" });
	store.pushToast({ variant: "error", message: "boom" });
	expect(useAppStore.getState().toasts).toHaveLength(3);

	store.dismissToast(id1);
	const fresh = store.pushToast({ variant: "error", message: "boom", title: "Failed" });
	expect(fresh).not.toBe(id1);
	expect(useAppStore.getState().toasts).toHaveLength(3);
});

test("a toast in a slot replaces the slot's live toast under a fresh id and leaves others", () => {
	const store = useAppStore.getState();
	const action = { label: "Reset", onClick: () => {} };
	const other = store.pushToast({ variant: "info", message: "fyi" });
	const first = store.pushToast({ variant: "info", message: "Zoom 90%", action, slot: "zoom" });
	const second = store.pushToast({ variant: "info", message: "Zoom 80%", action, slot: "zoom" });
	expect(second).not.toBe(first);
	expect(useAppStore.getState().toasts).toMatchObject([
		{ id: other, message: "fyi" },
		{ id: second, message: "Zoom 80%", slot: "zoom" },
	]);
});

test("actionable toasts retain their inverse and never coalesce", () => {
	const store = useAppStore.getState();
	let calls = 0;
	const first = store.pushToast({
		variant: "success",
		message: "Reverted hunk",
		durationMs: 8000,
		action: { label: "Undo", onClick: () => calls++ },
	});
	const second = store.pushToast({
		variant: "success",
		message: "Reverted hunk",
		durationMs: 8000,
		action: { label: "Undo", onClick: () => calls++ },
	});
	expect(second).not.toBe(first);
	expect(useAppStore.getState().toasts).toHaveLength(2);
	useAppStore.getState().toasts[0]?.action?.onClick();
	expect(calls).toBe(1);
});

test("six revert receipts keep all Undo actions and cap a seventh actionless toast", () => {
	const store = useAppStore.getState();
	for (let index = 0; index < 6; index++) {
		store.pushToast({
			variant: "success",
			message: `Reverted hunk ${index}`,
			durationMs: 8000,
			action: { label: "Undo", onClick: () => {} },
		});
	}
	expect(useAppStore.getState().toasts).toHaveLength(6);
	expect(
		useAppStore.getState().toasts.every((candidate) => candidate.action?.label === "Undo"),
	).toBe(true);

	store.pushToast({ variant: "info", message: "Actionless" });
	const toasts = useAppStore.getState().toasts;
	expect(toasts).toHaveLength(6);
	expect(toasts.some((candidate) => candidate.message === "Actionless")).toBe(false);
});

test("pushToast caps actionless notifications, dropping the oldest", () => {
	const store = useAppStore.getState();
	const first = store.pushToast({ variant: "error", message: "toast 0" });
	for (let i = 1; i <= 5; i++) store.pushToast({ variant: "error", message: `toast ${i}` });
	const toasts = useAppStore.getState().toasts;
	expect(toasts).toHaveLength(5);
	expect(toasts.some((t) => t.id === first)).toBe(false);
	expect(toasts[0]?.message).toBe("toast 1");
	expect(toasts[4]?.message).toBe("toast 5");
});

test("the toast helper enqueues by variant and omits an absent title", () => {
	toast.success("saved");
	toast.error("nope", "Failed");
	expect(useAppStore.getState().toasts).toMatchObject([
		{ variant: "success", message: "saved" },
		{ variant: "error", message: "nope", title: "Failed" },
	]);
	expect(useAppStore.getState().toasts[0]).not.toHaveProperty("title");
});

test("applyConfig folds and normalizes the server-synced theme preference", () => {
	const pair = { light: "acme.light", dark: "acme.dark" };
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		theme: "acme.fixed",
		themeMode: "system",
		systemThemePair: pair,
	});
	expect(useAppStore.getState()).toMatchObject({
		theme: "acme.fixed",
		themeMode: "system",
		systemThemePair: pair,
	});

	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		theme: "legacy.fixed",
		themeMode: "future",
		systemThemePair: { light: "only-light" },
	} as unknown as AppConfig);
	expect(useAppStore.getState()).toMatchObject({
		theme: "legacy.fixed",
		themeMode: "fixed",
		systemThemePair: undefined,
	});
});

test("applyConfig installs the host's keybinding overrides, an older host's absence as none", () => {
	const keybindings = { "search.open": ["Mod+Alt+KeyS"], "tab.close": [] };
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, keybindings });
	expect(useAppStore.getState().keybindingOverrides).toEqual(keybindings);

	const { keybindings: _absent, ...older } = DEFAULT_CONFIG;
	useAppStore.getState().applyConfig(older as AppConfig);
	expect(useAppStore.getState().keybindingOverrides).toEqual({});

	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		keybindings: ["Mod+KeyK"],
	} as unknown as AppConfig);
	expect(useAppStore.getState().keybindingOverrides).toEqual({});
});

test("applyConfig installs the terminal's own font size, an older host's absence as following the code size", () => {
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, codeFontSize: 15, terminalFontSize: 18 });
	expect(useAppStore.getState()).toMatchObject({ codeFontSize: 15, terminalFontSize: 18 });

	useAppStore
		.getState()
		.applyConfig({ ...DEFAULT_CONFIG, codeFontSize: 16, terminalFontSize: null });
	expect(useAppStore.getState()).toMatchObject({ codeFontSize: 16, terminalFontSize: null });

	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, terminalFontSize: 18 });
	const { terminalFontSize: _absent, ...older } = { ...DEFAULT_CONFIG, codeFontSize: 15 };
	useAppStore.getState().applyConfig(older as AppConfig);
	expect(useAppStore.getState()).toMatchObject({ codeFontSize: 15, terminalFontSize: null });

	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		terminalFontSize: 40,
	} as unknown as AppConfig);
	expect(useAppStore.getState().terminalFontSize).toBeNull();
});

test("applyConfig projects and validates the Windows terminal shell", () => {
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		terminalWindowsShell: "cmd",
	});
	expect(useAppStore.getState()).toHaveProperty("terminalWindowsShell", "cmd");

	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		terminalWindowsShell: "future-shell",
	} as unknown as AppConfig);
	expect(useAppStore.getState()).toHaveProperty(
		"terminalWindowsShell",
		DEFAULT_CONFIG.terminalWindowsShell,
	);
});

test("applyConfig projects the composer growth limit", () => {
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		composerGrowthLimit: "roomy",
	});
	expect(useAppStore.getState()).toHaveProperty("composerGrowthLimit", "roomy");
});

test("applyConfig projects the question panel height and defaults an invalid one", () => {
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, questionPanelHeight: 85 });
	expect(useAppStore.getState().questionPanelHeight).toBe(85);

	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, questionPanelHeight: 20 });
	expect(useAppStore.getState().questionPanelHeight).toBe(DEFAULT_CONFIG.questionPanelHeight);
});

test("applyConfig projects synchronized chat and file line-width settings", () => {
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		chatLineWidth: 84,
		fileLineWidth: 156,
		chatLineWidthBounded: false,
		fileLineWidthBounded: true,
	});
	expect(useAppStore.getState()).toMatchObject({
		chatLineWidth: 84,
		fileLineWidth: 156,
		chatLineWidthBounded: false,
		fileLineWidthBounded: true,
	});
});

test("applyConfig defaults absent or malformed line-width fields independently", () => {
	const config = {
		...DEFAULT_CONFIG,
		chatLineWidth: 999,
		fileLineWidth: 160,
		fileLineWidthBounded: false,
	};
	Reflect.set(config, "chatLineWidthBounded", "yes");
	useAppStore.getState().applyConfig(config);
	expect(useAppStore.getState()).toMatchObject({
		chatLineWidth: 80,
		fileLineWidth: 160,
		chatLineWidthBounded: true,
		fileLineWidthBounded: false,
	});
});

test("applyConfig projects the voice input switch and reads an absent one as on", () => {
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, voiceInputEnabled: false });
	expect(useAppStore.getState().voiceInputEnabled).toBe(false);
	const older = { ...DEFAULT_CONFIG };
	Reflect.deleteProperty(older, "voiceInputEnabled");
	useAppStore.getState().applyConfig(older);
	expect(useAppStore.getState().voiceInputEnabled).toBe(true);
});

test("applyConfig projects the host-wide subagent default", () => {
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		subagentsEnabled: false,
	});
	expect(useAppStore.getState()).toHaveProperty("subagentsEnabled", false);
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		subagentsEnabled: true,
	});
	expect(useAppStore.getState()).toHaveProperty("subagentsEnabled", true);
});

test("applyConfig projects the per-chat subagent limit and rejects a malformed one", () => {
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, subagentMaxConcurrent: 9 });
	expect(useAppStore.getState()).toHaveProperty("subagentMaxConcurrent", 9);
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, subagentMaxConcurrent: 99 });
	expect(useAppStore.getState()).toHaveProperty("subagentMaxConcurrent", 4);
});

test("applyConfig projects disabled extensions and an older host's missing list as none", () => {
	useAppStore.getState().applyConfig({ ...DEFAULT_CONFIG, disabledExtensions: ["visualize"] });
	expect(useAppStore.getState().disabledExtensions).toEqual(["visualize"]);
	const { disabledExtensions: _omitted, ...olderHost } = DEFAULT_CONFIG;
	useAppStore.getState().applyConfig(olderHost as typeof DEFAULT_CONFIG);
	expect(useAppStore.getState().disabledExtensions).toEqual([]);
});

test("applyConfig projects JetBrains quota display and cadence", () => {
	expect(useAppStore.getState()).toMatchObject({
		jbcentralQuotaEnabled: true,
		jbcentralQuotaRefreshSeconds: 30,
	});
	useAppStore.getState().applyConfig({
		...DEFAULT_CONFIG,
		jbcentralQuotaEnabled: false,
		jbcentralQuotaRefreshSeconds: 1,
	});
	expect(useAppStore.getState()).toMatchObject({
		jbcentralQuotaEnabled: false,
		jbcentralQuotaRefreshSeconds: 1,
	});
});

test("chat presentation preferences are client-local and cannot be overwritten by host config", () => {
	useAppStore.getState().setChatMessageOrder("newest-first");
	const legacyConfig = {
		...DEFAULT_CONFIG,
		chatMessageOrder: "oldest-first",
	};
	useAppStore.getState().applyConfig(legacyConfig);
	expect(useAppStore.getState().chatMessageOrder).toBe("newest-first");
});

test("changes tabs: one per scope, preview-eligible, and review progress survives a re-open", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	expect(s().changesView).toBe("tree");
	expect(s().changesLayout).toBe("stacked");
	const tab = {
		kind: "changes" as const,
		id: "ws1:changes:branch",
		workspaceId: "ws1",
		name: "Changes",
		scope: { kind: "branch" } as const,
		viewed: [],
		activePath: null,
		collapsed: {},
		reveal: null,
		sections: {},
		kept: {},
	};
	s().openTab(tab, "preview");
	expect(s().previewTabByWorkspace.ws1).toBe(tab.id);
	expect(s().activeTabByWorkspace.ws1).toBe(tab.id);

	s().setChangesTabViewed("ws1", tab.id, "src/a.ts", true);
	// the first piece of review progress keeps the tab: a later single-click preview must not evict it
	expect(s().previewTabByWorkspace.ws1).toBeUndefined();
	expect(s().layoutIntents.at(-1)).toMatchObject({
		kind: "select",
		tabId: tab.id,
		keep: true,
		focus: false,
	});
	s().setChangesTabViewed("ws1", tab.id, "src/a.ts", true);
	s().setChangesTabViewed("ws1", tab.id, "src/b.ts", true);
	s().setChangesTabViewed("ws1", tab.id, "src/b.ts", false);
	s().setChangesTabActivePath("ws1", tab.id, "src/a.ts");
	s().setChangesTabCollapsed("ws1", tab.id, { "bun.lock": false, "src/a.ts": true });
	s().setChangesTabCollapsed("ws1", tab.id, { "src/a.ts": null });
	s().requestChangesTabReveal("ws1", tab.id, "src/b.ts");
	s().requestChangesTabReveal("ws1", tab.id, "src/b.ts");
	s().setChangesTabSectionRenderer("ws1", tab.id, "README.md", "thinkrail/markdown");
	s().setChangesTabSectionViewState("ws1", tab.id, "README.md", { scrollTop: 7 });
	s().setChangesTabView("ws1", tab.id, "inline");
	s().setChangesTabIgnoreWhitespace("ws1", tab.id, true);
	s().setChangesTabHunkKept("ws1", tab.id, "src/a.ts", "h1", true, ["h1", "h2"]);
	s().setChangesTabHunkKept("ws1", tab.id, "src/a.ts", "h2", true, ["h1", "h2"]);
	s().setChangesTabHunkKept("ws1", tab.id, "src/a.ts", "h1", false, ["h1", "h2"]);
	s().setChangesTabHunkKept("ws1", tab.id, "src/a.ts", "h1", false, ["h1", "h2"]);

	const after = s().tabsByWorkspace.ws1?.[0];
	if (after?.kind !== "changes") throw new Error("expected a changes tab");
	expect(after.viewed).toEqual(["src/a.ts"]);
	expect(after.activePath).toBe("src/a.ts");
	expect(after.collapsed).toEqual({ "bun.lock": false });
	expect(after.reveal).toEqual({ path: "src/b.ts", tick: 2 });
	expect(after.sections["README.md"]).toEqual({
		rendererId: "thinkrail/markdown",
		viewState: { scrollTop: 7 },
	});
	// a renderer switch drops the view state saved for the previous renderer, like setTabRenderer
	s().setChangesTabSectionRenderer("ws1", tab.id, "README.md", "thinkrail/code");
	const switched = s().tabsByWorkspace.ws1?.[0];
	expect(switched?.kind === "changes" && switched.sections["README.md"]).toEqual({
		rendererId: "thinkrail/code",
	});
	expect(after.view).toBe("inline");
	expect(after.ignoreWhitespace).toBe(true);
	expect(after.kept).toEqual({ "src/a.ts": ["h2"] });

	s().consumeChangesTabReveal("ws1", tab.id, null);
	const cleared = s().tabsByWorkspace.ws1?.[0];
	expect(cleared?.kind === "changes" && cleared.reveal).toBeNull();

	s().openTab(cleared as typeof tab, "keep");
	expect(s().tabsByWorkspace.ws1).toHaveLength(1);
	expect(s().previewTabByWorkspace.ws1).toBeUndefined();
	const kept = s().tabsByWorkspace.ws1?.[0];
	expect(kept?.kind === "changes" && kept.viewed).toEqual(["src/a.ts"]);

	// a different scope is a different tab
	s().openTab({ ...tab, id: "ws1:changes:uncommitted", scope: { kind: "uncommitted" } }, "preview");
	expect(s().tabsByWorkspace.ws1).toHaveLength(2);
	// actions against a foreign workspace or an unknown id are no-ops
	const before = s().tabsByWorkspace;
	s().setChangesTabViewed("ws2", tab.id, "x", true);
	s().setChangesTabActivePath("ws1", "missing", "x");
	expect(s().tabsByWorkspace).toBe(before);
});

test("consuming a changes-tab reveal lands active path, expansion and focus in one write", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const tab = {
		kind: "changes" as const,
		id: "ws1:changes:branch",
		workspaceId: "ws1",
		name: "Changes",
		scope: { kind: "branch" } as const,
		viewed: [],
		activePath: null,
		collapsed: { "src/a.ts": true },
		reveal: null,
		sections: {},
		kept: {},
	};
	s().openTab(tab, "keep");
	s().requestChangesTabReveal("ws1", tab.id, "src/a.ts", "c1");
	let writes = 0;
	const unsubscribe = useAppStore.subscribe(() => {
		writes += 1;
	});
	s().consumeChangesTabReveal("ws1", tab.id, { path: "src/a.ts", commentId: "c1" });
	unsubscribe();
	expect(writes).toBe(1);
	const after = s().tabsByWorkspace.ws1?.[0];
	expect(after).toMatchObject({
		activePath: "src/a.ts",
		collapsed: { "src/a.ts": false },
		reveal: null,
	});
	expect(s().reviewFocusRequest).toEqual({
		workspaceId: "ws1",
		commentId: "c1",
		surface: { kind: "diff", scope: { kind: "branch" } },
		moveFocus: false,
	});
	s().requestChangesTabReveal("ws1", tab.id, "src/a.ts", "c1");
	s().consumeChangesTabReveal("ws1", tab.id, {
		path: "src/a.ts",
		commentId: "c1",
		moveFocus: true,
	});
	expect(s().reviewFocusRequest?.moveFocus).toBe(true);

	s().setChangesTabSectionViewState("ws1", tab.id, "src/a.ts", { scrollTop: 3 });
	const saved = s().tabsByWorkspace;
	s().setChangesTabSectionViewState("ws1", tab.id, "src/a.ts", { scrollTop: 3 });
	expect(s().tabsByWorkspace).toBe(saved);
});

test("diff tabs: openTab dedupes by id + activates; renderer, view state, and contents update in place", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const tab = {
		kind: "diff" as const,
		id: "ws1:diff:branch:src/a.ts",
		workspaceId: "ws1",
		name: "a.ts",
		path: "src/a.ts",
		scope: { kind: "branch" } as const,
		original: "old",
		modified: "new",
		loadedTick: 1,
		loadedTarget: "main",
	};
	s().openTab(tab, "keep");
	s().openTab(tab, "keep");
	expect(s().tabsByWorkspace.ws1).toHaveLength(1);
	expect(s().activeTabByWorkspace.ws1).toBe(tab.id);

	s().setDiffTabView(tab.id, "inline");
	s().setTabViewState("ws1", tab.id, { scrollTop: 1 });
	s().setTabRenderer("ws1", tab.id, "thinkrail/code");
	expect(s().tabsByWorkspace.ws1?.[0]).not.toHaveProperty("viewState");
	s().setTabViewState("ws1", tab.id, { scrollTop: 42 });
	const afterView = s().tabsByWorkspace.ws1?.[0];
	expect(afterView?.kind === "diff" && afterView.view).toBe("inline");
	expect(afterView?.kind === "diff" && afterView.rendererId).toBe("thinkrail/code");
	expect(afterView?.kind === "diff" && afterView.viewState).toEqual({ scrollTop: 42 });

	s().setDiffTabIgnoreWhitespace(tab.id, true);
	const afterWs = s().tabsByWorkspace.ws1?.[0];
	expect(afterWs?.kind === "diff" && !isFileComparison(afterWs) && afterWs.ignoreWhitespace).toBe(
		true,
	);

	const meta = {
		original: { hash: "old-hash", byteLength: 4, text: true },
		modified: { hash: "new-hash", byteLength: 4, text: true },
	};
	s().updateDiffTabContent(
		"ws1",
		tab.id,
		"old2",
		"new2",
		meta,
		"original-oid",
		5,
		"origin/release",
	);
	const updated = s().tabsByWorkspace.ws1?.[0];
	expect(updated?.kind).toBe("diff");
	if (updated?.kind === "diff" && !isFileComparison(updated)) {
		expect(updated.original).toBe("old2");
		expect(updated.modified).toBe("new2");
		expect(updated.meta).toEqual(meta);
		expect(updated.originalOid).toBe("original-oid");
		expect(updated.loadedTick).toBe(5);
		expect(updated.loadedTarget).toBe("origin/release");
	}
});

test("live content updates are scoped when two workspaces reuse an opaque cache id", () => {
	useAppStore.setState({
		tabsByWorkspace: {
			ws1: [
				{
					kind: "file",
					id: "legacy-placement",
					workspaceId: "ws1",
					name: "one",
					path: "one",
					content: "one",
				},
			],
			ws2: [
				{
					kind: "file",
					id: "legacy-placement",
					workspaceId: "ws2",
					name: "two",
					path: "two",
					content: "two",
				},
			],
		},
	});
	useAppStore.getState().updateFileTabContent("ws2", "legacy-placement", "fresh", undefined, 4);
	useAppStore.setState({ activeWorkspaceId: "ws2" });
	useAppStore.getState().setTabRenderer("ws2", "legacy-placement", "thinkrail/code");
	useAppStore.getState().setTabViewState("ws2", "legacy-placement", { scrollTop: 7 });
	const untouched = useAppStore.getState().tabsByWorkspace.ws1?.[0];
	expect(untouched?.kind === "file" && untouched.content).toBe("one");
	const updated = useAppStore.getState().tabsByWorkspace.ws2?.[0];
	expect(updated?.kind === "file" && updated.content).toBe("fresh");
	expect(updated?.kind === "file" && updated.rendererId).toBe("thinkrail/code");
	expect(updated?.kind === "file" && updated.viewState).toEqual({ scrollTop: 7 });
});

test("resource renderer state persists to its owning workspace after the active workspace switches", () => {
	const fileTab = (workspaceId: string, content: string): FileTab => ({
		kind: "file",
		id: "shared-placement",
		workspaceId,
		name: `${workspaceId}.txt`,
		path: `${workspaceId}.txt`,
		content,
	});
	useAppStore.setState({
		activeWorkspaceId: "ws1",
		tabsByWorkspace: {
			ws1: [fileTab("ws1", "one")],
			ws2: [fileTab("ws2", "two")],
		},
	});
	const { setTabRenderer, setTabViewState } = useAppStore.getState();

	useAppStore.setState({ activeWorkspaceId: "ws2" });
	setTabRenderer("ws1", "shared-placement", "thinkrail/code");
	setTabViewState("ws1", "shared-placement", { scrollTop: 37 });

	expect(useAppStore.getState().tabsByWorkspace.ws1?.[0]).toMatchObject({
		rendererId: "thinkrail/code",
		viewState: { scrollTop: 37 },
	});
	expect(useAppStore.getState().tabsByWorkspace.ws2?.[0]).not.toHaveProperty("rendererId");
	expect(useAppStore.getState().tabsByWorkspace.ws2?.[0]).not.toHaveProperty("viewState");
});

test("the diff scope is per workspace, defaults to the branch, and is dropped with the workspace", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({
		workspaces: {
			p1: [
				{
					id: "ws1",
					projectId: "p1",
					name: "ws1",
					branch: "b",
					worktreePath: "/wt",
					baseBranch: "main",
				},
			],
		},
		activeWorkspaceId: "ws1",
		selectedProjectId: "p1",
	});
	expect(selectDiffScope(s(), "ws1")).toBe(selectDiffScope(s(), "ws2"));
	expect(selectDiffScope(s(), "ws1")).toEqual({ kind: "branch" });

	s().setDiffScope("ws1", { kind: "commit", sha: "abc123" });
	expect(selectDiffScope(s(), "ws1")).toEqual({ kind: "commit", sha: "abc123" });
	expect(selectDiffScope(s(), "ws2")).toEqual({ kind: "branch" });

	s().applyWorkspaceRemoved("p1", "ws1");
	expect(s().diffScopeByWorkspace.ws1).toBeUndefined();
});

const skillFs = (
	workspaceId: string,
	paths: string[],
	skillChange: WorkspaceSkillChange = "detected",
	truncated = false,
): WorkspaceFsChangedPayload => ({ workspaceId, paths, truncated, skillChange });
const isStale = (workspaceId: string, sessionId: string) =>
	selectSkillsStale(useAppStore.getState(), workspaceId, sessionId);

test("skills badge: a skill-dir change flags the loaded session; reload clears it for good", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");
	expect(isStale("ws1", "a")).toBe(false);

	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	expect(isStale("ws1", "a")).toBe(true);

	expect(isStale("ws1", "a")).toBe(true);

	s().markSkillsSynced("a", selectWorkspaceTick(s(), "ws1"));
	expect(isStale("ws1", "a")).toBe(false);

	s().noteFsChanged(skillFs("ws1", ["src/app.ts"], "none"));
	s().noteFsChanged(skillFs("ws1", ["README.md"], "none"));
	expect(isStale("ws1", "a")).toBe(false);
});

test("skills badge: the skill-change tick is accumulated, so a later non-skill batch can't lose it", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");

	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	s().noteFsChanged(skillFs("ws1", ["src/app.ts"], "none"));
	expect(isStale("ws1", "a")).toBe(true);
});

test("skills badge: a pathless skill-neutral repo-metadata nudge refreshes without staling", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");
	s().noteFsChanged(skillFs("ws1", [], "none"));
	expect(selectWorkspaceTick(s(), "ws1")).toBe(1);
	expect(isStale("ws1", "a")).toBe(false);
});

test("skills badge: generic path overflow is neutral, but detected and unknown skill impact flags", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");

	s().noteFsChanged(skillFs("ws1", ["dist/chunk.js"], "none", true));
	expect(selectWorkspaceTick(s(), "ws1")).toBe(1);
	expect(isStale("ws1", "a")).toBe(false);

	s().noteFsChanged(skillFs("ws1", ["dist/chunk.js"], "detected", true));
	expect(isStale("ws1", "a")).toBe(true);
	s().markSkillsSynced("a", selectWorkspaceTick(s(), "ws1"));

	s().noteFsChanged(skillFs("ws1", [], "unknown", true));
	expect(isStale("ws1", "a")).toBe(true);
});

test("skills badge: non-skill overflow during session creation does not open the new chat stale", () => {
	const s = () => useAppStore.getState();
	s().noteFsChanged(skillFs("ws1", [], "unknown", true));
	const baseline = selectWorkspaceTick(s(), "ws1");
	s().noteFsChanged(skillFs("ws1", ["dist/chunk.js"], "none", true));
	s().openChatSession("ws1", "new", null, "medium", baseline);
	expect(isStale("ws1", "new")).toBe(false);
});

test("skills badge: per session — a chat opened after the change isn't flagged; reload clears only its own", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");

	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	s().openChatSession("ws1", "b", null, "medium");
	expect(isStale("ws1", "a")).toBe(true);
	expect(isStale("ws1", "b")).toBe(false);

	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	expect(isStale("ws1", "a")).toBe(true);
	expect(isStale("ws1", "b")).toBe(true);

	s().markSkillsSynced("b", selectWorkspaceTick(s(), "ws1"));
	expect(isStale("ws1", "a")).toBe(true);
	expect(isStale("ws1", "b")).toBe(false);
});

test("skills badge: a skill change mid-reload stays flagged (baseline is captured at reload start)", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");
	const reloadBaseline = selectWorkspaceTick(s(), "ws1");
	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	s().markSkillsSynced("a", reloadBaseline);
	expect(isStale("ws1", "a")).toBe(true);
});

test("skills badge: closing a chat runtime drops its sync baseline (no leak)", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");
	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));
	s().markSkillsSynced("a", selectWorkspaceTick(s(), "ws1"));
	expect(s().skillsSyncedTickBySession.a).toBeDefined();

	s().closeChatRuntime("a");
	expect(s().skillsSyncedTickBySession.a).toBeUndefined();
});

test("skills badge: markSkillsSynced is monotonic and ignores a disposed session", () => {
	const s = () => useAppStore.getState();
	s().openChatSession("ws1", "a", null, "medium");

	s().markSkillsSynced("a", 5);
	s().markSkillsSynced("a", 2);
	expect(s().skillsSyncedTickBySession.a).toBe(5);

	s().closeChatRuntime("a");
	s().markSkillsSynced("a", 9);
	expect(s().skillsSyncedTickBySession.a).toBeUndefined();
});

const summaryFor = (sessionId: string, live: boolean): SessionSummary => ({
	sessionId,
	workspaceId: "ws1",
	title: "Chat",
	model: null,
	thinkingLevel: "medium",
	isStreaming: false,
	messageCount: 0,
	updatedAt: 0,
	live,
});

test("skills badge: a LIVE restore stays conservatively stale; a disk attach anchors to its load tick", () => {
	const s = () => useAppStore.getState();
	s().noteFsChanged(skillFs("ws1", [".claude/skills/foo/SKILL.md"]));

	s().hydrateSession(summaryFor("live1", true), emptyHydration());
	expect(isStale("ws1", "live1")).toBe(true);

	s().hydrateSession(
		summaryFor("disk1", false),
		emptyHydration(),
		false,
		selectWorkspaceTick(s(), "ws1"),
	);
	expect(isStale("ws1", "disk1")).toBe(false);
});

test("explicitly passive hydration never becomes navigation just because the cache has no active tab", () => {
	const store = useAppStore.getState();
	store.hydrateSession(summaryFor("passive", true), emptyHydration(), false, undefined, {
		activate: false,
	});
	expect(useAppStore.getState().activeTabByWorkspace.ws1).toBeUndefined();
	expect(useAppStore.getState().navTickByWorkspace.ws1).toBeUndefined();
});

function fileTab(workspaceId: string, name: string): FileTab {
	return { kind: "file", id: `${workspaceId}:${name}`, workspaceId, name, path: name, content: "" };
}

test("a preview open replaces the previous preview tab at its index (the strip never reshuffles)", () => {
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "keep");
	store.openTab(fileTab("ws1", "b.ts"), "preview");
	store.openTab(fileTab("ws1", "c.ts"), "keep");

	store.openTab(fileTab("ws1", "d.ts"), "preview");

	const s = useAppStore.getState();
	expect((s.tabsByWorkspace.ws1 ?? []).map((t) => t.name)).toEqual(["a.ts", "d.ts", "c.ts"]);
	expect(s.previewTabByWorkspace.ws1).toBe("ws1:d.ts");
	expect(s.activeTabByWorkspace.ws1).toBe("ws1:d.ts");
});

test("hydrated per-group previews never evict one another from the render cache", () => {
	const document: WorkspaceLayoutDocument = {
		version: 2,
		center: { kind: "group", id: "center-a", tabs: [] },
		left: { visible: false, width: 0.18, groups: [] },
		right: { visible: false, width: 0.28, groups: [] },
		bottom: emptyBottomRegion(),
		toolRestoreTargets: {},
	};
	useAppStore.setState({ layoutDocumentsByWorkspace: { ws1: document } });
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "preview");
	store.openTab(fileTab("ws1", "b.ts"), "preview");

	expect((useAppStore.getState().tabsByWorkspace.ws1 ?? []).map((tab) => tab.name)).toEqual([
		"a.ts",
		"b.ts",
	]);
});

test("a preview open of an already-kept tab focuses it without demoting it or moving the slot", () => {
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "keep");
	store.openTab(fileTab("ws1", "b.ts"), "preview");

	store.openTab(fileTab("ws1", "a.ts"), "preview");

	const s = useAppStore.getState();
	expect(s.activeTabByWorkspace.ws1).toBe("ws1:a.ts");
	expect(s.previewTabByWorkspace.ws1).toBe("ws1:b.ts");
	expect(s.tabsByWorkspace.ws1).toHaveLength(2);
});

test("keep releases the slot — through openTab, through setActiveTab, and through closeTab", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const store = useAppStore.getState();

	store.openTab(fileTab("ws1", "a.ts"), "preview");
	store.setActiveTab("ws1:a.ts", "keep");
	expect(useAppStore.getState().previewTabByWorkspace.ws1).toBeUndefined();

	store.openTab(fileTab("ws1", "b.ts"), "preview");
	store.openTab(fileTab("ws1", "b.ts"), "keep");
	expect(useAppStore.getState().previewTabByWorkspace.ws1).toBeUndefined();

	store.openTab(fileTab("ws1", "c.ts"), "preview");
	store.closeTab("ws1:c.ts");
	expect(useAppStore.getState().previewTabByWorkspace.ws1).toBeUndefined();
});

test("promotion is one-way: neither a plain activation nor a keep elsewhere demotes a tab", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "keep");
	store.openTab(fileTab("ws1", "b.ts"), "preview");

	store.setActiveTab("ws1:a.ts");
	expect(useAppStore.getState().previewTabByWorkspace.ws1).toBe("ws1:b.ts");

	store.setActiveTab("ws1:a.ts", "keep");
	expect(useAppStore.getState().previewTabByWorkspace.ws1).toBe("ws1:b.ts");
});

test("the slot is per workspace — clearWorkspaceTabs releases only its own", () => {
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "preview");
	store.openTab(fileTab("ws2", "b.ts"), "preview");

	store.clearWorkspaceTabs("ws1");

	const s = useAppStore.getState();
	expect(s.previewTabByWorkspace.ws1).toBeUndefined();
	expect(s.previewTabByWorkspace.ws2).toBe("ws2:b.ts");
});

test("chat, document, and plan tabs never enter the preview slot", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "preview");

	store.openChatSession("ws1", "s1", null, "medium");
	store.openDoc({
		kind: "doc",
		id: "ws1:plan",
		workspaceId: "ws1",
		name: "Plan",
		content: "# plan",
		docPath: "plan.md",
		sourceId: "s1",
	});
	store.openTab(
		{
			kind: "chat",
			id: "direct-chat",
			workspaceId: "ws1",
			name: "Direct chat",
			sessionId: "s2",
		},
		"preview",
	);
	store.openDoc({
		kind: "plan",
		id: "ws1:live-plan",
		workspaceId: "ws1",
		name: "Live plan",
		sessionId: "s3",
	});

	const s = useAppStore.getState();
	expect(s.previewTabByWorkspace.ws1).toBe("ws1:a.ts");
	expect(s.tabsByWorkspace.ws1).toHaveLength(5);
	expect(s.layoutIntents.at(-1)).toMatchObject({ kind: "open", intent: "keep" });
});

test("an extension panel tab is a session-less keep, one per extension, panel and params", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "preview");
	const panel = (id: string, params: Record<string, string>): ExtensionTab => ({
		kind: "extension",
		id,
		workspaceId: "ws1",
		name: "",
		extension: "insights",
		panel: "sessions",
		titleKey: "common.retry",
		params,
	});

	store.openDoc(panel("first", { a: "1", b: "2" }));
	store.openDoc(panel("second", { b: "2", a: "1" }));
	store.openDoc(panel("third", { a: "other" }));

	const s = useAppStore.getState();
	expect(s.tabsByWorkspace.ws1?.map((tab) => tab.id)).toEqual(["ws1:a.ts", "first", "third"]);
	expect(s.previewTabByWorkspace.ws1).toBe("ws1:a.ts");
	expect(s.activeTabByWorkspace.ws1).toBe("third");
	expect(s.layoutIntents.at(-2)).toMatchObject({
		kind: "open",
		intent: "keep",
		tab: { id: "first", params: { b: "2", a: "1" } },
	});
	expect(editorSessionId(panel("first", {}))).toBeNull();
});

test("a keep on an already-open tab releases ITS workspace's slot, never the active one's", () => {
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "preview");
	store.openTab(fileTab("ws2", "b.ts"), "preview");
	useAppStore.setState({ activeWorkspaceId: "ws2" });

	store.openTab(fileTab("ws1", "a.ts"), "keep");

	const s = useAppStore.getState();
	expect(s.previewTabByWorkspace.ws1).toBeUndefined();
	expect(s.previewTabByWorkspace.ws2).toBe("ws2:b.ts");
	expect(s.activeTabByWorkspace.ws1).toBe("ws1:a.ts");
	expect(s.activeTabByWorkspace.ws2).toBe("ws2:b.ts");
});

test("every center navigation bumps the workspace's nav tick, and none of them bypass it", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const tick = () => useAppStore.getState().navTickByWorkspace.ws1 ?? 0;
	const missed: string[] = [];
	const bumps = (label: string, act: () => void) => {
		const before = tick();
		act();
		if (tick() <= before) missed.push(label);
	};

	const s = () => useAppStore.getState();
	const beforeOpen = tick();
	s().openTab(fileTab("ws1", "a.ts"), "preview");
	s().openTab(fileTab("ws1", "a.ts"), "keep");
	expect(tick()).toBe(beforeOpen);

	bumps("setActiveTab", () => s().setActiveTab("ws1:a.ts"));
	bumps("openDoc", () =>
		s().openDoc({
			kind: "doc",
			id: "ws1:plan",
			workspaceId: "ws1",
			name: "Plan",
			content: "# p",
			docPath: "plan.md",
			sourceId: "s1",
		}),
	);
	bumps("openChatSession", () => s().openChatSession("ws1", "sess", null, "medium"));
	bumps("closeChatToHistory", () => s().closeChatToHistory("sess"));
	bumps("reopenChat", () => s().reopenChat("ws1", "sess"));
	s().setActiveTab("ws1:a.ts");
	bumps("closeTab", () => s().closeTab("ws1:a.ts"));
	bumps("noteNavigation", () => s().noteNavigation("ws1"));
	bumps("requestHistoryOpen", () =>
		s().requestHistoryOpen({ sessionId: "sess", workspaceId: "ws1", tabId: "ws1:sess" }),
	);
	expect(s().layoutIntents.at(-1)).toMatchObject({ kind: "select", focus: false });
	expect(missed).toEqual([]);

	useAppStore.setState({ activeTabByWorkspace: { ws1: "ws1:sess" } });
	const before = tick();
	s().hydrateSession(
		{
			sessionId: "bg",
			workspaceId: "ws1",
			title: "bg",
			createdAt: 0,
			updatedAt: 0,
			live: true,
		} as unknown as SessionSummary,
		emptyHydration(),
	);
	expect(tick()).toBe(before);

	expect(useAppStore.getState().navTickByWorkspace.ws2).toBeUndefined();
	s().clearWorkspaceTabs("ws1");
	expect(useAppStore.getState().navTickByWorkspace.ws1).toBeUndefined();
});

test("history selection resolves a cache alias to its stable shared placement id", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "history-alias", null, "medium");
	const cache = useAppStore
		.getState()
		.tabsByWorkspace.ws1?.find((tab) => tab.kind === "chat" && tab.sessionId === "history-alias");
	if (!cache) throw new Error("missing history cache fixture");
	useAppStore.setState({
		layoutIntents: [],
		layoutDocumentsByWorkspace: {
			ws1: {
				version: 2,
				center: {
					kind: "group",
					id: "history-group",
					tabs: [
						{
							kind: "chat",
							id: "legacy-history-placement",
							name: "History",
							sessionId: "history-alias",
						},
					],
				},
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: emptyBottomRegion(),
				toolRestoreTargets: {},
			},
		},
		layoutAttentionByWorkspace: {
			ws1: {
				selectedByGroup: { "history-group": "legacy-history-placement" },
				lastFocusedCenterGroupId: "history-group",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { "history-group": 0 },
			},
		},
	});
	store.requestHistoryOpen({
		workspaceId: "ws1",
		sessionId: "history-alias",
		tabId: cache.id,
	});
	expect(useAppStore.getState().layoutIntents.at(-1)).toMatchObject({
		kind: "select",
		tabId: "legacy-history-placement",
		resource: { kind: "chat", sessionId: "history-alias" },
		focus: false,
	});
});

test("history selection never uses a colliding cache id as shared placement identity", () => {
	const store = useAppStore.getState();
	store.openChatSession("ws1", "history-collision", null, "medium");
	const chat = useAppStore
		.getState()
		.tabsByWorkspace.ws1?.find(
			(tab) => tab.kind === "chat" && tab.sessionId === "history-collision",
		);
	if (!chat) throw new Error("missing colliding history cache fixture");
	const collidingId = "opaque-collision";
	useAppStore.setState({
		layoutIntents: [],
		tabsByWorkspace: { ws1: [{ ...chat, id: collidingId }] },
		layoutDocumentsByWorkspace: {
			ws1: {
				version: 2,
				center: {
					kind: "split",
					id: "history-split",
					direction: "horizontal",
					weights: [0.5, 0.5],
					children: [
						{ kind: "group", id: "history-origin", tabs: [] },
						{
							kind: "group",
							id: "history-collision-group",
							tabs: [{ kind: "file", id: collidingId, name: "other.ts", path: "other.ts" }],
						},
					],
				},
				left: { visible: false, width: 0.2, groups: [] },
				right: { visible: false, width: 0.2, groups: [] },
				bottom: emptyBottomRegion(),
				toolRestoreTargets: {},
			},
		},
		layoutAttentionByWorkspace: {
			ws1: {
				selectedByGroup: { "history-collision-group": collidingId },
				lastFocusedCenterGroupId: "history-origin",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { "history-origin": 0, "history-collision-group": 0 },
			},
		},
	});
	store.requestHistoryOpen({
		workspaceId: "ws1",
		sessionId: "history-collision",
		tabId: collidingId,
	});
	const state = useAppStore.getState();
	expect(state.layoutIntents.at(-1)).toMatchObject({
		kind: "select",
		resource: { kind: "chat", sessionId: "history-collision" },
		navigation: { groupId: "history-origin", clock: 1 },
	});
	expect(state.layoutAttentionByWorkspace.ws1?.lastFocusedCenterGroupId).toBe("history-origin");
	expect(state.layoutAttentionByWorkspace.ws1?.navigationClockByGroup["history-origin"]).toBe(1);
	expect(
		state.layoutAttentionByWorkspace.ws1?.navigationClockByGroup["history-collision-group"],
	).toBe(0);
});

test("an accepted background close removes the cache from its captured workspace", () => {
	const store = useAppStore.getState();
	store.openTab(fileTab("ws1", "a.ts"), "keep");
	useAppStore.setState({ activeWorkspaceId: "ws2" });
	store.closeTab("ws1:a.ts", false, false, "ws1");
	expect(useAppStore.getState().tabsByWorkspace.ws1).toEqual([]);
	expect(useAppStore.getState().tabsByWorkspace.ws2).toBeUndefined();
});

test("a close that moves no focus is not a navigation — it can't discard a browse in flight", () => {
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	const s = () => useAppStore.getState();
	const tick = () => s().navTickByWorkspace.ws1 ?? 0;

	s().openTab(fileTab("ws1", "a.ts"), "keep");
	s().openTab(fileTab("ws1", "b.ts"), "keep");
	s().openChatSession("ws1", "sess", null, "medium");
	s().setActiveTab("ws1:b.ts");
	const before = tick();

	s().closeTab("ws1:a.ts");
	expect(tick()).toBe(before);
	expect(s().activeTabByWorkspace.ws1).toBe("ws1:b.ts");

	s().closeChatToHistory("sess");
	expect(tick()).toBe(before);
	expect(s().activeTabByWorkspace.ws1).toBe("ws1:b.ts");

	s().closeTab("ws1:b.ts");
	expect(tick()).toBeGreaterThan(before);
});

test("terminal creation can capture a center-group destination without creating a second authority", () => {
	useAppStore.setState({
		layoutAttentionByWorkspace: {
			w1: {
				selectedByGroup: {},
				lastFocusedCenterGroupId: "center-a",
				lastFocusedSideGroupId: {},
				navigationClockByGroup: { "center-a": 1, "center-b": 3 },
			},
		},
	});
	useAppStore.getState().addTerminal("w1", undefined, "center-b");
	const state = useAppStore.getState();
	expect(state.terminalsByWorkspace.w1).toHaveLength(1);
	expect(state.layoutIntents).toHaveLength(1);
	expect(state.layoutIntents[0]).toMatchObject({
		kind: "place-terminal",
		workspaceId: "w1",
		targetGroupId: "center-b",
	});
	expect(state.layoutAttentionByWorkspace.w1).toMatchObject({
		lastFocusedCenterGroupId: "center-b",
		navigationClockByGroup: { "center-a": 1, "center-b": 4 },
	});
	expect(state.navTickByWorkspace.w1).toBe(1);
});

test("terminal creation can target bottom without advancing center navigation", () => {
	const attention = {
		selectedByGroup: {},
		lastFocusedCenterGroupId: "center-a",
		lastFocusedSideGroupId: { bottom: "bottom-a" },
		navigationClockByGroup: { "center-a": 2 },
	};
	useAppStore.setState({ layoutAttentionByWorkspace: { w1: attention } });
	useAppStore.getState().addTerminal("w1", undefined, "bottom-b", "bottom");
	const state = useAppStore.getState();
	expect(state.layoutIntents[0]).toMatchObject({
		kind: "place-terminal",
		workspaceId: "w1",
		targetGroupId: "bottom-b",
		targetArea: "bottom",
	});
	expect(state.layoutAttentionByWorkspace.w1).toBe(attention);
	expect(state.navTickByWorkspace.w1).toBeUndefined();
});

test("the host catalog confirms a reservation while retaining its one-shot command", () => {
	useAppStore.getState().addTerminal("w1", "code .", "bottom-a", "bottom");
	const pending = useAppStore.getState().terminalsByWorkspace.w1?.[0];
	if (!pending) throw new Error("missing pending terminal");
	expect(pending.reservationPending).toBe(true);

	useAppStore
		.getState()
		.setWorkspaceTerminals("w1", [{ tabKey: pending.tabKey, title: "Host title" }]);
	expect(useAppStore.getState().terminalsByWorkspace.w1).toEqual([
		{
			tabKey: pending.tabKey,
			workspaceId: "w1",
			title: "Host title",
			initialCommand: "code .",
		},
	]);
	expect(useAppStore.getState().layoutIntents).toHaveLength(1);
});

test("hidden terminal seeding stays non-activating, idempotent, and atomically rejectable", () => {
	useAppStore
		.getState()
		.addTerminal("w1", undefined, "bottom-a", "bottom", false, "initial-terminal");
	useAppStore
		.getState()
		.addTerminal("w1", undefined, "bottom-a", "bottom", false, "initial-terminal");
	const pending = useAppStore.getState().terminalsByWorkspace.w1?.[0];
	if (!pending) throw new Error("missing pending terminal");
	expect(useAppStore.getState().terminalsByWorkspace.w1).toHaveLength(1);
	expect(useAppStore.getState().layoutIntents).toHaveLength(1);
	expect(useAppStore.getState().layoutIntents[0]).toMatchObject({
		kind: "place-terminal",
		workspaceId: "w1",
		tabKey: pending.tabKey,
		targetGroupId: "bottom-a",
		targetArea: "bottom",
		reveal: false,
	});

	useAppStore.getState().rejectTerminalReservation("w1", pending.tabKey);
	expect(useAppStore.getState().terminalsByWorkspace.w1).toEqual([]);
	expect(useAppStore.getState().layoutIntents).toEqual([]);
});

test("catalog authority falls with the list it describes — only an awaited refresh sets it", () => {
	const s = () => useAppStore.getState();
	const listed = [{ id: "opus-5", name: "opus-5", provider: "anthropic" }] as WireModel[];
	const refreshed = [{ id: "opus-6", name: "opus-6", provider: "anthropic" }] as WireModel[];

	s().setModelsForProviderVersion(s().providerVersion, listed);
	expect(s().modelsFresh).toBe(false);

	const settledVersion = s().beginModelsRefresh();
	s().finishModelsRefresh(settledVersion, { models: refreshed, complete: true });
	expect(s().models).toBe(refreshed);
	expect(s().modelsRefreshing).toBe(false);
	expect(s().modelsFresh).toBe(true);

	s().setModelsForProviderVersion(s().providerVersion, listed);
	expect(s().models).toBe(listed);
	expect(s().modelsFresh).toBe(false);

	s().finishModelsRefresh(s().providerVersion, { models: refreshed, complete: true });
	const failedVersion = s().beginModelsRefresh();
	s().finishModelsRefresh(failedVersion, null);
	expect(s().models).toBe(refreshed);
	expect(s().modelsFresh).toBe(true);
});

test("a provider invalidation rejects every stale model reply", () => {
	const s = () => useAppStore.getState();
	const listed = [
		{ id: "central-model", name: "central-model", provider: "central" },
	] as WireModel[];
	const before = s().beginModelsRefresh();
	s().finishModelsRefresh(before, { models: listed, complete: true });

	s().noteProviderChanged();
	expect(s().providerVersion).toBe(before + 1);
	expect(s().models).toEqual([]);
	expect(s().modelsFresh).toBe(false);
	expect(s().modelsRefreshing).toBe(false);

	s().setModelsForProviderVersion(before, listed);
	s().finishModelsRefresh(before, { models: listed, complete: true });
	expect(s().models).toEqual([]);
	expect(s().modelsFresh).toBe(false);
});

test("a refresh whose wait was capped installs its list but claims no authority", () => {
	const s = () => useAppStore.getState();
	const listed = [{ id: "opus-5", name: "opus-5", provider: "anthropic" }] as WireModel[];
	const unsettled = [{ id: "opus-6", name: "opus-6", provider: "anthropic" }] as WireModel[];
	const settledVersion = s().beginModelsRefresh();
	s().finishModelsRefresh(settledVersion, { models: listed, complete: true });
	expect(s().modelsFresh).toBe(true);

	const unsettledVersion = s().beginModelsRefresh();
	s().finishModelsRefresh(unsettledVersion, { models: unsettled, complete: false });
	expect(s().models).toBe(unsettled);
	expect(s().modelsRefreshing).toBe(false);
	expect(s().modelsFresh).toBe(false);
});

test("authority can be given up without replacing the list (a consumer activating)", () => {
	const s = () => useAppStore.getState();
	const refreshed = [{ id: "opus-6", name: "opus-6", provider: "anthropic" }] as WireModel[];
	const providerVersion = s().beginModelsRefresh();
	s().finishModelsRefresh(providerVersion, { models: refreshed, complete: true });
	expect(s().modelsFresh).toBe(true);

	s().dropModelsFreshness();
	expect(s().modelsFresh).toBe(false);
	expect(s().models).toBe(refreshed);
});

test("openSearch starts a fresh palette session even when the palette is already open", () => {
	useAppStore.setState({ searchOpen: false, searchSession: 0 });
	useAppStore.getState().openSearch();
	expect(useAppStore.getState()).toMatchObject({ searchOpen: true, searchSession: 1 });
	useAppStore.getState().openSearch();
	expect(useAppStore.getState()).toMatchObject({ searchOpen: true, searchSession: 2 });
	useAppStore.getState().closeSearch();
	useAppStore.getState().closeSearch();
	expect(useAppStore.getState()).toMatchObject({ searchOpen: false, searchSession: 2 });
});

test("revealFileTab stamps a reveal on the file tab, repeats through tick, and switches the renderer when asked", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	s().openTab({ ...fileTab("ws1", "src/a.ts"), rendererId: "thinkrail/markdown" }, "keep");
	s().setTabViewState("ws1", "ws1:src/a.ts", { scrollTop: 7 });

	s().revealFileTab("ws1", "src/a.ts", { line: 12, column: 3, length: 6 });
	const first = s().tabsByWorkspace.ws1?.[0];
	expect(first?.kind === "file" && first.reveal).toEqual({
		line: 12,
		column: 3,
		length: 6,
		tick: 1,
	});
	expect(first?.kind === "file" && first.rendererId).toBe("thinkrail/markdown");
	expect(first?.kind === "file" && first.viewState).toEqual({ scrollTop: 7 });

	s().revealFileTab("ws1", "src/a.ts", { line: 12 }, "thinkrail/code");
	const second = s().tabsByWorkspace.ws1?.[0];
	expect(second?.kind === "file" && second.reveal).toEqual({ line: 12, tick: 2 });
	expect(second?.kind === "file" && second.rendererId).toBe("thinkrail/code");
	expect(second).not.toHaveProperty("viewState");

	s().revealFileTab("ws1", "src/missing.ts", { line: 1 });
	expect(s().tabsByWorkspace.ws1).toHaveLength(1);
});

test("a reveal the view handled is cleared, and only for its own tick, so a remount keeps the reading position", () => {
	const s = () => useAppStore.getState();
	useAppStore.setState({ activeWorkspaceId: "ws1" });
	s().openTab(fileTab("ws1", "src/a.ts"), "keep");
	s().revealFileTab("ws1", "src/a.ts", { line: 4 });
	s().revealFileTab("ws1", "src/a.ts", { line: 9 });
	const before = s().tabsByWorkspace;
	s().clearFileTabReveal("ws1", "ws1:src/a.ts", 1);
	expect(s().tabsByWorkspace).toBe(before);
	s().clearFileTabReveal("ws1", "ws1:src/a.ts", 2);
	expect(s().tabsByWorkspace.ws1?.[0]).not.toHaveProperty("reveal");
});

test("agent availability hydrates from welcome and settings.changed, with old-host defaults", () => {
	const store = useAppStore.getState();
	store.installWelcomeSnapshot(124, [], [], {
		...DEFAULT_CONFIG,
		disabledSubagents: ["worker", "missing-role"],
	});
	expect(useAppStore.getState().disabledSubagents).toEqual(["worker", "missing-role"]);
	store.applyConfig({ ...DEFAULT_CONFIG, disabledSubagents: ["scout"] });
	expect(useAppStore.getState().disabledSubagents).toEqual(["scout"]);
	const older = { ...DEFAULT_CONFIG };
	Reflect.deleteProperty(older, "disabledSubagents");
	store.installWelcomeSnapshot(123, [], [], older);
	expect(useAppStore.getState().disabledSubagents).toEqual([]);
	store.applyConfig({ ...DEFAULT_CONFIG, disabledSubagents: ["worker"] });
	store.applyConfig(older);
	expect(useAppStore.getState().disabledSubagents).toEqual([]);
});

test("plan-summary anchors cover chat, Plan and plan export tabs but never a resource tab", () => {
	const tabs = [
		{ kind: "chat", id: "c", workspaceId: "w", name: "Chat", sessionId: "chat" },
		{
			kind: "resource",
			id: "r",
			workspaceId: "w",
			name: "",
			sessionId: "inspected",
			resource: "mcp",
			resourceId: "fixture",
		},
	] as const satisfies readonly EditorTab[];
	expect(planSummarySessionIds(tabs)).toEqual(["chat"]);
});
