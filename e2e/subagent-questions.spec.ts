import { realpathSync, rmSync } from "node:fs";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type SessionInputState,
	type SessionResources,
	type SubagentQuestionSummary,
	type SubagentResourceSummary,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
} from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

const ASKED = "q_0198d5d0-0000-7000-8000-00000000aa01";
const ANSWERED = "q_0198d5d0-0000-7000-8000-00000000aa02";
const QUESTION = "Which database should the cache use?";

interface QuestionWire {
	sessionId: string | null;
	asking: boolean;
	responses: WsParams<"subagent.respond">[];
}

function questionInput(): SessionInputState {
	return {
		interactionId: `subq:${ASKED}`,
		kind: "subagent-question",
		childSessionId: "scout-child",
		questionId: ASKED,
		path: ["worker", "scout"],
		question: QUESTION,
		options: ["Redis", "SQLite"],
		toolName: "ask_user_question",
		args: {
			questions: [
				{
					question: QUESTION,
					header: "scout",
					preview: "The cache sits beside the API; both fit the load.",
					options: [
						{ label: "Redis", description: "" },
						{ label: "SQLite", description: "" },
					],
					multiSelect: false,
				},
			],
		},
	};
}

function questions(wire: QuestionWire): {
	worker: SubagentQuestionSummary[];
	scout: SubagentQuestionSummary[];
} {
	const answeredByParent: SubagentQuestionSummary = {
		questionId: ANSWERED,
		question: "Keep the old cache keys?",
		path: ["worker"],
		route: "parent",
		state: "answered",
		answeredBy: "parent",
		answer: "No, start fresh.",
		askedAt: Date.now() - 120_000,
		answeredAt: Date.now() - 110_000,
	};
	const asked: SubagentQuestionSummary = {
		questionId: ASKED,
		question: QUESTION,
		options: ["Redis", "SQLite"],
		path: ["worker", "scout"],
		route: "user",
		askedAt: Date.now() - 30_000,
		...(wire.asking
			? { state: "open" as const }
			: { state: "answered" as const, answeredBy: "user" as const, answer: "Redis" }),
	};
	return { worker: [answeredByParent], scout: [asked] };
}

function patchState(value: unknown, wire: QuestionWire, depth = 0): void {
	if (depth > 5 || typeof value !== "object" || value === null) return;
	if (Array.isArray(value)) {
		for (const item of value) patchState(item, wire, depth + 1);
		return;
	}
	const record = value as Record<string, unknown>;
	const state = record.state as Record<string, unknown> | undefined;
	if (
		record.sessionId === wire.sessionId &&
		typeof state === "object" &&
		state !== null &&
		"needsInput" in state
	) {
		const own = state.needsInput as { kind?: string } | null;
		if (own === null || own.kind === "subagent-question") {
			state.needsInput = wire.asking ? questionInput() : null;
			if (wire.asking) {
				state.completion = null;
				state.completionUnread = false;
				state.backgroundWork = true;
			}
		}
	}
	for (const child of Object.values(record)) patchState(child, wire, depth + 1);
}

async function routeQuestionWire(page: Page): Promise<QuestionWire> {
	const wire: QuestionWire = { sessionId: null, asking: true, responses: [] };
	let lastRecord: Record<string, unknown> | null = null;
	await page.routeWebSocket(/\/ws(\?|$)/, (browser: WebSocketRoute) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			if (frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const asked = questions(wire);
				const running = (summary: Partial<SubagentResourceSummary>): SubagentResourceSummary => ({
					childSessionId: "worker-child",
					parentSessionId: scope.sessionId,
					roleName: "worker",
					task: "Move the cache behind the API.",
					status: "running",
					createdAt: new Date(Date.now() - 180_000).toISOString(),
					detached: true,
					model: "anthropic/claude-sonnet-4-5",
					...summary,
				});
				const result: SessionResources = {
					...scope,
					commands: [],
					subagents: [
						running({ questions: asked.worker }),
						running({
							childSessionId: "scout-child",
							roleName: "scout",
							task: "Find where the cache is configured.",
							createdAt: new Date(Date.now() - 60_000).toISOString(),
							spawnedBy: "worker-child",
							depth: 2,
							questions: asked.scout,
						}),
					],
					history: {
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
					},
				};
				return send({ id: frame.id, ok: true, result });
			}
			if (frame.method === "subagent.getTranscript")
				return send({ id: frame.id, ok: true, result: { messages: [], status: "running" } });
			if (frame.method === "subagent.respond") {
				const params = frame.params as WsParams<"subagent.respond">;
				wire.responses.push(params);
				send({ id: frame.id, ok: true, result: { ok: true } });
				if (params.questionId === ASKED) {
					wire.asking = false;
					if (lastRecord) {
						const record = structuredClone(lastRecord);
						patchState(record, wire);
						send({ channel: WS_CHANNELS.sessionState, data: record });
					}
				}
				send({
					channel: WS_CHANNELS.sessionResourcesChanged,
					data: { workspaceId: params.workspaceId, sessionId: params.sessionId },
				});
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => {
			const text = message.toString();
			if (!wire.sessionId || !text.includes(wire.sessionId)) return browser.send(message);
			const frame = JSON.parse(text) as Record<string, unknown>;
			patchState(frame, wire);
			const data = frame.data as Record<string, unknown> | undefined;
			if (frame.channel === WS_CHANNELS.sessionState && data?.sessionId === wire.sessionId)
				lastRecord = data;
			browser.send(JSON.stringify(frame));
		});
	});
	return wire;
}

async function openQuestionChat(page: Page, wire: QuestionWire) {
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Cache move",
		messages: [
			{ role: "user", text: "Move the cache behind the API.", timestamp: Date.now() - 4_000 },
			{ role: "assistant", text: "A worker is on it.", timestamp: Date.now() - 3_000 },
		],
	});
	wire.sessionId = seeded.id;
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Cache move");
	return seeded;
}

test("a subagent's question docks with its path, lights the bubble, the menu row and the tree, and survives a reload", async ({
	page,
}) => {
	const wire = await routeQuestionWire(page);
	const seeded = await openQuestionChat(page, wire);
	try {
		const dock = page.getByTestId("subagent-question-dock");
		await expect(dock).toBeVisible();
		await expect(dock.getByTestId("subagent-question-path")).toHaveText("worker › scout asks");
		const card = dock.getByTestId("ask-user-question");
		await expect(card).toBeVisible();
		await expect(card.getByTestId("ask-question-text")).toHaveText(QUESTION);
		await expect(card.getByTestId("ask-option")).toHaveCount(2);
		await shot(page.getByTestId("chat-dock"), "subagent-questions", "dock-card");

		const bubble = page.getByTestId("island-bubble-subagents");
		await expect(bubble).toHaveAttribute("data-attention", "true");
		await expect(bubble).toHaveAccessibleName("2 subagents running, a question waits for you");
		await page.getByTestId("chat-header-more").click();
		const resourcesRow = page.getByTestId("resources-trigger");
		await expect(resourcesRow).toHaveAttribute("data-needs-you", "true");
		await expect(resourcesRow).toHaveAccessibleName(
			"Resources, 2 active, a subagent asks you a question",
		);
		await page.keyboard.press("Escape");

		await revealWorkbenchTool(page, "resources");
		const pane = page.getByTestId("resources-pane");
		const scout = pane.locator('[data-testid="resource-subagent"][data-resource-id="scout-child"]');
		const worker = pane.locator(
			'[data-testid="resource-subagent"][data-resource-id="worker-child"]',
		);
		await expect(scout).toHaveAttribute("data-state", "needs-you");
		await expect(scout).toHaveAttribute("data-level", "2");
		await expect(scout.getByRole("treeitem")).toHaveAccessibleName(
			/^scout: Asks you: Which database should the cache use\?, Needs you/,
		);
		await expect(worker).toHaveAttribute("data-state", "working");
		await shot(pane, "subagent-questions", "needs-you-row");

		await page.reload();
		await openPersistedChat(page, "Cache move");
		await expect(page.getByTestId("subagent-question-path")).toHaveText("worker › scout asks");
		await expect(
			page.getByTestId("subagent-question-dock").getByTestId("ask-question-text"),
		).toHaveText(QUESTION);

		const reloaded = page.getByTestId("subagent-question-dock").getByTestId("ask-user-question");
		await reloaded.getByTestId("ask-option").first().click();
		await reloaded.getByTestId("ask-submit").click();
		await expect.poll(() => wire.responses.length).toBe(1);
		expect(wire.responses[0]).toMatchObject({
			sessionId: seeded.id,
			questionId: ASKED,
			response: { answers: [{ kind: "option", answer: "Redis" }], cancelled: false },
		});
		expect(wire.responses[0]?.override).toBeUndefined();
		await expect(page.getByTestId("subagent-question-dock")).toHaveCount(0);
		await expect(page.getByTestId("island-bubble-subagents")).not.toHaveAttribute("data-attention");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("the subagent tab shows who answered what; Override replaces the parent's answer and Answer in chat opens the chat", async ({
	page,
}) => {
	const wire = await routeQuestionWire(page);
	const seeded = await openQuestionChat(page, wire);
	try {
		await revealWorkbenchTool(page, "resources");
		const pane = page.getByTestId("resources-pane");
		await pane
			.locator('[data-testid="resource-subagent"][data-resource-id="worker-child"]')
			.getByRole("treeitem")
			.dblclick();
		const tab = page.getByTestId("resource-tab");
		const strip = tab.getByTestId("subagent-question-strip");
		const answered = strip.locator(`[data-question-id="${ANSWERED}"]`);
		await expect(answered.getByTestId("subagent-question-status")).toHaveText(
			"Parent answered: No, start fresh.",
		);
		await answered.getByTestId("subagent-question-override").click();
		await answered.getByTestId("subagent-question-input").fill("Keep them, the clients pin them.");
		await shot(tab, "subagent-questions", "tab-strip-override");
		await answered.getByTestId("subagent-question-send").click();
		await expect.poll(() => wire.responses.length).toBe(1);
		expect(wire.responses[0]).toEqual({
			workspaceId: expect.any(String),
			sessionId: seeded.id,
			questionId: ANSWERED,
			response: "Keep them, the clients pin them.",
			override: true,
		});
		await expect(answered.getByTestId("subagent-question-input")).toHaveCount(0);

		await pane
			.locator('[data-testid="resource-subagent"][data-resource-id="scout-child"]')
			.getByRole("treeitem")
			.dblclick();
		const asked = tab
			.getByTestId("subagent-question-strip")
			.locator(`[data-question-id="${ASKED}"]`);
		await expect(asked.getByTestId("subagent-question-status")).toHaveText("Waiting for you");
		await asked.getByTestId("subagent-question-in-chat").click();
		await expect(page.getByTestId("subagent-question-dock")).toBeVisible();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});
