import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	type BreakdownEdit,
	type BreakdownResponse,
	DELEGATE_PARALLEL_TOOL,
	type ParallelBreakdown,
	type SubagentBatch,
	type SubagentBatchMember,
	type ToolResponsePendingDetails,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
} from "@thinkrail/contracts";
import { enterDefaultWorkspace, openFixtureProject, openPersistedChat } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

const MINUTE = 60_000;
const BATCH = "p_00000000cafe";
const CALL = "call-parallel-e2e";
const TREE = "b".repeat(40);
const ARGS = {
	goal: "Add a settings page: an API route, its view and the docs",
	contract:
		'Settings are `{ theme: "light" | "dark" }`, served by GET /api/settings and shown by <SettingsView>.',
	parts: [
		{ title: "API route", task: "Serve the settings.", owns: ["src/api/**"] },
		{ title: "Settings view", task: "Show them.", owns: ["src/ui/**", "src/shared.ts"] },
		{ title: "Shared types", task: "Define the type.", owns: ["src/**/*.ts"] },
		{ title: "Docs", task: "Document the route.", owns: ["docs/settings.md"] },
	],
};

function evaluation(edits?: BreakdownEdit[]): ParallelBreakdown {
	const labels = edits?.map((edit) => edit.label) ?? ["A", "B", "C", "D"];
	return {
		goal: ARGS.goal,
		contract: ARGS.contract,
		parts: labels.map((label) => {
			const index = "ABCD".indexOf(label);
			const part = ARGS.parts[index];
			return {
				label,
				title: part?.title ?? label,
				agent: "worker",
				task: part?.task ?? "",
				model: "anthropic/claude-sonnet-4-5",
				owns: edits?.find((edit) => edit.label === label)?.owns ?? part?.owns ?? [],
				files: label === "D" ? 0 : 4,
				turns: 80,
			};
		}),
		overlaps: labels.includes("C")
			? [
					{ labels: ["A", "C"], files: ["src/api/routes.ts", "src/api/settings.ts"], count: 2 },
					{ labels: ["B", "C"], files: ["src/shared.ts"], count: 1 },
				]
			: [],
		budget: { turns: labels.length * 80, used: 0, limit: 200, max: 400 },
	};
}

function part(
	label: "A" | "B" | "C",
	overrides: Partial<SubagentBatchMember> = {},
): SubagentBatchMember {
	const title = { A: "API route", B: "Settings view", C: "Docs" }[label];
	return {
		label,
		title,
		childSessionId: `0197f000-0000-7000-8000-00000000c00${label.toLowerCase()}`,
		roleName: "worker",
		model: "anthropic/claude-sonnet-4-5",
		status: "completed",
		owns: { A: ["src/api/**"], B: ["src/ui/**"], C: ["docs/settings.md"] }[label],
		checks: [],
		isolated: {
			state: "ready",
			baseTree: TREE,
			headTree: `${label.toLowerCase()}`.repeat(40),
			files: label === "C" ? 1 : 3,
			added: label === "C" ? 24 : 61,
			removed: label === "C" ? 0 : 4,
		},
		usage: {
			input: 30_000,
			output: 5_000,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.21,
			turns: 11,
			contextTokens: 0,
		},
		durationMs: 4 * MINUTE,
		...overrides,
	};
}

interface Wire {
	batch: SubagentBatch | null;
	checks: (BreakdownEdit[] | undefined)[];
	responses: BreakdownResponse[];
	applies: WsParams<"subagentBatch.apply">[];
	push: () => void;
}

async function route(page: Page): Promise<Wire> {
	let push = () => {};
	const wire: Wire = { batch: null, checks: [], responses: [], applies: [], push: () => push() };
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		const answer = (id: string, result: unknown) => send({ id, ok: true, result });
		push = () => {
			if (wire.batch) send({ channel: WS_CHANNELS.subagentBatchChanged, data: wire.batch });
		};
		server.onMessage((message) => browser.send(message));
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			switch (frame.method) {
				case "subagentBatch.checkBreakdown": {
					const params = frame.params as WsParams<"subagentBatch.checkBreakdown">;
					wire.checks.push(params.edits);
					return answer(frame.id, evaluation(params.edits));
				}
				case "session.respondToTool": {
					const params = frame.params as WsParams<"session.respondToTool">;
					wire.responses.push(params.response as BreakdownResponse);
					return answer(frame.id, { ok: true });
				}
				case "subagentBatch.list":
					if (!wire.batch) break;
					return answer(frame.id, [wire.batch]);
				case "subagentBatch.get":
					if (!wire.batch) break;
					return answer(frame.id, wire.batch);
				case "subagentBatch.apply": {
					if (!wire.batch) break;
					const params = frame.params as WsParams<"subagentBatch.apply">;
					wire.applies.push(params);
					wire.batch = applied(wire.batch, params);
					answer(frame.id, wire.batch);
					return wire.push();
				}
			}
			server.send(message);
		});
	});
	return wire;
}

function applied(batch: SubagentBatch, params: WsParams<"subagentBatch.apply">): SubagentBatch {
	const land = (member: SubagentBatchMember): SubagentBatchMember => ({
		...member,
		applied: true,
		isolated: { ...member.isolated, state: "applied", appliedBy: "user" },
	});
	const conflict = (member: SubagentBatchMember): SubagentBatchMember => ({
		...member,
		isolated: { ...member.isolated, state: "conflict", conflicts: ["src/ui/SettingsView.tsx"] },
	});
	const labels = params.labels === "all" ? ["A", "B", "C"] : (params.labels ?? []);
	const members = [...batch.members];
	for (const label of labels) {
		const index = members.findIndex((member) => member.label === label);
		const member = members[index];
		if (!member || member.applied) continue;
		if (label === "B" && params.mode !== "markers") {
			members[index] = conflict(member);
			return { ...batch, members };
		}
		members[index] = land(member);
	}
	const done = members.every((member) => member.applied);
	return {
		...batch,
		members,
		...(done
			? {
					state: "applied" as const,
					integration: [
						{
							command: "bun run typecheck",
							state: "passed" as const,
							durationMs: 9_000,
							output: "ok\n",
						},
						{ command: "bun test", state: "running" as const },
					],
				}
			: {}),
	};
}

function settledBatch(): SubagentBatch {
	return {
		id: BATCH,
		kind: "parallel",
		workspaceId: "routed",
		sessionId: "routed",
		task: ARGS.goal,
		agent: "worker",
		state: "settled",
		blind: false,
		baseTree: TREE,
		checks: ["bun run typecheck", "bun test"],
		order: ["A", "B", "C"],
		contract: ARGS.contract,
		toolCallId: CALL,
		members: [part("A"), part("B", { outOfBounds: ["src/api/routes.ts"] }), part("C")],
		createdAt: Date.now() - 10 * MINUTE,
	};
}

function seed(name: string, result: "pending" | BreakdownResponse): void {
	const now = Date.now();
	const pending: ToolResponsePendingDetails = { kind: "ack" };
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name,
		messages: [
			{
				role: "user",
				text: "Add the settings page; split it if it helps.",
				timestamp: now - 5 * MINUTE,
			},
			{
				role: "assistant",
				content: [{ type: "toolCall", id: CALL, name: DELEGATE_PARALLEL_TOOL, arguments: ARGS }],
				stopReason: "toolUse",
				timestamp: now - 4 * MINUTE,
			},
			{
				role: "toolResult",
				toolCallId: CALL,
				toolName: DELEGATE_PARALLEL_TOOL,
				content: [
					{
						type: "text",
						text:
							result === "pending"
								? "The breakdown is shown to the user."
								: "The user approved 3 parts.",
					},
				],
				details: result === "pending" ? pending : result,
				isError: false,
				timestamp: now - 4 * MINUTE + 500,
			},
		],
	});
}

async function openChat(page: Page, name: string, result: "pending" | BreakdownResponse) {
	await openFixtureProject(page);
	seed(name, result);
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, name);
	await expect(page.getByTestId("chat-toolbar")).toBeVisible();
}

test("the breakdown card shows an overlap and the budget projection; Edit removes a part and Approve and raise sends it", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1400, height: 1500 });
	const wire = await route(page);
	await openChat(page, "Settings page in parallel", "pending");
	const card = page.getByTestId("breakdown-card");
	await expect(card).toHaveAttribute("data-state", "open");
	await expect(card.getByTestId("breakdown-part")).toHaveCount(4);
	await expect(card.getByTestId("breakdown-contract")).toContainText("GET /api/settings");
	await expect(card.getByTestId("breakdown-overlap")).toHaveCount(2);
	await expect(card.getByTestId("breakdown-overlap").first()).toHaveText(
		"A and C both own src/api/routes.ts, src/api/settings.ts",
	);
	await expect(card.getByTestId("breakdown-budget")).toHaveText(
		"Turns: 4 × 80 = 320 > 200, this request's subagent budget",
	);
	await expect(card.getByTestId("breakdown-approve")).toBeDisabled();
	await expect(card).toContainText("Your input is needed");
	await shot(card, "parallel-writes", "breakdown-overlap");

	await card.getByTestId("breakdown-edit").click();
	await card.locator('[data-label="C"]').getByTestId("breakdown-remove").click();
	await expect(card.getByTestId("breakdown-overlap")).toHaveCount(0);
	await expect(card.getByTestId("breakdown-budget")).toHaveText(
		"Turns: 3 × 80 = 240 > 200, this request's subagent budget",
	);
	await expect(card.getByTestId("breakdown-approve")).toBeEnabled();
	await expect(card.getByTestId("breakdown-approve-raise")).toHaveText(
		"Approve and raise budget to 240",
	);
	expect(wire.checks.at(-1)).toEqual([
		{ label: "A", owns: ["src/api/**"] },
		{ label: "B", owns: ["src/ui/**", "src/shared.ts"] },
		{ label: "D", owns: ["docs/settings.md"] },
	]);
	await shot(card, "parallel-writes", "breakdown-edited");
	await card.getByTestId("breakdown-approve-raise").click();
	await expect.poll(() => wire.responses.length).toBe(1);
	expect(wire.responses[0]).toEqual({
		decision: "approve",
		parts: [
			{ label: "A", owns: ["src/api/**"] },
			{ label: "B", owns: ["src/ui/**", "src/shared.ts"] },
			{ label: "D", owns: ["docs/settings.md"] },
		],
		raiseTo: 240,
	});
});

test("the Integration tab lists parts in order; Apply all confirms the stray, stops at the conflict, then lands the rest", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1500, height: 1100 });
	const wire = await route(page);
	wire.batch = settledBatch();
	await openChat(page, "Settings parts", {
		decision: "approve",
		parts: [
			{ label: "A", owns: ["src/api/**"] },
			{ label: "B", owns: ["src/ui/**"] },
			{ label: "C", owns: ["docs/settings.md"] },
		],
	});
	const card = page.getByTestId("breakdown-card");
	await expect(card).toHaveAttribute("data-state", "approve");
	await card.getByTestId("breakdown-open").click();

	const pane = page.getByTestId("integration-pane");
	await expect(pane).toBeVisible();
	await expect(page.locator('[data-testid="editor-tab"][data-active="true"]')).toContainText(
		"Parallel · 3 parts",
	);
	await expect(pane.getByTestId("integration-row")).toHaveCount(3);
	await expect(pane.getByTestId("integration-row").nth(1)).toHaveAttribute("data-label", "B");
	await expect(pane.locator('[data-label="B"] [data-testid="integration-stray"]')).toHaveText(
		"Changed files it does not own: src/api/routes.ts",
	);
	await shot(page.getByTestId("resource-tab"), "parallel-writes", "integration-tab");

	await pane.getByTestId("integration-apply-all").click();
	const stray = page.getByTestId("integration-stray-dialog");
	await expect(stray).toBeVisible();
	await stray.getByTestId("integration-stray-confirm").click();
	const conflict = page.getByTestId("isolated-conflict-dialog");
	await expect(conflict).toBeVisible();
	await expect(conflict.getByTestId("isolated-conflict-files")).toHaveText(
		"src/ui/SettingsView.tsx",
	);
	expect(wire.applies.map((params) => [params.labels, params.confirmOutOfBounds])).toEqual([
		["all", true],
	]);
	await expect(pane.locator('[data-label="A"]').first()).toHaveAttribute("data-apply", "applied");
	await expect(pane.locator('[data-label="B"]').first()).toHaveAttribute("data-apply", "conflict");
	await expect(pane.locator('[data-label="C"]').first()).toHaveAttribute("data-apply", "waiting");
	await shot(page, "parallel-writes", "conflict-stop");
	await conflict.getByRole("button", { name: "Decide later" }).click();
	await expect(conflict).toHaveCount(0);
	await expect(pane.getByTestId("integration-apply-all")).toHaveText("Apply the rest in order");

	await pane.locator('[data-label="B"]').first().getByTestId("integration-resolve").click();
	await page
		.getByTestId("isolated-conflict-dialog")
		.getByTestId("isolated-conflict-markers")
		.click();
	await expect(pane.locator('[data-label="B"]').first()).toHaveAttribute("data-apply", "applied");
	await pane.getByTestId("integration-apply-all").click();
	await expect(pane).toHaveAttribute("data-state", "applied");
	await expect(pane.getByTestId("integration-checks").getByTestId("batch-check")).toHaveCount(2);
	await expect(pane.getByTestId("integration-status")).toHaveText(
		"Applied in order; running the integration checks in your workspace…",
	);
	expect(wire.applies.map((params) => [params.labels, params.mode])).toEqual([
		["all", "apply"],
		[["B"], "markers"],
		["all", "apply"],
	]);
	await shot(page.getByTestId("resource-tab"), "parallel-writes", "integration-applied");
});
