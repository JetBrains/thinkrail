import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type PiEvent,
	PLAN_DECISION_CUSTOM_TYPE,
	type PlanDecisionDetails,
	type SessionResources,
	SUBAGENT_COMPLETION_CUSTOM_TYPE,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	type SubagentCompletionDetails,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
	type WsPush,
} from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	keepComposerFull,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

const PLANS = ".thinkrail/context/plans";
const USER_PLANNER = "0197f000-0000-7000-8000-00000000a001";
const MODEL_PLANNER = "0197f000-0000-7000-8000-00000000a002";
const REFUSED_PLANNER = "0197f000-0000-7000-8000-00000000a003";

type DecideReply = PlanDecisionDetails | { error: string; errorCode: "PLAN_DECIDED" };

interface PlanWire {
	decisions: WsParams<"subagent.decidePlan">[];
	writtenAt: number;
	reply: (params: WsParams<"subagent.decidePlan">) => DecideReply;
	push: (frame: WsPush) => void;
}

async function routePlanWire(page: Page): Promise<PlanWire> {
	const wire: PlanWire = {
		decisions: [],
		writtenAt: 0,
		reply: (params) => ({
			childSessionId: params.childSessionId,
			planPath: params.planPath,
			writtenAt: wire.writtenAt,
			decision: params.decision,
		}),
		push: () => {},
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser: WebSocketRoute) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		wire.push = send;
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			if (frame.method === "subagent.decidePlan") {
				const params = frame.params as WsParams<"subagent.decidePlan">;
				wire.decisions.push(params);
				const reply = wire.reply(params);
				if ("error" in reply) return send({ id: frame.id, ok: false, ...reply });
				return send({ id: frame.id, ok: true, result: reply });
			}
			if (frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const result: SessionResources = {
					...scope,
					commands: [],
					subagents: [
						{
							childSessionId: USER_PLANNER,
							parentSessionId: scope.sessionId,
							roleName: "planner",
							task: "Plan the cache layer",
							status: "completed",
							createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
							detached: true,
							durationMs: 95_000,
							model: "anthropic/claude-sonnet-4-5",
							startedBy: "user",
						},
					],
					history: {
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: 1, failed: 0, stopped: 0, interrupted: 0 },
					},
				};
				return send({ id: frame.id, ok: true, result });
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	return wire;
}

function writePlan(root: string, id: string, text: string, writtenAt: number): string {
	const path = join(root, PLANS, `${id}.md`);
	mkdirSync(join(root, PLANS), { recursive: true });
	writeFileSync(path, text);
	utimesSync(path, writtenAt / 1000, writtenAt / 1000);
	return path;
}

function runDetails(childSessionId: string, plan: { path: string; writtenAt: number }) {
	return {
		childSessionId,
		roleName: "planner",
		task: "Plan the cache layer",
		status: "completed" as const,
		model: "anthropic/claude-sonnet-4-5",
		usage: {
			input: 42_000,
			output: 3_100,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.184,
			turns: 9,
			contextTokens: 0,
		},
		durationMs: 95_000,
		plan,
	};
}

async function openPlanChat(
	page: Page,
	wire: PlanWire,
	title: string,
): Promise<{ sessionId: string; root: string }> {
	await keepComposerFull(page);
	await openFixtureProject(page);
	const root = realpathSync(E2E_FIXTURE_REPO);
	const now = Date.now();
	const writtenAt = Math.floor((now - 2.5 * 3_600_000) / 1000) * 1000;
	wire.writtenAt = writtenAt;
	const userPlan = {
		path: writePlan(root, USER_PLANNER, "# Cache layer\n\n1. Add the store\n", writtenAt),
		writtenAt,
	};
	const modelPlan = {
		path: writePlan(root, MODEL_PLANNER, "# Retry helper\n\n1. Extract it\n", writtenAt),
		writtenAt,
	};
	const refusedPlan = {
		path: writePlan(root, REFUSED_PLANNER, "# Old idea\n", writtenAt),
		writtenAt,
	};
	const completion: SubagentCompletionDetails = {
		...runDetails(USER_PLANNER, userPlan),
		delivery: "appended",
		startedBy: "user",
	};
	const seeded = seedWorkspaceSession(root, {
		name: title,
		messages: [
			{ role: "user", text: "Let's get the retry helper planned.", timestamp: now - 4 * 3_600_000 },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "agent-plan-1",
						name: "Agent",
						arguments: { subagent_type: "planner", task: "Plan the retry helper" },
					},
				],
				stopReason: "toolUse",
				timestamp: now - 4 * 3_600_000 + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "agent-plan-1",
				toolName: "Agent",
				content: [{ type: "text", text: `Plan saved to ${modelPlan.path}.` }],
				details: runDetails(MODEL_PLANNER, modelPlan),
				isError: false,
				timestamp: now - 4 * 3_600_000 + 2_000,
			},
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "agent-plan-2",
						name: "Agent",
						arguments: { subagent_type: "planner", task: "Plan an old idea" },
					},
				],
				stopReason: "toolUse",
				timestamp: now - 4 * 3_600_000 + 3_000,
			},
			{
				role: "toolResult",
				toolCallId: "agent-plan-2",
				toolName: "Agent",
				content: [{ type: "text", text: `Plan saved to ${refusedPlan.path}.` }],
				details: runDetails(REFUSED_PLANNER, refusedPlan),
				isError: false,
				timestamp: now - 4 * 3_600_000 + 4_000,
			},
			{
				role: "assistant",
				text: "Both plans are ready.",
				timestamp: now - 4 * 3_600_000 + 5_000,
			},
			{
				role: "custom",
				customType: SUBAGENT_USER_RUN_CUSTOM_TYPE,
				text: "The user started the planner subagent.",
				details: {
					childSessionId: USER_PLANNER,
					roleName: "planner",
					task: "Plan the cache layer",
				},
				timestamp: now - 3 * 3_600_000,
			},
			{
				role: "custom",
				customType: SUBAGENT_COMPLETION_CUSTOM_TYPE,
				text: `Subagent "planner" (${USER_PLANNER}) completed:\n\nThe cache layer plan is ready.`,
				details: completion,
				timestamp: now - 2.5 * 3_600_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	await expect(page.getByTestId("chat-input")).toBeVisible();
	return { sessionId: seeded.id, root };
}

const resultCard = (page: Page) => page.getByTestId("subagent-completion").getByTestId("plan-card");

test("a user's plan waits for the user: freshness, cost and the worker budget; Implement here records the decision", async ({
	page,
}) => {
	const wire = await routePlanWire(page);
	const { sessionId, root } = await openPlanChat(page, wire, "Plan cards");
	const card = resultCard(page);
	await expect(card).toHaveAttribute("data-state", "waiting");
	const runCard = page.getByTestId("user-agent-run").getByTestId("plan-card");
	await expect(runCard).toHaveAttribute("data-state", "waiting");
	await expect(runCard).toHaveAttribute("data-compact", "true");
	await expect(runCard.getByTestId("plan-card-here")).toHaveCount(0);
	await expect(card.getByTestId("plan-card-waiting")).toHaveText("Waiting for your decision");
	await expect(card.getByTestId("plan-card-freshness")).toHaveText("Written 2h ago");
	await expect(card.getByTestId("plan-card-cost")).toHaveText("Planner $0.184");
	await card.scrollIntoViewIfNeeded();
	await shot(card, "plan-card", "waiting");
	await shot(page.getByTestId("chat-scroll"), "plan-card", "transcript");
	await card.getByTestId("plan-card-worker-menu").click();
	await expect(page.getByTestId("plan-card-worker-budget")).toHaveText(
		"Worker · up to 80 turns · 30 min",
	);
	await page.keyboard.press("Escape");

	writeFileSync(
		join(root, PLANS, `${USER_PLANNER}.md`),
		"# Cache layer\n\n1. Add the store\n2. Edited\n",
	);
	await expect(card.getByTestId("plan-card-freshness")).toHaveText(
		"Written 2h ago · edited since writing",
		{ timeout: 20_000 },
	);
	await expect(card).toHaveAttribute("data-freshness", "edited");

	const planPath = join(root, PLANS, `${USER_PLANNER}.md`);
	const { writtenAt } = wire;
	await card.getByTestId("plan-card-here").click();
	await expect.poll(() => wire.decisions).toHaveLength(1);
	expect(wire.decisions[0]).toMatchObject({
		sessionId,
		childSessionId: USER_PLANNER,
		planPath,
		decision: "here",
	});
	await expect(card).toHaveAttribute("data-state", "here");
	await expect(card.getByTestId("plan-card-decision")).toContainText("Implementing here");
	await expect(card.getByTestId("plan-card-here")).toHaveCount(0);
	await expect(runCard).toHaveAttribute("data-state", "here");

	const decided = {
		type: "message_end",
		message: {
			role: "custom",
			customType: PLAN_DECISION_CUSTOM_TYPE,
			content: "The user approved the plan.",
			display: true,
			details: { childSessionId: USER_PLANNER, planPath, writtenAt, decision: "here" },
			timestamp: Date.now(),
		},
	} satisfies PiEvent;
	wire.push({ channel: WS_CHANNELS.piEvent, data: { sessionId, event: decided } });
	const row = page.getByTestId("plan-decision");
	await expect(row).toHaveAttribute("data-decision", "here");
	await expect(row).toContainText("Implement the plan here");
	await shot(card, "plan-card", "decided");
});

test("a model's plan in an Agent card offers the actions without waiting; With worker and a refusal", async ({
	page,
}) => {
	const wire = await routePlanWire(page);
	await openPlanChat(page, wire, "Model plans");
	const agentCards = page.locator('[data-testid="tool-card"][data-tool="Agent"]');
	await expect(agentCards).toHaveCount(2);
	await expect(agentCards.first().getByTestId("tool-card-toggle")).toContainText("plan ready");
	for (const index of [0, 1]) await agentCards.nth(index).getByTestId("tool-card-toggle").click();
	const modelCard = agentCards.first().getByTestId("plan-card");
	await expect(modelCard).toHaveAttribute("data-state", "open");
	await expect(modelCard.getByTestId("plan-card-waiting")).toHaveCount(0);

	wire.reply = (params) => ({
		childSessionId: params.childSessionId,
		planPath: params.planPath,
		writtenAt: wire.writtenAt,
		decision: params.decision,
		workerSessionId: "0197f000-0000-7000-8000-00000000b001",
	});
	await modelCard.getByTestId("plan-card-worker").click();
	await expect.poll(() => wire.decisions.map((decision) => decision.decision)).toEqual(["worker"]);
	expect(wire.decisions[0]).toMatchObject({ childSessionId: MODEL_PLANNER });
	await expect(modelCard).toHaveAttribute("data-state", "worker");
	await expect(modelCard.getByTestId("plan-card-worker-transcript")).toBeVisible();

	wire.reply = () => ({
		error: "This plan has already been decided.",
		errorCode: "PLAN_DECIDED",
	});
	const refused = agentCards.nth(1).getByTestId("plan-card");
	await refused.getByTestId("plan-card-aside").click();
	await expect(refused.getByRole("alert")).toHaveText("This plan has already been decided.");
	await expect(refused).toHaveAttribute("data-state", "open");
});
