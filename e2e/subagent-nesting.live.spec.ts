import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SessionResources, SubagentResourceSummary, Workspace } from "@thinkrail/contracts";
import { openWorkspaceChat, revealWorkbenchTool, waitForAgentSettled } from "./fixtures/app";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { E2eWire } from "./fixtures/wire";

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

async function send(page: Page, prompt: string): Promise<void> {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

function findFile(dir: string, suffix: string): string | undefined {
	let entries: { name: string; isDirectory(): boolean }[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return undefined;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			const found = findFile(path, suffix);
			if (found) return found;
		} else if (entry.name.endsWith(suffix)) return path;
	}
	return undefined;
}

function transcriptEntries(sessionId: string): Record<string, unknown>[] {
	const file = findFile(join(E2E_PI_AGENT_DIR, "sessions"), `_${sessionId}.jsonl`);
	if (!file) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

interface Tree {
	workspace: Workspace;
	root: string;
	resources(): Promise<SessionResources>;
	subagents(): Promise<SubagentResourceSummary[]>;
}

async function openTree(page: Page): Promise<{ tree: Tree; wire: E2eWire }> {
	const workspace = await openWorkspaceChat(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const root = await rootSessionId(page);
	const resources = () =>
		wire.request("session.resources", { workspaceId: workspace.id, sessionId: root });
	const tree: Tree = {
		workspace,
		root,
		resources,
		subagents: async () => (await resources()).subagents,
	};
	return { tree, wire };
}

test("a worker's scout runs at depth 2 under the chat and its spend lands on the chat", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(420_000);
	const { tree, wire } = await openTree(page);
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "worker" and this task: "Call the Agent tool once with subagent_type \\"scout\\" and task \\"Reply with exactly: NEST-SCOUT-MARKER\\". When it returns, reply with exactly the scout\'s report." After it returns, reply with the single word done. Do not call any other tool.',
		);
		await waitForAgentSettled(page, 360_000);
		const subagents = await tree.subagents();
		const worker = subagents.find((row) => row.roleName === "worker");
		const scout = subagents.find((row) => row.roleName === "scout");
		expect(worker).toBeDefined();
		expect(worker?.spawnedBy).toBeUndefined();
		expect(scout).toMatchObject({
			parentSessionId: tree.root,
			spawnedBy: worker?.childSessionId,
			depth: 2,
			status: "completed",
		});
		const transcript = await wire.request("subagent.getTranscript", {
			workspaceId: tree.workspace.id,
			parentSessionId: tree.root,
			childSessionId: scout?.childSessionId ?? "",
		});
		expect(JSON.stringify(transcript.messages)).toContain("NEST-SCOUT-MARKER");
		const notes = transcriptEntries(tree.root).flatMap((entry) =>
			entry.type === "usage" && entry.kind === "subagent" ? [entry.note] : [],
		);
		expect(notes).toContain(worker?.childSessionId);
		expect(notes).toContain(scout?.childSessionId);

		await revealWorkbenchTool(page, "resources");
		const pane = page.getByTestId("resources-pane");
		const subagentRows = pane.getByRole("group", { name: "Subagents" });
		await pane.locator('[data-testid="resources-section-toggle"][data-section="subagent"]').click();
		const workerRow = subagentRows.locator(`[data-resource-id="${worker?.childSessionId}"]`);
		await expect(workerRow.getByRole("treeitem")).toHaveAttribute("aria-expanded", "false");
		await workerRow.getByTestId("resource-twisty").click();
		const scoutRow = subagentRows.locator(`[data-resource-id="${scout?.childSessionId}"]`);
		await expect(scoutRow).toHaveAttribute("data-level", "2");
		await expect(scoutRow.getByRole("treeitem")).toHaveAttribute("aria-level", "2");
		const order = await subagentRows
			.locator("[data-resource-id]")
			.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-resource-id")));
		expect(order.indexOf(scout?.childSessionId ?? "")).toBe(
			order.indexOf(worker?.childSessionId ?? "") + 1,
		);

		await workerRow.getByRole("treeitem").click();
		const tab = page.getByTestId("resource-tab");
		const workerTranscript = tab.getByTestId("subagent-transcript");
		await expect(workerTranscript).toContainText("NEST-SCOUT-MARKER", { timeout: 30_000 });
		const open = workerTranscript.getByTestId("agent-open-transcript");
		if (!(await open.isVisible()))
			await workerTranscript.getByRole("button", { name: /^Agent scout/ }).click();
		await open.click();
		await expect(scoutRow).toHaveAttribute("data-selected", "true");
		await expect(tab.getByTestId("resource-breadcrumb")).toContainText("worker");
		await expect(tab.getByTestId("subagent-transcript")).toContainText("NEST-SCOUT-MARKER");
	} finally {
		wire.close();
	}
});

test("stopping the worker stops the subagent it started", { tag: "@agent" }, async ({ page }) => {
	test.setTimeout(420_000);
	const { tree, wire } = await openTree(page);
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "worker", spawn_agents ["worker"], run_in_background true, and this task: "Call the Agent tool once with subagent_type \\"worker\\" and task \\"Run the bash command sleep 240, then reply DONE.\\". Then reply with its report." Then reply with the single word started. Do not call get_subagent_result.',
		);
		await expect
			.poll(async () => (await tree.subagents()).find((row) => row.depth === 2)?.status, {
				timeout: 300_000,
			})
			.toBe("running");
		const worker = (await tree.subagents()).find((row) => row.spawnedBy === undefined);
		if (!worker) throw new Error("Expected the worker");
		await wire.request("subagent.stop", {
			workspaceId: tree.workspace.id,
			parentSessionId: tree.root,
			childSessionId: worker.childSessionId,
		});
		await expect
			.poll(
				async () =>
					(await tree.subagents()).map(
						(row) => `${row.depth ?? 1}:${row.status}:${row.abortReason}`,
					),
				{ timeout: 60_000 },
			)
			.toEqual(expect.arrayContaining(["1:aborted:user", "2:aborted:user"]));
	} finally {
		wire.close();
	}
});

test("a worker's background command stops when the worker finishes", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(420_000);
	const { tree, wire } = await openTree(page);
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "worker" and this task: "Call background_command once with action start, name nest-watch and command \\"sleep 300\\". After it acknowledges the start, reply with exactly WORKER-STARTED." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 360_000);
		const worker = (await tree.subagents()).find((row) => row.roleName === "worker");
		await expect
			.poll(
				async () =>
					(await tree.resources()).commands.find((command) => command.name === "nest-watch"),
				{ timeout: 60_000 },
			)
			.toMatchObject({
				sessionId: tree.root,
				ownerSessionId: worker?.childSessionId,
				status: "stopped",
			});
	} finally {
		wire.close();
	}
});

test("when the request's budget runs out the chat is told how to continue", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(420_000);
	const { tree, wire } = await openTree(page);
	try {
		await wire.request("settings.update", { config: { subagentTreeTurns: 2 } });
		await send(
			page,
			'Call the Agent tool once with subagent_type "worker" and this task: "Run the bash command echo step five separate times, one tool call per turn, then reply DONE." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 360_000);
		await expect
			.poll(
				() =>
					transcriptEntries(tree.root).some(
						(entry) =>
							entry.type === "custom_message" &&
							entry.customType === "subagent-budget" &&
							String(entry.content).includes("tree_budget_turns"),
					),
				{ timeout: 30_000 },
			)
			.toBe(true);
	} finally {
		await wire.request("settings.update", { config: { subagentTreeTurns: 200 } }).catch(() => {});
		wire.close();
	}
});
