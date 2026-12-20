import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	type SessionResources,
	type SubagentBatch,
	type SubagentBatchMember,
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
const BATCH = "b_00000000beef";
const CHILD = {
	A: "0197f000-0000-7000-8000-00000000b00a",
	B: "0197f000-0000-7000-8000-00000000b00b",
} as const;
const BASE = "a".repeat(40);
const HEAD = { A: "1".repeat(40), B: "2".repeat(40) } as const;
const CHECKS = ["bun test", "bun run lint"];
const TASK = "Make the retry option configurable";

interface BatchWire {
	batch: SubagentBatch | null;
	starts: WsParams<"subagentBatch.startBestOf">[];
	applies: WsParams<"subagentBatch.apply">[];
	reveals: number;
	statuses: WsParams<"git.status">[];
	push: () => void;
}

function member(
	label: "A" | "B",
	model: string,
	overrides: Partial<SubagentBatchMember> = {},
): SubagentBatchMember {
	const lint = label === "A" ? "passed" : "failed";
	return {
		label,
		childSessionId: CHILD[label],
		roleName: "worker",
		model,
		status: "completed",
		isolated: {
			state: "ready",
			baseTree: BASE,
			headTree: HEAD[label],
			files: label === "A" ? 3 : 2,
			added: label === "A" ? 42 : 18,
			removed: label === "A" ? 7 : 4,
		},
		changes:
			label === "A"
				? [
						{ path: "src/retry.ts", status: "modified", added: 30, removed: 7 },
						{ path: "src/options.ts", status: "modified", added: 8, removed: 0 },
						{ path: "src/retry.test.ts", status: "added", added: 4, removed: 0 },
					]
				: [
						{ path: "src/retry.ts", status: "modified", added: 14, removed: 4 },
						{ path: "docs/retry.md", status: "added", added: 4, removed: 0 },
					],
		checks: [
			{
				command: "bun test",
				state: "failed",
				output: "error: Cannot find module 'left-pad'\n",
				durationMs: 4_200,
			},
			{
				command: "bun run lint",
				state: lint,
				output: lint === "passed" ? "Checked 120 files.\n" : "src/retry.ts:3 unused import\n",
				durationMs: 2_100,
			},
		],
		usage: {
			input: 40_000,
			output: 6_000,
			cacheRead: 0,
			cacheWrite: 0,
			cost: label === "A" ? 0.412 : 0.236,
			turns: label === "A" ? 14 : 9,
			contextTokens: 0,
		},
		durationMs: label === "A" ? 6 * MINUTE : 4 * MINUTE,
		...overrides,
	};
}

function blind(batch: SubagentBatch): SubagentBatch {
	return batch.blind
		? { ...batch, members: batch.members.map(({ model: _model, ...rest }) => rest) }
		: batch;
}

function summary(sessionId: string, value: SubagentBatchMember): SubagentResourceSummary {
	return {
		childSessionId: value.childSessionId ?? "",
		parentSessionId: sessionId,
		roleName: "worker",
		task: TASK,
		status: value.status === "running" ? "running" : "completed",
		createdAt: new Date(Date.now() - 10 * MINUTE).toISOString(),
		detached: true,
		startedBy: "user",
		...(value.durationMs !== undefined ? { durationMs: value.durationMs } : {}),
		...(value.isolated ? { isolated: value.isolated } : {}),
		batch: { id: BATCH, kind: "best-of", label: value.label },
	};
}

async function routeBatches(page: Page): Promise<BatchWire> {
	let push = () => {};
	const wire: BatchWire = {
		batch: null,
		starts: [],
		applies: [],
		reveals: 0,
		statuses: [],
		push: () => push(),
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		const answer = (id: string, result: unknown) => send({ id, ok: true, result });
		push = () => {
			if (!wire.batch) return;
			send({ channel: WS_CHANNELS.subagentBatchChanged, data: blind(wire.batch) });
			send({
				channel: WS_CHANNELS.sessionResourcesChanged,
				data: { workspaceId: wire.batch.workspaceId, sessionId: wire.batch.sessionId },
			});
		};
		const fixture = realpathSync(E2E_FIXTURE_REPO);
		const withChecks = (value: unknown): unknown => {
			if (Array.isArray(value)) return value.map(withChecks);
			if (!value || typeof value !== "object") return value;
			const record = value as Record<string, unknown>;
			const project =
				typeof record.slug === "string" &&
				typeof record.path === "string" &&
				realpathSync(record.path) === fixture;
			const patched = Object.fromEntries(
				Object.entries(record).map(([key, entry]) => [key, withChecks(entry)]),
			);
			return project ? { ...patched, checkCommands: CHECKS } : patched;
		};
		server.onMessage((message) => {
			const text = message.toString();
			browser.send(text.includes(fixture) ? JSON.stringify(withChecks(JSON.parse(text))) : message);
		});
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			switch (frame.method) {
				case "subagentBatch.startBestOf": {
					const params = frame.params as WsParams<"subagentBatch.startBestOf">;
					wire.starts.push(params);
					wire.batch = {
						id: BATCH,
						kind: "best-of",
						workspaceId: params.workspaceId,
						sessionId: params.sessionId,
						task: params.task ?? "",
						agent: params.agent,
						state: "preparing",
						blind: true,
						checks: params.checks,
						members: [
							{ label: "A", roleName: params.agent, status: "preparing", checks: [] },
							{ label: "B", roleName: params.agent, status: "pending", checks: [] },
						],
						createdAt: Date.now(),
					};
					return answer(frame.id, blind(wire.batch));
				}
				case "subagentBatch.get":
					return wire.batch
						? answer(frame.id, blind(wire.batch))
						: send({ id: frame.id, ok: false, error: "gone", errorCode: "BATCH_NOT_FOUND" });
				case "subagentBatch.reveal":
					if (!wire.batch) break;
					wire.reveals++;
					wire.batch = { ...wire.batch, blind: false };
					answer(frame.id, wire.batch);
					return wire.push();
				case "subagentBatch.apply": {
					if (!wire.batch) break;
					const params = frame.params as WsParams<"subagentBatch.apply">;
					wire.applies.push(params);
					const conflict = params.label === "A" && (params.mode ?? "apply") === "apply";
					wire.batch = {
						...wire.batch,
						blind: false,
						...(conflict ? {} : { state: "applied" as const, winner: params.label }),
						members: wire.batch.members.map((candidate) =>
							candidate.label !== params.label
								? conflict
									? candidate
									: {
											...candidate,
											isolated: { ...candidate.isolated, state: "discarded" as const },
										}
								: {
										...candidate,
										...(conflict ? {} : { applied: true as const }),
										isolated: conflict
											? { ...candidate.isolated, state: "conflict", conflicts: ["src/retry.ts"] }
											: { ...candidate.isolated, state: "applied", appliedBy: "user" },
									},
						),
					};
					answer(frame.id, wire.batch);
					return wire.push();
				}
				case "session.resources": {
					if (!wire.batch) break;
					const scope = frame.params as WsParams<"session.resources">;
					const result: SessionResources = {
						...scope,
						commands: [],
						subagents: wire.batch.members
							.filter((candidate) => candidate.childSessionId)
							.map((candidate) => summary(scope.sessionId, candidate)),
						history: {
							commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
							subagents: { done: 2, failed: 0, stopped: 0, interrupted: 0 },
						},
					};
					return answer(frame.id, result);
				}
				case "git.status": {
					const params = frame.params as WsParams<"git.status">;
					if (params.scope?.kind !== "isolated") break;
					wire.statuses.push(params);
					return answer(frame.id, {
						branch: "main",
						changes: [{ path: "src/retry.ts", status: "modified", added: 14, removed: 4 }],
					});
				}
			}
			server.send(message);
		});
	});
	return wire;
}

async function openChat(page: Page): Promise<void> {
	await openFixtureProject(page);
	const now = Date.now();
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Retry options",
		messages: [
			{ role: "user", text: "Where is the retry option read?", timestamp: now - 30 * MINUTE },
			{ role: "assistant", text: "In src/options.ts.", timestamp: now - 29 * MINUTE },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Retry options");
	await expect(page.getByTestId("chat-toolbar")).toBeVisible();
}

function settle(wire: BatchWire): void {
	if (!wire.batch) throw new Error("no batch");
	wire.batch = {
		...wire.batch,
		state: "settled",
		baseTree: BASE,
		members: [member("A", "anthropic/claude-sonnet-4-5"), member("B", "openai/gpt-5")],
	};
	wire.push();
}

test("/best-of opens the dialog; the Compare tab shows blind columns, checks, the file matrix and reveals models", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1600, height: 1000 });
	const wire = await routeBatches(page);
	await openChat(page);

	await page.getByTestId("chat-input").fill(`/best-of ${TASK}`);
	await page.getByTestId("chat-input").press("Enter");
	const dialog = page.getByTestId("best-of-dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByTestId("best-of-task")).toHaveValue(TASK);
	await expect(dialog.getByTestId("best-of-agent")).toHaveAttribute("data-agent", "worker");
	await expect(dialog.getByTestId("best-of-model")).toHaveCount(3);
	await expect(dialog.getByTestId("best-of-check")).toHaveCount(2);
	await expect(dialog.getByTestId("best-of-cost")).toContainText("3 ×");
	await shot(dialog, "best-of", "dialog");
	await dialog.getByTestId("best-of-count-2").click();
	await dialog.locator('[data-check="bun run lint"]').click();
	await dialog.getByTestId("best-of-start").click();
	await expect(dialog).toHaveCount(0);
	expect(wire.starts).toHaveLength(1);
	expect(wire.starts[0]).toMatchObject({ agent: "worker", task: TASK, checks: ["bun test"] });
	expect(wire.starts[0]?.candidates).toHaveLength(2);

	const pane = page.getByTestId("batch-pane");
	await expect(pane).toBeVisible();
	await expect(pane).toHaveAttribute("data-state", "preparing");
	await expect(pane.locator('[data-label="A"] [data-testid="batch-candidate-state"]')).toHaveText(
		"Preparing worktree",
	);
	await expect(page.locator('[data-testid="editor-tab"][data-active="true"]')).toContainText(
		"Best of 2",
	);

	settle(wire);
	await expect(pane).toHaveAttribute("data-state", "settled");
	await expect(pane.getByTestId("batch-column")).toHaveCount(2);
	await expect(pane.getByTestId("batch-model").first()).toHaveText("Model hidden until you reveal");
	await expect(pane).not.toContainText("claude-sonnet");
	await expect(pane.locator('[data-label="A"]').first()).toHaveAttribute("data-leader", "true");
	await expect(pane.getByTestId("batch-environment")).toContainText("bun test");
	await expect(pane.getByTestId("batch-file-row")).toHaveCount(4);
	await expect(pane.getByTestId("batch-file-row").first()).toHaveAttribute(
		"data-path",
		"src/retry.ts",
	);
	await shot(page.getByTestId("resource-tab"), "best-of", "compare-blind");
	await shot(pane.getByTestId("batch-file-matrix"), "best-of", "file-matrix");

	await pane
		.locator('[data-label="B"] [data-testid="batch-check"][data-command="bun run lint"] button')
		.click();
	await expect(page.getByTestId("batch-check-output")).toContainText("unused import");
	await page.keyboard.press("Escape");

	await pane.locator('[data-label="B"]').first().getByTestId("batch-review").click();
	await expect.poll(() => wire.statuses.length).toBeGreaterThan(0);
	expect(wire.statuses[0]?.scope).toMatchObject({
		kind: "isolated",
		childSessionId: CHILD.B,
		candidate: { label: "B" },
	});
	await expect(page.getByTestId("changes-scope-label")).toHaveText("Candidate B");

	await revealWorkbenchTool(page, "resources");
	const resources = page.getByTestId("resources-pane");
	await resources
		.locator('[data-testid="resources-section-toggle"][data-section="subagent"]')
		.click();
	const group = resources.locator(`[data-resource-id="batch:${BATCH}"]`);
	await expect(group).toContainText("Best of 2");
	await expect(group).toContainText(TASK);
	await expect(group.getByTestId("resource-descendants")).toBeVisible();
	await group.getByTestId("resource-twisty").click();
	await expect(resources.locator(`[data-resource-id="${CHILD.A}"]`)).toContainText("Candidate A");
	await shot(resources, "best-of", "resources-group");
	await group.getByRole("treeitem").click();
	await expect(page.getByTestId("batch-pane")).toBeVisible();

	await page.getByTestId("batch-reveal").click();
	await expect(page.getByTestId("batch-pane")).not.toHaveAttribute("data-blind", "true");
	await expect(page.locator('[data-label="A"] [data-testid="batch-model"]').first()).toHaveText(
		"anthropic/claude-sonnet-4-5",
	);
	expect(wire.reveals).toBe(1);
	await shot(page.getByTestId("resource-tab"), "best-of", "compare-revealed");
});

test("Apply winner: a conflict opens the dialog and discards nothing; the next apply lands and settles the batch", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1600, height: 1000 });
	const wire = await routeBatches(page);
	await openChat(page);
	await page.getByTestId("chat-input").fill(`/best-of ${TASK}`);
	await page.getByTestId("chat-input").press("Enter");
	await page.getByTestId("best-of-dialog").getByTestId("best-of-count-2").click();
	await page.getByTestId("best-of-start").click();
	const pane = page.getByTestId("batch-pane");
	await expect(pane).toBeVisible();
	settle(wire);
	await expect(pane).toHaveAttribute("data-state", "settled");

	await pane.locator('[data-label="A"]').first().getByTestId("batch-apply").click();
	const conflict = page.getByTestId("isolated-conflict-dialog");
	await expect(conflict).toBeVisible();
	await expect(conflict.getByTestId("isolated-conflict-files")).toHaveText("src/retry.ts");
	await expect(conflict.getByTestId("isolated-conflict-discard")).toHaveCount(0);
	await shot(conflict, "best-of", "conflict-dialog");
	await conflict.getByRole("button", { name: "Decide later" }).click();
	await expect(conflict).toHaveCount(0);
	expect(wire.applies.map((params) => [params.label, params.mode])).toEqual([["A", "apply"]]);
	await expect(pane).toHaveAttribute("data-state", "settled");
	await expect(pane.locator('[data-label="A"]').first().getByTestId("batch-apply")).toHaveText(
		"Resolve A…",
	);
	await expect(pane.locator('[data-label="B"] [data-testid="batch-model"]').first()).toHaveText(
		"openai/gpt-5",
	);

	await pane.locator('[data-label="B"]').first().getByTestId("batch-apply").click();
	await expect(pane).toHaveAttribute("data-state", "applied");
	await expect(pane.getByTestId("batch-status")).toHaveText(
		"Applied B; the other candidates were discarded.",
	);
	await expect(pane.locator('[data-label="B"]').first()).toHaveAttribute("data-applied", "true");
	await expect(pane.getByTestId("batch-apply")).toHaveCount(0);
	await expect(pane.getByTestId("batch-discard")).toHaveCount(0);
	expect(wire.applies.map((params) => [params.label, params.mode])).toEqual([
		["A", "apply"],
		["B", "apply"],
	]);
	await shot(page.getByTestId("resource-tab"), "best-of", "compare-applied");
});
