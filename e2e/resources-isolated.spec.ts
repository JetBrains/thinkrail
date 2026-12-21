import { realpathSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	type GitStatus,
	type SessionResources,
	type SubagentIsolatedSummary,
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

const MINUTE = 60_000;
const READY = "0197f000-0000-7000-8000-00000000c001";
const CONFLICT = "0197f000-0000-7000-8000-00000000c002";
const BY_AGENT = "0197f000-0000-7000-8000-00000000c003";
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

interface IsolatedWire {
	states: Map<string, SubagentIsolatedSummary>;
	applies: WsParams<"subagent.applyChanges">[];
	discards: WsParams<"subagent.discardChanges">[];
	statuses: WsParams<"git.status">[];
}

function summary(
	sessionId: string,
	childSessionId: string,
	roleName: string,
	task: string,
	isolated: SubagentIsolatedSummary,
): SubagentResourceSummary {
	return {
		childSessionId,
		parentSessionId: sessionId,
		roleName,
		task,
		status: "completed",
		createdAt: new Date(Date.now() - 20 * MINUTE).toISOString(),
		detached: true,
		durationMs: 4 * MINUTE,
		finishedAt: Date.now() - 10 * MINUTE,
		isolated,
	};
}

async function routeIsolated(page: Page): Promise<IsolatedWire> {
	const wire: IsolatedWire = {
		states: new Map([
			[
				READY,
				{ state: "ready", baseTree: BASE, headTree: HEAD, files: 5, added: 120, removed: 30 },
			],
			[
				CONFLICT,
				{ state: "ready", baseTree: BASE, headTree: HEAD, files: 2, added: 14, removed: 3 },
			],
			[
				BY_AGENT,
				{
					state: "applied",
					appliedBy: "agent",
					worktreeRemoved: true,
					baseTree: BASE,
					headTree: HEAD,
					files: 1,
					added: 8,
					removed: 0,
				},
			],
		]),
		applies: [],
		discards: [],
		statuses: [],
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		const changed = (scope: { workspaceId: string; parentSessionId: string }) =>
			send({
				channel: WS_CHANNELS.sessionResourcesChanged,
				data: { workspaceId: scope.workspaceId, sessionId: scope.parentSessionId },
			});
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			if (frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const runs: [string, string, string][] = [
					[READY, "worker", "Add the cache layer"],
					[CONFLICT, "worker", "Rename the retry option"],
					[BY_AGENT, "docs-writer", "Document the cache"],
				];
				const result: SessionResources = {
					...scope,
					commands: [],
					subagents: runs.flatMap(([id, role, task]) => {
						const isolated = wire.states.get(id);
						return isolated ? [summary(scope.sessionId, id, role, task, isolated)] : [];
					}),
					history: {
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: wire.states.size, failed: 0, stopped: 0, interrupted: 0 },
					},
				};
				return send({ id: frame.id, ok: true, result });
			}
			if (frame.method === "subagent.applyChanges") {
				const params = frame.params as WsParams<"subagent.applyChanges">;
				wire.applies.push(params);
				const current = wire.states.get(params.childSessionId);
				if (!current) return send({ id: frame.id, ok: false, error: "gone" });
				const next: SubagentIsolatedSummary =
					params.childSessionId === CONFLICT && (params.mode ?? "apply") === "apply"
						? { ...current, state: "conflict", conflicts: ["src/retry.ts", "src/options.ts"] }
						: params.mode === "undo"
							? { state: "ready", baseTree: BASE, headTree: HEAD, files: current.files ?? 0 }
							: { ...current, state: "applied", appliedBy: "user", worktreeRemoved: true };
				wire.states.set(params.childSessionId, next);
				send({ id: frame.id, ok: true, result: next });
				return changed(params);
			}
			if (frame.method === "subagent.discardChanges") {
				const params = frame.params as WsParams<"subagent.discardChanges">;
				wire.discards.push(params);
				wire.states.delete(params.childSessionId);
				send({ id: frame.id, ok: true, result: { ok: true } });
				return changed(params);
			}
			if (frame.method === "git.status") {
				const params = frame.params as WsParams<"git.status">;
				if (params.scope?.kind === "isolated") {
					wire.statuses.push(params);
					const result: GitStatus = {
						branch: "main",
						changes: [
							{ path: "src/cache.ts", status: "added", added: 96, removed: 0 },
							{ path: "src/store.ts", status: "modified", added: 24, removed: 30 },
						],
					};
					return send({ id: frame.id, ok: true, result });
				}
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	return wire;
}

function agentCall(id: string, childSessionId: string, task: string, at: number) {
	return [
		{
			role: "assistant" as const,
			content: [
				{
					type: "toolCall" as const,
					id,
					name: "Agent",
					arguments: { subagent_type: "worker", task, access: "isolated" },
				},
			],
			stopReason: "toolUse" as const,
			timestamp: at,
		},
		{
			role: "toolResult" as const,
			toolCallId: id,
			toolName: "Agent",
			content: [
				{
					type: "text" as const,
					text: "Done.\n\nChanges are in its own worktree (5 files, +120 −30), not in your workspace yet.",
				},
			],
			details: {
				childSessionId,
				roleName: "worker",
				task,
				status: "completed",
				usage: {
					input: 1_000,
					output: 200,
					cacheRead: 0,
					cacheWrite: 0,
					cost: 0.04,
					turns: 4,
					contextTokens: 0,
				},
				durationMs: 4 * MINUTE,
			},
			isError: false,
			timestamp: at + 1_000,
		},
	];
}

async function openIsolatedChat(page: Page): Promise<void> {
	await openFixtureProject(page);
	const now = Date.now();
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Isolated work",
		messages: [
			{
				role: "user",
				text: "Have a worker add the cache in its own worktree.",
				timestamp: now - 30 * MINUTE,
			},
			...agentCall("agent-iso-1", READY, "Add the cache layer", now - 29 * MINUTE),
			{ role: "assistant", text: "The worker is done.", timestamp: now - 20 * MINUTE },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Isolated work");
	await expect(page.getByTestId("chat-toolbar")).toBeVisible();
}

const row = (scope: Locator, id: string) => scope.locator(`[data-resource-id="${id}"]`);

test("Resources marks isolated runs with their size and state; the Agent card applies and reviews them", async ({
	page,
}) => {
	const wire = await routeIsolated(page);
	await openIsolatedChat(page);

	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const subagents = pane.getByRole("group", { name: "Subagents" });
	await pane.locator('[data-testid="resources-section-toggle"][data-section="subagent"]').click();
	const ready = row(subagents, READY);
	await expect(ready.getByTestId("resource-isolated")).toContainText("+120 −30 · 5 files");
	await expect(ready.getByTestId("resource-isolated")).toContainText("Ready to apply");
	await expect(ready.getByRole("treeitem")).toHaveAccessibleName(
		/own worktree, \+120 −30 · 5 files, Ready to apply/,
	);
	await expect(row(subagents, BY_AGENT).getByTestId("resource-isolated")).toContainText(
		"Applied by agent",
	);
	await shot(pane, "resources-isolated", "roster");

	const card = page.locator('[data-testid="tool-card"][data-tool="Agent"]').first();
	await card.getByTestId("tool-card-toggle").click();
	const changes = card.getByTestId("isolated-changes");
	await expect(changes).toHaveAttribute("data-isolated-state", "ready");
	await shot(card, "resources-isolated", "agent-card");

	await changes.getByTestId("isolated-review").click();
	await expect.poll(() => wire.statuses.length).toBeGreaterThan(0);
	expect(wire.statuses[0]?.scope).toEqual({
		kind: "isolated",
		childSessionId: READY,
		baseTree: BASE,
		headTree: HEAD,
	});
	await expect(page.getByTestId("changes-scope-label")).toHaveText("Agent worktree");
	await expect(page.getByTestId("change-item")).toHaveCount(2);
	await shot(page, "resources-isolated", "changes-scope");

	await changes.getByTestId("isolated-apply").click();
	await expect
		.poll(() => wire.applies.map((params) => [params.childSessionId, params.mode]))
		.toEqual([[READY, "apply"]]);
	await expect(changes).toHaveAttribute("data-isolated-state", "applied");
	await expect(changes.getByTestId("isolated-state")).toHaveText("Applied");
	await changes.getByTestId("isolated-undo").click();
	await expect(changes).toHaveAttribute("data-isolated-state", "ready");
	expect(wire.applies.at(-1)?.mode).toBe("undo");
});

test("a conflicting Apply opens the dialog with its files; markers apply, Discard asks first", async ({
	page,
}) => {
	const wire = await routeIsolated(page);
	await openIsolatedChat(page);
	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const subagents = pane.getByRole("group", { name: "Subagents" });
	await pane.locator('[data-testid="resources-section-toggle"][data-section="subagent"]').click();
	await row(subagents, CONFLICT).getByRole("treeitem").click();

	const tab = page.getByTestId("resource-tab");
	const header = tab.getByTestId("isolated-changes");
	await expect(header).toHaveAttribute("data-variant", "header");
	await expect(header).toContainText("Ready to apply");
	await shot(tab.locator("> div").first(), "resources-isolated", "detail-header");

	await header.getByTestId("isolated-apply").click();
	const dialog = page.getByTestId("isolated-conflict-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByTestId("isolated-conflict-files")).toHaveText(
		/src\/retry\.ts\s*src\/options\.ts/,
	);
	await shot(dialog, "resources-isolated", "conflict-dialog");
	await expect(header).toHaveAttribute("data-isolated-state", "conflict");
	await dialog.getByTestId("isolated-conflict-markers").click();
	await expect(dialog).toHaveCount(0);
	await expect.poll(() => wire.applies.map((params) => params.mode)).toEqual(["apply", "markers"]);
	await expect(header).toHaveAttribute("data-isolated-state", "applied");

	await row(subagents, READY).getByRole("treeitem").click();
	const readyHeader = page.getByTestId("resource-tab").getByTestId("isolated-changes");
	await readyHeader.getByTestId("isolated-discard").click();
	const confirm = page.getByTestId("isolated-discard-dialog");
	await expect(confirm).toContainText("The 5 changed files are deleted with its worktree.");
	await confirm.getByTestId("isolated-discard-confirm").click();
	await expect.poll(() => wire.discards.map((params) => params.childSessionId)).toEqual([READY]);
	await expect(row(subagents, READY)).toHaveCount(0);
});
