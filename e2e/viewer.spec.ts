import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ToolResponsePendingDetails } from "@thinkrail/contracts";
import type {
	AskUserQuestionArgs,
	AskUserQuestionResult,
} from "@thinkrail/pi-ask-user-question/core";
import {
	defaultWorkspaceRow,
	hideAuxiliaryWorkbench,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { joinAsGuest } from "./fixtures/guests";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_707_000_000_000;
const ANSWERED = "Answered after a restart";
const STOPPED = "Stopped by an error";
const PLANNED = "Plan in progress";

const question = {
	questions: [
		{
			question: "Which rollout should we use?",
			header: "Rollout",
			options: [
				{ label: "Staged", description: "One team at a time." },
				{ label: "All at once", description: "Everyone on Monday." },
			],
		},
	],
} satisfies AskUserQuestionArgs;
const result: AskUserQuestionResult = {
	answers: [
		{
			questionIndex: 0,
			question: "Which rollout should we use?",
			kind: "option",
			answer: "Staged",
		},
	],
	cancelled: false,
};

function seedChats(): void {
	const repo = realpathSync(E2E_FIXTURE_REPO);
	const pending: ToolResponsePendingDetails = { kind: "ack" };
	const suggestions = ["Run the full test suite", "Open a pull request"];
	seedWorkspaceSession(repo, {
		name: ANSWERED,
		messages: [
			{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "ask-1", name: "ask_user_question", arguments: question },
				],
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "ask-1",
				toolName: "ask_user_question",
				content: [{ type: "text", text: "Questions shown to the user; awaiting an answer." }],
				details: pending,
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
			{
				role: "custom",
				customType: "tool-response",
				text: "Staged",
				details: { toolCallId: "ask-1", response: result },
				timestamp: BASE_TS + 3_000,
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "A staged rollout it is." },
					{
						type: "toolCall",
						id: "suggest-1",
						name: "suggest_next_steps",
						arguments: { suggestions },
					},
				],
				stopReason: "toolUse",
				timestamp: BASE_TS + 4_000,
			},
			{
				role: "toolResult",
				toolCallId: "suggest-1",
				toolName: "suggest_next_steps",
				content: [{ type: "text", text: "Saved." }],
				details: { suggestions },
				isError: false,
				timestamp: BASE_TS + 5_000,
			},
		],
	});
	seedWorkspaceSession(repo, {
		name: STOPPED,
		messages: [
			{ role: "user", text: "Deploy it.", timestamp: BASE_TS + 10_000 },
			{
				role: "assistant",
				content: [],
				stopReason: "error",
				errorMessage: "The model provider is unavailable.",
				timestamp: BASE_TS + 11_000,
			},
		],
	});
	const planned = seedWorkspaceSession(repo, {
		name: PLANNED,
		messages: [
			{ role: "user", text: "Fix the reminders.", timestamp: BASE_TS + 20_000 },
			{ role: "assistant", text: "Looking into the sender.", timestamp: BASE_TS + 21_000 },
		],
	});
	const todos = join(repo, ".thinkrail", "context", "todos");
	mkdirSync(todos, { recursive: true });
	const at = "2026-01-01T00:00:00Z";
	writeFileSync(
		join(todos, `${planned.id}.json`),
		JSON.stringify({
			version: 6,
			todos: [
				{
					id: "p1",
					title: "Send each reminder once",
					status: "pending",
					origin: "agent",
					createdAt: at,
					updatedAt: at,
				},
			],
			groups: [],
		}),
	);
}

async function showChat(page: Page, title: string) {
	await openPersistedChat(page, title);
	await page
		.locator('[data-testid="editor-tab"][data-kind="chat"]')
		.filter({ hasText: title })
		.click();
}

async function openPlan(page: Page) {
	await showChat(page, PLANNED);
	await revealWorkbenchTool(page, "plan");
	const rail = page.getByTestId("plan-rail-pane");
	await expect(rail).toContainText("Send each reminder once");
	await rail.getByTestId("todo-open-plan").click();
	const plan = page.getByTestId("plan-pane");
	await expect(plan).toContainText("Send each reminder once");
	return plan;
}

test("a viewer reads how a question was answered and is offered no action the host would refuse", {
	tag: "@dev-seam",
}, async ({ browser, page }) => {
	await openFixtureProject(page);
	seedChats();
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("viewer.spec needs the project's host baseURL");
	const guest = await joinAsGuest(browser, Number(new URL(baseURL).port), "viewer", "Vera");
	try {
		const viewer = guest.page;
		await viewer.getByTestId("project-item").first().click();
		await defaultWorkspaceRow(viewer).click();
		await hideAuxiliaryWorkbench(viewer);

		await showChat(viewer, ANSWERED);
		await expect(viewer.getByText("A staged rollout it is.")).toBeVisible();
		await shot(viewer.getByTestId("chat-view"), "viewer", "answered");
		await expect(viewer.getByTestId("ask-receipt-toggle")).toBeVisible();
		await expect(viewer.getByTestId("ask-read-only")).toHaveCount(0);
		await expect(viewer.getByTestId("composer-suggestion")).toHaveCount(0);

		await showChat(viewer, STOPPED);
		await expect(viewer.getByText("The model provider is unavailable.")).toBeVisible();
		await expect(viewer.getByTestId("agent-try-again")).toHaveCount(0);

		const plan = await openPlan(viewer);
		await shot(plan, "viewer", "plan");
		await expect(plan.getByTestId("plan-session-chat")).toHaveCount(0);
		await expect(plan.getByTestId("plan-add-task")).toHaveCount(0);
	} finally {
		await guest.leave();
	}
});
