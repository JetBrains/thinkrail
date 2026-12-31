import { expect, type Page, test } from "@playwright/test";
import type { SubagentQuestionSummary } from "@thinkrail/contracts";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";

function observeQuestions(page: Page): () => SubagentQuestionSummary[] {
	const latest = new Map<string, SubagentQuestionSummary>();
	page.on("websocket", (socket) => {
		socket.on("framereceived", ({ payload }) => {
			const text = payload.toString();
			if (!text.includes('"questions"')) return;
			const frame = JSON.parse(text) as {
				result?: { subagents?: { questions?: SubagentQuestionSummary[] }[] };
			};
			for (const child of frame.result?.subagents ?? [])
				for (const question of child.questions ?? []) latest.set(question.questionId, question);
		});
	});
	return () => [...latest.values()];
}

async function completionText(page: Page, marker: RegExp): Promise<void> {
	const result = page.getByTestId("subagent-completion").last();
	await expect(result).toBeVisible({ timeout: 240_000 });
	await result.getByTestId("background-result-toggle").click();
	await expect(result.getByTestId("background-result-body")).toContainText(marker);
}

test("a worker asks its parent and the parent's answer reaches it", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(420_000);
	const questions = observeQuestions(page);
	await openWorkspaceChat(page);
	await page
		.getByTestId("chat-input")
		.fill(
			"Call the Agent tool exactly once with subagent_type \"worker\" and this task: \"Do not read or edit any files. Your first tool call must be ask_parent with the question 'Which colour should I report?' and the options ['Teal', 'Amber']. After you get the answer, reply with exactly COLOUR- followed by the answer in upper case, and nothing else.\" When the worker asks you its question, answer it with answer_subagent and the answer Teal. Call no other tool. When the worker's report arrives, reply with exactly PARENT-DONE.",
		);
	await page.getByTestId("chat-send").click();

	await expect
		.poll(
			() =>
				questions().some(
					(question) =>
						question.question.includes("colour") &&
						question.state === "answered" &&
						question.answeredBy === "parent" &&
						/teal/i.test(question.answer ?? ""),
				),
			{ timeout: 240_000 },
		)
		.toBe(true);
	await completionText(page, /COLOUR-TEAL/);
	await waitForAgentSettled(page, 240_000);
});

test("a user-routed question docks in the chat and the user's answer reaches the subagent", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(420_000);
	const questions = observeQuestions(page);
	await openWorkspaceChat(page);
	await page
		.getByTestId("chat-input")
		.fill(
			"@worker Do not read or edit any files. Your first tool call must be ask_user with the question 'Which fruit should I report?' and the options ['Apple', 'Pear']. After you get the answer, reply with exactly FRUIT- followed by the answer in upper case, and nothing else.",
		);
	await expect(page.getByTestId("chat-send")).toHaveAttribute("aria-label", "Start worker");
	await page.getByTestId("chat-input").press("Enter");

	const dock = page.getByTestId("subagent-question-dock");
	await expect(dock).toBeVisible({ timeout: 240_000 });
	await expect(dock.getByTestId("subagent-question-path")).toHaveText("worker asks");
	await expect(page.getByTestId("island-bubble-subagents")).toHaveAttribute(
		"data-attention",
		"true",
	);
	const card = dock.getByTestId("ask-user-question");
	await expect(card.getByTestId("ask-question-text")).toContainText("fruit");
	await card.getByTestId("ask-option").filter({ hasText: "Pear" }).click();
	await card.getByTestId("ask-submit").click();
	await expect(dock).toHaveCount(0, { timeout: 30_000 });

	await completionText(page, /FRUIT-PEAR/);
	expect(
		questions().some(
			(question) =>
				question.route === "user" && question.answeredBy === "user" && question.answer === "Pear",
		),
	).toBe(true);
	await waitForAgentSettled(page, 240_000);
});
