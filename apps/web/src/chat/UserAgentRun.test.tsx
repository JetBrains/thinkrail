import { beforeEach, expect, test } from "bun:test";
import {
	type SessionSummary,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	type SubagentResourceSummary,
	type SubagentUserRunDetails,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { useAppStore } from "@/store";
import { SubagentResult } from "./BackgroundResult";
import { type ChatActions, ChatActionsContext } from "./ChatActions";
import { messagesToRuntime } from "./hydrate";
import { deriveRows } from "./rows";
import type { ChatTurn } from "./types";
import { UserAgentRunCard } from "./UserAgentRun";

const details: SubagentUserRunDetails = {
	childSessionId: "child-1",
	roleName: "reviewer",
	task: "Review the session store diff",
};
const launch: TranscriptMessage = {
	role: "custom",
	customType: SUBAGENT_USER_RUN_CUSTOM_TYPE,
	content: "The user started the reviewer subagent.",
	display: true,
	details,
	timestamp: 20,
};
const run: SubagentResourceSummary = {
	childSessionId: "child-1",
	parentSessionId: "chat",
	roleName: "reviewer",
	task: details.task,
	status: "running",
	createdAt: new Date(0).toISOString(),
	detached: true,
	startedBy: "user",
};

beforeEach(() => {
	useAppStore.setState({ sessions: {} });
	useAppStore.getState().openChatSession("ws", "chat", null, "medium");
});

function turns(): ChatTurn[] {
	return useAppStore.getState().sessions.chat?.turns ?? [];
}

const summary: SessionSummary = {
	sessionId: "chat",
	workspaceId: "ws",
	title: "Chat",
	model: null,
	thinkingLevel: "medium",
	isStreaming: true,
	messageCount: 1,
	updatedAt: 1,
	live: true,
};

test("hydration turns the launch message into a user-lane run, never a round opener", () => {
	const hydrated = messagesToRuntime(
		[
			{ role: "user", content: "Start", timestamp: 1 },
			{ role: "assistant", content: [{ type: "text", text: "Done." }], timestamp: 2 },
			launch,
		] as TranscriptMessage[],
		undefined,
		{ idScope: "chat" },
	);
	expect(hydrated.turns.map((turn) => turn.kind)).toEqual(["user", "assistant", "userAgentRun"]);
	expect(hydrated.turnIdByMessageIndex[2]).toBe(hydrated.turns[2]?.id ?? null);
	expect(deriveRows(hydrated.turns, {}, false).map((row) => row.kind)).toEqual([
		"user",
		"markdown",
		"divider",
		"userAgentRun",
	]);
});

test("a run launched mid-round neither ends that round nor delays its divider", () => {
	const hydrated = messagesToRuntime([
		{ role: "user", content: "Start", timestamp: 1 },
		{ role: "assistant", content: [{ type: "text", text: "Working." }], timestamp: 2 },
		launch,
		{ role: "assistant", content: [{ type: "text", text: "Still working." }], timestamp: 3 },
	] as TranscriptMessage[]);
	expect(deriveRows(hydrated.turns, {}, false).map((row) => row.kind)).toEqual([
		"user",
		"markdown",
		"userAgentRun",
		"markdown",
		"divider",
	]);
});

test("the optimistic run is replaced in place by the host's message, in either order, never twice", () => {
	const store = useAppStore.getState();
	store.addUserAgentRun("chat", details);
	const optimistic = turns()[0];
	expect(optimistic).toMatchObject({ kind: "userAgentRun", pending: true, details });
	store.handlePiEvent({ type: "message_end", message: launch }, "chat");
	expect(turns()).toHaveLength(1);
	expect(turns()[0]).toMatchObject({ kind: "userAgentRun", id: optimistic?.id, timestamp: 20 });
	expect(turns()[0]).not.toHaveProperty("pending");
	store.addUserAgentRun("chat", details);
	store.handlePiEvent({ type: "message_end", message: launch }, "chat");
	expect(turns()).toHaveLength(1);
});

test("a transcript reconcile keeps a launch the host has not written yet and drops one it has", () => {
	const store = useAppStore.getState();
	store.addUserAgentRun("chat", details);
	store.addUserAgentRun("chat", { ...details, childSessionId: "child-2" });
	const revision = useAppStore.getState().sessions.chat?.eventRevision ?? 0;
	const applied = store.reconcileSession(
		summary,
		messagesToRuntime([launch], undefined, { idScope: "chat" }),
		revision,
		1,
	);
	expect(applied).toBe(true);
	expect(
		turns().map((turn) =>
			turn.kind === "userAgentRun" ? [turn.details.childSessionId, turn.pending ?? false] : [],
		),
	).toEqual([
		["child-1", false],
		["child-2", true],
	]);
});

test("the card names the agent, shows the task, and offers Open transcript and Stop while it runs", () => {
	const html = (state?: Parameters<typeof UserAgentRunCard>[0]["state"]) =>
		renderToStaticMarkup(
			<UserAgentRunCard details={details} state={state} onOpenTranscript={() => {}} />,
		);
	const running = html({ run, now: 120_000, stopping: false, onStop: () => {} });
	expect(running).toContain('data-testid="user-agent-run"');
	expect(running).toContain("@reviewer");
	expect(running).toContain("Review the session store diff");
	expect(running).toContain('data-state="working"');
	expect(running).toContain('data-testid="user-agent-run-open"');
	expect(running).toContain('data-testid="user-agent-run-stop"');
	expect(running).toContain("2 min");
	const starting = html({ run: undefined, now: 0, stopping: true, onStop: () => {} });
	expect(starting).toContain('data-state="queued"');
	expect(starting).toContain("Stopping…");
	const done = html({
		run: { ...run, status: "completed", durationMs: 61_000 },
		now: 0,
		stopping: false,
		onStop: () => {},
	});
	expect(done).toContain('data-state="done"');
	expect(done).not.toContain('data-testid="user-agent-run-stop"');
	const copied = html(undefined);
	expect(copied).not.toContain('data-testid="subagent-run-line"');
	expect(copied).not.toContain('data-testid="user-agent-run-stop"');
});

test("a user run's result row offers Hand to chat; a model's does not", () => {
	const actions = {
		resultOpener: () => undefined,
		prefillComposer: () => {},
	} as unknown as ChatActions;
	const { startedBy: _startedBy, ...modelRun } = run;
	const completion = {
		...modelRun,
		status: "completed" as const,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0,
			turns: 1,
			contextTokens: 0,
		},
		durationMs: 1000,
		delivery: "wake" as const,
	};
	const render = (startedBy: "user" | undefined) =>
		renderToStaticMarkup(
			<ChatActionsContext.Provider value={actions}>
				<SubagentResult
					id="r"
					details={{ ...completion, ...(startedBy ? { startedBy } : {}) }}
					text={`Subagent "reviewer" (child-1) completed:\n\nAll good.`}
				/>
			</ChatActionsContext.Provider>,
		);
	expect(render("user")).toContain('data-testid="background-result-hand-to-chat"');
	expect(render(undefined)).not.toContain('data-testid="background-result-hand-to-chat"');
});
