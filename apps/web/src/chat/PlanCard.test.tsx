import { beforeEach, expect, test } from "bun:test";
import {
	PLAN_DECISION_CUSTOM_TYPE,
	type PlanDecisionDetails,
	planDecisionKey,
	type SessionSummary,
	SUBAGENT_COMPLETION_CUSTOM_TYPE,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	type SubagentCompletionDetails,
	type SubagentPlan,
	type TranscriptMessage,
	type WireModel,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { useAppStore } from "@/store";
import { SubagentResult } from "./BackgroundResult";
import { type ChatActions, ChatActionsContext } from "./ChatActions";
import { messagesToRuntime } from "./hydrate";
import {
	PlanCard,
	type PlanCards,
	PlanCardsContext,
	type PlanDecisionRequest,
	type PlanRun,
	planFreshness,
} from "./PlanCard";
import { deriveRows } from "./rows";
import type { ChatTurn } from "./types";
import { UserAgentRunCard } from "./UserAgentRun";

const HOUR = 3_600_000;
const plan: SubagentPlan = {
	path: "/repo/.thinkrail/context/plans/planner-1.md",
	writtenAt: 1_000,
};
const usage = {
	input: 10,
	output: 20,
	cacheRead: 0,
	cacheWrite: 0,
	cost: 0.125,
	turns: 3,
	contextTokens: 0,
};
const completion: SubagentCompletionDetails = {
	childSessionId: "planner-1",
	roleName: "planner",
	task: "Plan the feature",
	status: "completed",
	usage,
	durationMs: 30_000,
	delivery: "appended",
	startedBy: "user",
	plan,
};
const decided = (decision: PlanDecisionDetails["decision"]): PlanDecisionDetails => ({
	childSessionId: "planner-1",
	planPath: plan.path,
	writtenAt: plan.writtenAt,
	decision,
});
const decisionMessage = (details: PlanDecisionDetails, timestamp: number): TranscriptMessage =>
	({
		role: "custom",
		customType: PLAN_DECISION_CUSTOM_TYPE,
		content: "decided",
		display: true,
		details,
		timestamp,
	}) as TranscriptMessage;
const REPORT = 'Subagent "planner" (planner-1) completed:\n\nThe plan is ready.';
const completionMessage = {
	role: "custom",
	customType: SUBAGENT_COMPLETION_CUSTOM_TYPE,
	content: REPORT,
	display: true,
	details: completion,
	timestamp: 30,
} as TranscriptMessage;
const model = (id: string): WireModel =>
	({ provider: "anthropic", id, name: id, thinkingLevels: [] }) as unknown as WireModel;

function cards(overrides: Partial<PlanCards> = {}): PlanCards {
	return {
		decisionOf: () => undefined,
		fileOf: () => ({ changedAt: plan.writtenAt, deleted: false }),
		edit: () => {},
		decide: async () => {},
		worker: { turns: 80, minutes: 30, chatModel: model("sonnet"), models: [] },
		...overrides,
	};
}

const run: PlanRun = { childSessionId: "planner-1", plan, startedBy: "user", cost: 0.125 };

function withCards(value: PlanCards | null, node: ReactNode) {
	return (
		<TooltipProvider>
			<PlanCardsContext.Provider value={value}>{node}</PlanCardsContext.Provider>
		</TooltipProvider>
	);
}

function html(value: PlanCards | null, card: PlanRun = run): string {
	return renderToStaticMarkup(withCards(value, <PlanCard run={card} />));
}

beforeEach(() => {
	useAppStore.setState({ sessions: {} });
	useAppStore.getState().openChatSession("ws", "chat", null, "medium");
});

test("hydration folds each decision into the plan cards and keeps a decision row; only Implement here opens a round", () => {
	const hydrated = messagesToRuntime(
		[
			{ role: "user", content: "Plan it", timestamp: 1 },
			{ role: "assistant", content: [{ type: "text", text: "On it." }], timestamp: 2 },
			completionMessage,
			decisionMessage(decided("here"), 40),
			{ role: "assistant", content: [{ type: "text", text: "Implementing." }], timestamp: 50 },
		] as TranscriptMessage[],
		undefined,
		{ idScope: "chat" },
	);
	expect(hydrated.planDecisions).toEqual({
		[planDecisionKey(plan.path, plan.writtenAt)]: decided("here"),
	});
	expect(deriveRows(hydrated.turns, {}, false).map((row) => row.kind)).toEqual([
		"user",
		"markdown",
		"divider",
		"subagentCompletion",
		"planDecision",
		"markdown",
		"divider",
	]);
	const aside = messagesToRuntime(
		[
			{ role: "user", content: "Plan it", timestamp: 1 },
			{ role: "assistant", content: [{ type: "text", text: "Done." }], timestamp: 2 },
			decisionMessage(decided("aside"), 40),
		] as TranscriptMessage[],
		undefined,
		{ idScope: "chat" },
	);
	expect(deriveRows(aside.turns, {}, false).map((row) => row.kind)).toEqual([
		"user",
		"markdown",
		"divider",
		"planDecision",
	]);
});

test("a user run's card carries its plan compactly; the actions stay on the result row", () => {
	const hydrated = messagesToRuntime(
		[
			{
				role: "custom",
				customType: SUBAGENT_USER_RUN_CUSTOM_TYPE,
				content: "started",
				display: true,
				details: { childSessionId: "planner-1", roleName: "planner", task: "Plan the feature" },
				timestamp: 10,
			},
			completionMessage,
		] as TranscriptMessage[],
		undefined,
		{ idScope: "chat" },
	);
	const row = deriveRows(hydrated.turns, {}, false).find((r) => r.kind === "userAgentRun");
	expect(row).toMatchObject({ completion: { plan } });
	const rendered = renderToStaticMarkup(
		withCards(
			cards(),
			<UserAgentRunCard
				details={{ childSessionId: "planner-1", roleName: "planner", task: "Plan the feature" }}
				completion={completion}
			/>,
		),
	);
	expect(rendered).toContain('data-testid="plan-card"');
	expect(rendered).toContain('data-compact="true"');
	expect(rendered).toContain("Waiting for your decision");
	expect(rendered).not.toContain('data-testid="plan-card-here"');
});

test("the store records a host decision, an accepted one before it lands, and keeps it across a reconcile", () => {
	const store = useAppStore.getState();
	const key = planDecisionKey(plan.path, plan.writtenAt);
	store.notePlanDecision("chat", decided("worker"));
	expect(useAppStore.getState().sessions.chat?.planDecisions[key]).toEqual(decided("worker"));
	const revision = useAppStore.getState().sessions.chat?.eventRevision ?? 0;
	const summary = {
		sessionId: "chat",
		workspaceId: "ws",
		title: "Chat",
		model: null,
		thinkingLevel: "medium",
		isStreaming: false,
		messageCount: 0,
		updatedAt: 1,
		live: true,
	} as SessionSummary;
	store.reconcileSession(
		summary,
		messagesToRuntime([], undefined, { idScope: "chat" }),
		revision,
		1,
	);
	expect(useAppStore.getState().sessions.chat?.planDecisions[key]).toEqual(decided("worker"));
	store.handlePiEvent(
		{ type: "message_end", message: decisionMessage(decided("aside"), 9) },
		"chat",
	);
	const turns: ChatTurn[] = useAppStore.getState().sessions.chat?.turns ?? [];
	expect(turns.at(-1)).toMatchObject({ kind: "planDecision", details: decided("aside") });
	expect(useAppStore.getState().sessions.chat?.planDecisions[key]).toEqual(decided("aside"));
});

test("a user's plan waits for the decision; a model's offers the same actions without waiting", () => {
	const user = html(cards());
	expect(user).toContain('data-state="waiting"');
	expect(user).toContain("Waiting for your decision");
	for (const id of ["here", "worker", "worker-menu", "edit", "aside"])
		expect(user).toContain(`data-testid="plan-card-${id}"`);
	expect(user).toContain("With worker · sonnet");
	expect(user).toContain("Planner $0.125");
	expect(user).toContain("planner-1.md");
	const model = html(cards(), { ...run, startedBy: undefined });
	expect(model).toContain('data-state="open"');
	expect(model).not.toContain("plan-card-waiting");
	expect(model).toContain('data-testid="plan-card-here"');
});

test("a decided plan shows its decision instead of the actions; a worker decision opens the worker", () => {
	const actions = { openSubagentTranscript: () => {} } as unknown as ChatActions;
	const worker = renderToStaticMarkup(
		<ChatActionsContext.Provider value={actions}>
			{withCards(
				cards({
					decisionOf: () => ({ ...decided("worker"), workerSessionId: "worker-1", model: "a/b" }),
				}),
				<PlanCard run={run} />,
			)}
		</ChatActionsContext.Provider>,
	);
	expect(worker).toContain('data-state="worker"');
	expect(worker).toContain("Handed to a worker");
	expect(worker).toContain('data-testid="plan-card-worker-transcript"');
	expect(worker).not.toContain('data-testid="plan-card-here"');
	expect(worker).not.toContain('data-testid="plan-card-aside"');
	expect(worker).toContain('data-testid="plan-card-edit"');
	expect(html(cards({ decisionOf: () => decided("here") }))).toContain("Implementing here");
	expect(html(cards({ decisionOf: () => decided("aside") }))).toContain('data-state="aside"');
});

test("freshness reads the plan file: written, edited since writing, or gone", () => {
	expect(planFreshness(plan, undefined)).toBe("written");
	expect(planFreshness(plan, { changedAt: plan.writtenAt, deleted: false })).toBe("written");
	expect(planFreshness(plan, { changedAt: plan.writtenAt + 5, deleted: false })).toBe("edited");
	expect(planFreshness(plan, { changedAt: 0, deleted: true })).toBe("missing");
	const recent = { ...run, plan: { ...plan, writtenAt: Date.now() - 2.5 * HOUR } };
	expect(html(cards({ fileOf: () => undefined }), recent)).toContain("Written 2h ago");
	expect(
		html(cards({ fileOf: () => ({ changedAt: Date.now(), deleted: false }) }), recent),
	).toContain("Written 2h ago · edited since writing");
	const gone = html(cards({ fileOf: () => ({ changedAt: 0, deleted: true }) }));
	expect(gone).toContain("The plan file is gone.");
	expect(gone).not.toContain('data-testid="plan-card-here"');
	expect(gone).not.toContain('data-testid="plan-card-edit"');
});

test("an older host shows the plan without actions, and without a worker there is no worker action", () => {
	const older = html(cards({ decide: undefined }));
	expect(older).not.toContain('data-testid="plan-card-here"');
	expect(older).toContain('data-testid="plan-card-edit"');
	const noWorker = html(cards({ worker: undefined }));
	expect(noWorker).toContain('data-testid="plan-card-here"');
	expect(noWorker).not.toContain('data-testid="plan-card-worker"');
	expect(html(null)).not.toContain('data-testid="plan-card-edit"');
});

test("the result row of a planned run shows the card", () => {
	const rendered = renderToStaticMarkup(
		withCards(cards(), <SubagentResult id="r" details={completion} text={REPORT} />),
	);
	expect(rendered).toContain('data-testid="subagent-completion"');
	expect(rendered).toContain('data-testid="plan-card"');
	const { plan: _plan, ...unplanned } = completion;
	expect(
		renderToStaticMarkup(<SubagentResult id="r" details={unplanned} text="Report" />),
	).not.toContain('data-testid="plan-card"');
});

async function mounted(node: ReactNode, check: (container: HTMLElement) => Promise<void>) {
	type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean; window?: unknown; document?: unknown };
	const globals = globalThis as ReactGlobals;
	const saved = { ...globals };
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globals, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
	});
	const container = dom.document.createElement("div") as unknown as HTMLElement;
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	try {
		await act(async () => root.render(node));
		await check(container);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, {
			IS_REACT_ACT_ENVIRONMENT: saved.IS_REACT_ACT_ENVIRONMENT,
			window: saved.window,
			document: saved.document,
		});
	}
}

async function click(container: HTMLElement, testId: string) {
	const button = container.querySelector(`[data-testid="${testId}"]`);
	if (!button) throw new Error(`no ${testId}`);
	await act(async () => {
		button.dispatchEvent(
			new (container.ownerDocument.defaultView ?? window).Event("click", { bubbles: true }),
		);
	});
}

test("each action asks the host for its decision; Edit opens the plan file; a refusal shows on the card", async () => {
	const requests: PlanDecisionRequest[] = [];
	const opened: string[] = [];
	let refuse = false;
	const value = cards({
		decide: async (request) => {
			requests.push(request);
			if (refuse) throw new Error("This plan has already been decided.");
		},
		edit: (path) => opened.push(path),
	});
	await mounted(withCards(value, <PlanCard run={run} />), async (container) => {
		await click(container, "plan-card-here");
		await click(container, "plan-card-worker");
		await click(container, "plan-card-aside");
		await click(container, "plan-card-edit");
		expect(requests).toEqual([
			{ childSessionId: "planner-1", planPath: plan.path, decision: "here" },
			{ childSessionId: "planner-1", planPath: plan.path, decision: "worker" },
			{ childSessionId: "planner-1", planPath: plan.path, decision: "aside" },
		]);
		expect(opened).toEqual([plan.path]);
		refuse = true;
		await click(container, "plan-card-here");
		expect(container.querySelector('[role="alert"]')?.textContent).toBe(
			"This plan has already been decided.",
		);
	});
});

test("Best of N… opens the dialog with the plan; a best-of decision opens its Compare tab", async () => {
	const opened: { childSessionId: string; plan: SubagentPlan }[] = [];
	expect(html(cards())).not.toContain('data-testid="plan-card-best-of"');
	const offered = cards({ bestOf: (target) => opened.push(target) });
	expect(html(offered)).toContain("Best of N…");
	await mounted(withCards(offered, <PlanCard run={run} />), async (container) => {
		await click(container, "plan-card-best-of");
	});
	expect(opened).toEqual([{ childSessionId: "planner-1", plan }]);

	const actions = { openBatch: () => {} } as unknown as ChatActions;
	const decidedBatch = renderToStaticMarkup(
		<ChatActionsContext.Provider value={actions}>
			{withCards(
				cards({ decisionOf: () => ({ ...decided("best-of"), batchId: "b_000000000001" }) }),
				<PlanCard run={run} />,
			)}
		</ChatActionsContext.Provider>,
	);
	expect(decidedBatch).toContain('data-state="best-of"');
	expect(decidedBatch).toContain("Handed to a best-of batch");
	expect(decidedBatch).toContain('data-testid="plan-card-batch"');
	expect(decidedBatch).not.toContain('data-testid="plan-card-best-of"');
});
