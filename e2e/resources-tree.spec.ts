import { realpathSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type {
	BackgroundCommandSummary,
	SessionResources,
	SubagentResourceSummary,
	TranscriptMessage,
	WsClientMessage,
	WsParams,
	WsResult,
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

const MINUTE = 60_000;
const TS = 1_700_000_000_000;

function delegationTree(sessionId: string, now: number) {
	const node = (
		childSessionId: string,
		minutesAgo: number,
		patch: Partial<SubagentResourceSummary> = {},
	): SubagentResourceSummary => ({
		childSessionId,
		parentSessionId: sessionId,
		roleName: childSessionId.replace(/^tree-/, ""),
		task: `${childSessionId.replace(/^tree-/, "")} task`,
		status: "running",
		createdAt: new Date(now - minutesAgo * MINUTE).toISOString(),
		...patch,
	});
	const finished = (minutesAgo: number, status: SubagentResourceSummary["status"]) => ({
		status,
		durationMs: MINUTE,
		finishedAt: now - minutesAgo * MINUTE,
	});
	const subagents = [
		node("tree-worker", 6, { task: "Migrate the cookie jar" }),
		node("tree-scout", 2, {
			spawnedBy: "tree-worker",
			depth: 2,
			task: "Find every caller of refresh()",
		}),
		node("tree-checker", 4, {
			spawnedBy: "tree-worker",
			depth: 2,
			task: "Check the new jar API",
			...finished(3, "completed"),
		}),
		node("tree-reviewer", 1, { task: "Review the session-store diff" }),
		node("tree-planner", 30, { task: "Plan the storage split", ...finished(20, "completed") }),
		node("tree-researcher", 28, {
			spawnedBy: "tree-planner",
			depth: 2,
			task: "Read the upstream jar",
			...finished(25, "error"),
		}),
	];
	const command = (
		id: string,
		name: string,
		text: string,
		owner?: string,
	): BackgroundCommandSummary => ({
		id,
		sessionId,
		...(owner ? { ownerSessionId: owner } : {}),
		name,
		command: text,
		status: "running",
		startedAt: now - MINUTE,
	});
	return {
		subagents,
		commands: [
			command("tree-dev", "dev server", "bun run dev"),
			command("tree-jar", "jar tests", "bun test src/jar", "tree-worker"),
		],
	};
}

function workerTranscript(): TranscriptMessage[] {
	return [
		{ role: "user", content: [{ type: "text", text: "Migrate the cookie jar" }], timestamp: TS },
		{
			role: "assistant",
			content: [
				{
					type: "toolCall",
					id: "worker-agent-1",
					name: "Agent",
					arguments: { subagent_type: "scout", task: "Find every caller of refresh()" },
				},
			],
			stopReason: "toolUse",
			timestamp: TS + 1_000,
		},
		{
			role: "toolResult",
			toolCallId: "worker-agent-1",
			toolName: "Agent",
			content: [{ type: "text", text: "Three callers." }],
			details: {
				childSessionId: "tree-scout",
				roleName: "scout",
				task: "Find every caller of refresh()",
				status: "completed",
				usage: {
					input: 100,
					output: 20,
					cacheRead: 0,
					cacheWrite: 0,
					cost: 0,
					turns: 1,
					contextTokens: 0,
				},
				durationMs: 2_000,
			},
			isError: false,
			timestamp: TS + 2_000,
		},
		{ role: "assistant", content: [{ type: "text", text: "WORKER_DONE" }], timestamp: TS + 3_000 },
	] as TranscriptMessage[];
}

async function routeTree(page: Page) {
	const stops: WsParams<"subagent.stop">[] = [];
	const transcripts: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const reply = (id: unknown, result: unknown) =>
			browser.send(JSON.stringify({ id, ok: true, result }));
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			if (frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const result: SessionResources = {
					...scope,
					...delegationTree(scope.sessionId, Date.now()),
					history: {
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: 2, failed: 1, stopped: 0, interrupted: 0 },
					},
				};
				return reply(frame.id, result);
			}
			if (frame.method === "subagent.stop") {
				stops.push(frame.params as WsParams<"subagent.stop">);
				return reply(frame.id, { ok: true });
			}
			if (frame.method === "subagent.getTranscript") {
				const { childSessionId } = frame.params as WsParams<"subagent.getTranscript">;
				transcripts.push(childSessionId);
				const result: WsResult<"subagent.getTranscript"> = {
					messages:
						childSessionId === "tree-worker"
							? workerTranscript()
							: [
									{
										role: "user",
										content: [{ type: "text", text: `${childSessionId} transcript` }],
										timestamp: TS,
									},
								],
					status: "completed",
				};
				return reply(frame.id, result);
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	return { stops, transcripts };
}

async function openTreeChat(page: Page) {
	await openFixtureProject(page);
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Delegation tree",
		messages: [{ role: "user", text: "Delegate the jar migration.", timestamp: Date.now() }],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Delegation tree");
	await expect(page.getByTestId("chat-toolbar")).toBeVisible();
}

const row = (scope: Locator, id: string) => scope.locator(`[data-resource-id="${id}"]`);
const item = (scope: Locator, id: string) => row(scope, id).getByRole("treeitem");

test("Resources nests a worker's subagents and commands under it, walks the tree by keyboard and names what a Stop reaches", async ({
	page,
}) => {
	const wire = await routeTree(page);
	await openTreeChat(page);

	await expect(page.getByTestId("island-bubble-subagents")).toContainText("3");
	await expect(page.getByTestId("island-bubble-commands")).toContainText("1");

	await page.getByTestId("island-bubble-subagents").click();
	const card = page.getByTestId("resources-card");
	const cardSubagents = card.locator('[data-testid="resources-card-column"][data-kind="subagent"]');
	await expect(cardSubagents.locator("h3 + span")).toHaveText("3");
	await expect(cardSubagents.getByTestId("resource-subagent")).toHaveCount(2);
	await expect(
		cardSubagents.locator('[data-resource-id="tree-worker"] [data-testid="resource-descendants"]'),
	).toHaveText("+2");
	const cardCommands = card.locator('[data-testid="resources-card-column"][data-kind="command"]');
	await expect(cardCommands.getByTestId("resource-command")).toHaveCount(1);
	await expect(cardCommands.locator('[data-resource-id="tree-dev"]')).toHaveCount(1);
	await shot(card, "resources-tree", "card-pill");
	await page.keyboard.press("Escape");

	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const roster = pane.getByRole("tree", { name: "Resources" });
	await expect(roster).toBeVisible();
	const subagents = pane.getByRole("group", { name: "Subagents" });
	const commands = pane.getByRole("group", { name: "Commands" });
	await expect(subagents.getByRole("treeitem")).toHaveCount(5);
	const levels = await subagents
		.locator("[data-resource-id]")
		.evaluateAll((rows) =>
			rows.map(
				(row) => `${row.getAttribute("data-resource-id")}:${row.getAttribute("data-level")}`,
			),
		);
	expect(levels).toEqual([
		"tree-worker:1",
		"tree-scout:2",
		"tree-jar:2",
		"tree-checker:2",
		"tree-reviewer:1",
	]);
	await expect(item(subagents, "tree-scout")).toHaveAttribute("aria-level", "2");
	await expect(item(subagents, "tree-worker")).toHaveAttribute("aria-expanded", "true");
	await expect(commands.getByRole("treeitem")).toHaveCount(1);
	await expect(row(commands, "tree-dev")).toBeVisible();
	await expect(pane.getByTestId("resources-subagents")).toContainText("· 3 active · 3 finished");
	await shot(pane, "resources-tree", "roster-nested");

	await item(subagents, "tree-worker").focus();
	await page.keyboard.press("ArrowRight");
	await expect(item(subagents, "tree-scout")).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(item(subagents, "tree-worker")).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(item(subagents, "tree-worker")).toHaveAttribute("aria-expanded", "false");
	await expect(row(subagents, "tree-scout")).toHaveCount(0);
	await expect(row(subagents, "tree-worker").getByTestId("resource-descendants")).toHaveText("+3");
	await page.keyboard.press("ArrowRight");
	await expect(item(subagents, "tree-worker")).toHaveAttribute("aria-expanded", "true");
	await page.keyboard.press("End");
	await expect(item(commands, "tree-dev")).toBeFocused();
	await page.keyboard.press("Home");
	await expect(item(subagents, "tree-worker")).toBeFocused();

	const tabs = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
	await row(subagents, "tree-worker").getByTestId("resource-twisty").click();
	await expect(item(subagents, "tree-worker")).toHaveAttribute("aria-expanded", "false");
	await expect(tabs).toHaveCount(0);
	await row(subagents, "tree-worker").getByTestId("resource-twisty").click();
	await expect(item(subagents, "tree-worker")).toHaveAttribute("aria-expanded", "true");

	await subagents.getByTestId("resources-fold").click();
	const planner = row(subagents, "tree-planner");
	await expect(item(subagents, "tree-planner")).toHaveAttribute("aria-expanded", "false");
	await expect(planner.getByTestId("resource-descendants")).toHaveText("+1");
	await expect(planner.getByTestId("resource-descendants")).toHaveAttribute("data-worst", "failed");
	await expect(item(subagents, "tree-planner")).toHaveAccessibleName(
		/1 more inside \(worst: Failed\)/,
	);
	await shot(pane, "resources-tree", "roster-rollup");

	await row(subagents, "tree-worker").hover();
	const stop = row(subagents, "tree-worker").getByTestId("resource-stop");
	await expect(stop).toHaveAccessibleName("Stop worker, 1 subagent and 1 command");
	await row(subagents, "tree-scout").hover();
	await expect(row(subagents, "tree-scout").getByTestId("resource-stop")).toHaveAccessibleName(
		"Stop",
	);
	await row(subagents, "tree-worker").hover();
	await stop.click();
	await expect
		.poll(() => wire.stops.map((params) => params.childSessionId))
		.toEqual(["tree-worker"]);
	await expect(tabs).toHaveCount(0);

	await pane.getByTestId("resources-stop-all").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText(
		"Stops 3 subagents in this chat, including the ones they started, and 1 command they run. The main chat, its own commands and future delegation are unaffected.",
	);
	await expect(dialog.getByTestId("resources-stop-all-confirm")).toHaveText("Stop 3 subagents");
	await shot(dialog, "resources-tree", "stop-all");
	await page.keyboard.press("Escape");
});

test("a grandchild's tab names its path from the chat, the path opens its parts, and a nested card in a child's transcript opens the grandchild", async ({
	page,
}) => {
	const wire = await routeTree(page);
	await openTreeChat(page);
	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const subagents = pane.getByRole("group", { name: "Subagents" });
	await item(subagents, "tree-scout").click();

	const tab = page.getByTestId("resource-tab");
	const crumb = tab.getByTestId("resource-breadcrumb");
	await expect(crumb).toHaveText(/Delegation tree.*worker.*scout/);
	await expect(crumb.getByRole("listitem").last()).toHaveAttribute("aria-current", "page");
	await expect(tab.getByTestId("subagent-transcript")).toContainText("tree-scout transcript");
	await shot(page.getByTestId("center-tabs"), "resources-tree", "breadcrumb");

	await crumb.getByTestId("resource-breadcrumb-ancestor").click();
	const strip = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
	await expect(strip).toHaveCount(1);
	await expect(strip).toHaveAttribute("data-preview", "true");
	await expect(strip).toContainText("worker");
	await expect(tab.getByTestId("resource-breadcrumb")).toHaveCount(0);
	await expect(row(subagents, "tree-worker")).toHaveAttribute("data-selected", "true");
	const transcript = tab.getByTestId("subagent-transcript");
	await expect(transcript).toContainText("WORKER_DONE");
	const open = transcript.getByTestId("agent-open-transcript");
	if (!(await open.isVisible()))
		await transcript.getByRole("button", { name: /^Agent scout/ }).click();
	await open.click();
	await expect(strip).toContainText("scout");
	await expect(tab.getByTestId("resource-breadcrumb")).toBeVisible();
	await expect(row(subagents, "tree-scout")).toHaveAttribute("data-selected", "true");
	expect(wire.transcripts).toEqual(expect.arrayContaining(["tree-scout", "tree-worker"]));

	await tab.getByTestId("resource-breadcrumb-chat").click();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveAttribute(
		"data-active",
		"true",
	);
	await expect(page.getByTestId("chat-view")).toBeVisible();
});
