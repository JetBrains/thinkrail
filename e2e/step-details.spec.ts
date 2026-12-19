import { realpathSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	pressPlatformShortcut,
} from "./fixtures/app";
import { moveMouseToChatViewport, waitForScrollStability } from "./fixtures/chatScroll";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_700_500_000_000;
const repoCwd = () => realpathSync(E2E_FIXTURE_REPO);
const usage = {
	input: 10,
	output: 10,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 20,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

test("the step-details setting opens thinking and tool steps without a manual toggle", async ({
	page,
}) => {
	await openFixtureProject(page);
	seedWorkspaceSession(repoCwd(), {
		name: "expanded steps",
		messages: [
			{ role: "user", text: "Check the watcher output.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Inspect the watcher test first." },
					{
						type: "toolCall",
						id: "read-watcher",
						name: "read",
						arguments: { path: "watch.test.ts" },
					},
				],
				usage,
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "read-watcher",
				toolName: "read",
				content: [{ type: "text", text: "const watcher = 1;" }],
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "The watcher output is stable." }],
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 3_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "expanded steps");

	const activity = page.getByTestId("activity-group").first();
	await expect(activity).toHaveAttribute("data-expanded", "false");

	try {
		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await expect(activity).toHaveAttribute("data-expanded", "true");
		await expect(activity.getByTestId("activity-step").first()).toHaveAttribute(
			"data-expanded",
			"true",
		);
		await page.getByTestId("chat-input").focus();
		await pressPlatformShortcut(page, "ArrowUp");
		await page.keyboard.press("Home");
		await page.keyboard.press("j");
		const activityRow = page.locator('[data-chat-row-id^="activity:"]');
		await expect(activityRow).toBeFocused();
		await page.keyboard.press("ArrowRight");
		const thinking = page.locator(
			'article[data-transcript-item$=":thinking:0"]:not([data-transcript-item^="activity:"])',
		);
		await expect(thinking).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(page.locator('[data-transcript-item="read-watcher"]')).toBeFocused();
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "chat");
			const toggle = page.getByTestId("show-step-details-toggle");
			if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
			await closeSettings(page);
		}
	}
});

test("enabling step details keeps the visible row in place while offscreen groups expand", async ({
	page,
}) => {
	await openFixtureProject(page);
	const longOutput = Array.from({ length: 30 }, (_, index) => `output line ${index + 1}`).join(
		"\n",
	);
	const filler = "A filler paragraph that keeps the surrounding rows tall. ".repeat(8);
	const group = (prefix: string, at: number) => [
		{
			role: "assistant" as const,
			content: [
				{ type: "thinking" as const, thinking: "A long thought. ".repeat(40) },
				{
					type: "toolCall" as const,
					id: `${prefix}-a`,
					name: "read",
					arguments: { path: "watch.test.ts" },
				},
				{
					type: "toolCall" as const,
					id: `${prefix}-b`,
					name: "read",
					arguments: { path: "watch.test.ts" },
				},
			],
			usage,
			stopReason: "toolUse" as const,
			timestamp: at,
		},
		...[`${prefix}-a`, `${prefix}-b`].map((toolCallId, index) => ({
			role: "toolResult" as const,
			toolCallId,
			toolName: "read",
			content: [{ type: "text" as const, text: longOutput }],
			isError: false,
			timestamp: at + 500 + index,
		})),
	];
	seedWorkspaceSession(repoCwd(), {
		name: "anchored steps",
		messages: [
			{ role: "user", text: "Check both groups.", timestamp: BASE_TS },
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 1_000,
			},
			...group("first", BASE_TS + 2_000),
			{
				role: "assistant",
				text: "A short row between the two groups above.",
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 3_000,
			},
			...group("second", BASE_TS + 3_500),
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 4_000,
			},
			{
				role: "assistant",
				text: "Middle answer to keep in view.",
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 5_000,
			},
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 5_500,
			},
			...group("third", BASE_TS + 6_000),
			{
				role: "assistant",
				text: `${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 8_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "anchored steps");

	const answer = page
		.locator("[data-chat-row-id]")
		.filter({ hasText: "Middle answer to keep in view." });
	await expect(answer).toBeVisible();
	const chatScroll = page.getByTestId("chat-scroll");
	await moveMouseToChatViewport(page, chatScroll);
	await page.mouse.wheel(0, -240);
	await expect(chatScroll).toHaveAttribute("data-follow-state", "detached");
	await waitForScrollStability(chatScroll);
	await answer.evaluate((row) => {
		const scroller = row.closest<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing scroller");
		const rowRect = row.getBoundingClientRect();
		const scrollerRect = scroller.getBoundingClientRect();
		scroller.scrollTop +=
			rowRect.top - (scrollerRect.top + scrollerRect.height / 2 - rowRect.height / 2);
	});
	await waitForScrollStability(chatScroll);
	const before = await answer.evaluate((row) => row.getBoundingClientRect().top);
	try {
		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await waitForScrollStability(chatScroll);
		const delta = async () =>
			Math.abs((await answer.evaluate((row) => row.getBoundingClientRect().top)) - before);
		await expect.poll(delta).toBeLessThanOrEqual(4);

		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await waitForScrollStability(chatScroll);
		await expect.poll(delta).toBeLessThanOrEqual(4);
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "chat");
			const toggle = page.getByTestId("show-step-details-toggle");
			if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
			await closeSettings(page);
		}
	}
});

test("enabling step details anchors the answer when the first changing group header is visible", async ({
	page,
}) => {
	await openFixtureProject(page);
	const longOutput = Array.from({ length: 30 }, (_, index) => `output line ${index + 1}`).join(
		"\n",
	);
	const filler = "A filler paragraph that keeps the surrounding rows tall. ".repeat(8);
	const group = (prefix: string, at: number) => [
		{
			role: "assistant" as const,
			content: [
				{ type: "thinking" as const, thinking: "A long thought. ".repeat(40) },
				{
					type: "toolCall" as const,
					id: `${prefix}-a`,
					name: "read",
					arguments: { path: "watch.test.ts" },
				},
				{
					type: "toolCall" as const,
					id: `${prefix}-b`,
					name: "read",
					arguments: { path: "watch.test.ts" },
				},
			],
			usage,
			stopReason: "toolUse" as const,
			timestamp: at,
		},
		...[`${prefix}-a`, `${prefix}-b`].map((toolCallId, index) => ({
			role: "toolResult" as const,
			toolCallId,
			toolName: "read",
			content: [{ type: "text" as const, text: longOutput }],
			isError: false,
			timestamp: at + 500 + index,
		})),
	];
	seedWorkspaceSession(repoCwd(), {
		name: "visible header steps",
		messages: [
			{ role: "user", text: "Check the group header.", timestamp: BASE_TS },
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 1_000,
			},
			...group("above", BASE_TS + 2_000),
			{
				role: "assistant",
				text: "A one-line spacer.",
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 3_000,
			},
			{
				role: "assistant",
				text: "Middle answer to keep in view.",
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 4_000,
			},
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 5_000,
			},
			...group("below", BASE_TS + 6_000),
			{
				role: "assistant",
				text: `${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 8_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "visible header steps");

	const answer = page
		.locator("[data-chat-row-id]")
		.filter({ hasText: "Middle answer to keep in view." });
	await expect(answer).toBeVisible();
	const chatScroll = page.getByTestId("chat-scroll");
	await moveMouseToChatViewport(page, chatScroll);
	await page.mouse.wheel(0, -240);
	await expect(chatScroll).toHaveAttribute("data-follow-state", "detached");
	await waitForScrollStability(chatScroll);
	await answer.evaluate((row) => {
		const scroller = row.closest<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing scroller");
		const rowRect = row.getBoundingClientRect();
		const scrollerRect = scroller.getBoundingClientRect();
		scroller.scrollTop +=
			rowRect.top - (scrollerRect.top + scrollerRect.height / 2 - rowRect.height / 2);
	});
	await waitForScrollStability(chatScroll);
	const before = await answer.evaluate((row) => row.getBoundingClientRect().top);
	try {
		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await waitForScrollStability(chatScroll);
		await expect
			.poll(async () =>
				Math.abs((await answer.evaluate((row) => row.getBoundingClientRect().top)) - before),
			)
			.toBeLessThanOrEqual(4);
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "chat");
			const toggle = page.getByTestId("show-step-details-toggle");
			if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
			await closeSettings(page);
		}
	}
});

test("enabling step details keeps a centered step output in place inside its own activity", async ({
	page,
}) => {
	await openFixtureProject(page);
	const longOutput = Array.from({ length: 30 }, (_, index) => `output line ${index + 1}`).join(
		"\n",
	);
	const filler = "A filler paragraph that keeps the surrounding rows tall. ".repeat(8);
	seedWorkspaceSession(repoCwd(), {
		name: "centered step output",
		messages: [
			{ role: "user", text: "Open the second read.", timestamp: BASE_TS },
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "A long thought. ".repeat(40) },
					{
						type: "toolCall",
						id: "read-one",
						name: "read",
						arguments: { path: "watch.test.ts" },
					},
					{
						type: "toolCall",
						id: "read-two",
						name: "read",
						arguments: { path: "notes.txt" },
					},
				],
				usage,
				stopReason: "toolUse",
				timestamp: BASE_TS + 2_000,
			},
			{
				role: "toolResult",
				toolCallId: "read-one",
				toolName: "read",
				content: [{ type: "text", text: longOutput }],
				isError: false,
				timestamp: BASE_TS + 2_500,
			},
			{
				role: "toolResult",
				toolCallId: "read-two",
				toolName: "read",
				content: [{ type: "text", text: "const secondShort = 2;" }],
				isError: false,
				timestamp: BASE_TS + 2_600,
			},
			{
				role: "assistant",
				text: `${filler}\n\n${filler}\n\n${filler}`,
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 4_000,
			},
			{
				role: "assistant",
				text: "A closing answer after the group.",
				usage,
				stopReason: "stop",
				timestamp: BASE_TS + 5_000,
			},
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "centered step output");

	await page.getByTestId("activity-group-toggle").first().click();
	await page.getByTestId("thinking-group-toggle").first().click();
	const secondItem = page.locator('[data-transcript-item="read-two"]');
	await secondItem.getByRole("button", { name: "read notes.txt" }).click();
	await expect(secondItem).toBeVisible();

	const chatScroll = page.getByTestId("chat-scroll");
	await moveMouseToChatViewport(page, chatScroll);
	await page.mouse.wheel(0, -240);
	await expect(chatScroll).toHaveAttribute("data-follow-state", "detached");
	await waitForScrollStability(chatScroll);
	await secondItem.evaluate((item) => {
		const scroller = item.closest<HTMLElement>("[data-virtuoso-scroller]");
		if (!scroller) throw new Error("missing scroller");
		const itemRect = item.getBoundingClientRect();
		const scrollerRect = scroller.getBoundingClientRect();
		scroller.scrollTop +=
			itemRect.top - (scrollerRect.top + scrollerRect.height / 2 - itemRect.height / 2);
	});
	await waitForScrollStability(chatScroll);
	const before = await secondItem.evaluate((item) => item.getBoundingClientRect().top);
	try {
		await openSettingsSection(page, "chat");
		await page.getByTestId("show-step-details-toggle").click();
		await closeSettings(page);
		await waitForScrollStability(chatScroll);
		await expect
			.poll(async () =>
				Math.abs((await secondItem.evaluate((item) => item.getBoundingClientRect().top)) - before),
			)
			.toBeLessThanOrEqual(4);
	} finally {
		if (!page.isClosed()) {
			await openSettingsSection(page, "chat");
			const toggle = page.getByTestId("show-step-details-toggle");
			if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
			await closeSettings(page);
		}
	}
});
