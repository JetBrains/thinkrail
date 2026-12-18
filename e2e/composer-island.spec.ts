import { realpathSync, rmSync } from "node:fs";
import { expect, type Locator, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type PiEvent,
	type SessionResources,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
	type WsPush,
} from "@thinkrail/contracts";
import {
	closeSettings,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	openWorkspaceChat,
	pressPlatformShortcut,
} from "./fixtures/app";
import {
	composerSelection,
	copyComposerText as copy,
	expectComposerText,
	setComposerSelection,
	settledComposer,
} from "./fixtures/composer";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { interceptAppWire, toolCallReplay } from "./fixtures/streamReplay";

const BASE_TS = 1_700_970_000_000;

test("an empty message box stays an island when focus only lands in it, and a click, the focus command or typing opens it", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const model = page.getByTestId("model-selector");
	const toolbarToggle = page.getByTestId("composer-toolbar-toggle");

	await input.focus();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(model).toBeHidden();
	await expect(input).toBeFocused();
	await expect(page.getByTestId("composer-attach")).toBeVisible();
	await expect(page.getByTestId("history-open")).toBeVisible();
	await page.keyboard.press("Tab");
	await expect(toolbarToggle).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.press("Shift+Tab");
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await page.keyboard.type("S");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(model).toBeVisible();
	await expectComposerText(input, "S");
	await page.keyboard.press("Backspace");
	await expectComposerText(input, "");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(page.getByTestId("composer-attach")).toBeHidden();

	await input.click();
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	const island = await box(page.getByTestId("chat-composer-shell"));
	await page.mouse.click(island.x + 3, island.y + island.height / 2);
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await pressPlatformShortcut(page, "L");
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await page.keyboard.type("Explain the retry flow");
	await page.keyboard.press("Enter");
	await expect(page.locator('[data-testid="chat-message"][data-role="user"]').last()).toContainText(
		"Explain the retry flow",
	);
	await expectComposerText(input, "");
	await expect(input).toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
});

test("a draft stays open when focus leaves, keeping its text, selection and scroll", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const draft = Array.from({ length: 30 }, (_, index) => `step ${index + 1} of the plan`).join(
		"\n",
	);

	await input.fill(draft);
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await setComposerSelection(input, 9, 14);
	await input.evaluate((field) => {
		field.scrollTop = 120;
	});
	await page.keyboard.press("Escape");
	await expect(input).not.toBeFocused();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("model-selector")).toBeVisible();
	await expect(page.getByTestId("model-bubble")).toHaveCount(0);
	await expectComposerText(input, draft);
	expect(await input.evaluate((field) => field.scrollTop)).toBe(120);

	const model = await box(page.getByTestId("model-selector"));
	const history = await box(page.getByTestId("composer-attach"));
	await page.mouse.click((model.x + model.width + history.x) / 2, model.y + model.height / 2);
	await expect(input).toBeFocused();
	await expect.poll(() => composerSelection(input)).toEqual({ start: 9, end: 14 });
	expect(await input.evaluate((field) => field.scrollTop)).toBe(120);

	await page.getByTestId("history-open").click();
	await expect(page.getByTestId("history-overlay")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("history-overlay")).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expectComposerText(input, draft);
});

test("the island offers Aa and Expand: Expand opens the empty field over the window, Escape or Collapse gives the island back, Aa remembers the toolbar choice", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const toggle = page.getByTestId("composer-toolbar-toggle");
	const expand = page.getByTestId("composer-expand");
	const toolbar = page.getByTestId("composer-format-bar");

	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(toggle).toBeVisible();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await expect(expand).toBeVisible();
	await expect(toolbar).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-pressed", "false");
	await expect(composer).toHaveAttribute("data-collapsed", "true");

	await expand.click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(expand).toHaveAccessibleName("Collapse field");
	await expect(input).toBeFocused();
	await expect(toolbar).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(expand).toHaveAccessibleName("Expand field");
	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(input).toBeFocused();
	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "false");
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await input.click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(input).toBeFocused();
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-pressed", "true");
	await expect(toolbar).toBeVisible();
	await expect(input).toBeFocused();
	await toggle.click();
	await expect(toolbar).toHaveCount(0);

	await page.reload();
	await expect(page.getByTestId("chat-input")).toBeVisible();
	await expect(page.getByTestId("composer-toolbar-toggle")).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	await page.getByTestId("chat-input").click();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(toolbar).toHaveCount(0);
	await page.getByTestId("composer-toolbar-toggle").click();
	await expect(toolbar).toBeVisible();
});

test("the island's model bubble names model and effort and opens the picker without opening the field", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	const input = page.getByTestId("chat-input");
	const bubble = page.getByTestId("model-bubble");
	const picker = page.getByRole("dialog");

	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await expect(bubble).toHaveAttribute("aria-label", / · /);
	const shell = await box(page.getByTestId("chat-composer-shell"));
	const left = await box(bubble);
	expect(left.x + left.width).toBeLessThanOrEqual(shell.x);
	await expect(bubble.getByTestId("effort-ring")).toHaveCount(0);

	await bubble.click();
	await expect(picker).toBeVisible();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.press("Escape");
	await expect(picker).toBeHidden();

	await input.fill("Also cover the README");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(bubble).toHaveCount(0);
	await expect(page.getByTestId("model-selector")).toHaveAttribute("data-variant", "pill");
	await input.evaluate((element) => (element as HTMLElement).blur());
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(bubble).toHaveCount(0);
	await input.fill("");
	await input.evaluate((element) => (element as HTMLElement).blur());
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await bubble.click();
	await expect(picker).toBeVisible();
	await expect(composer).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.press("Escape");
});

test("turning the setting off keeps the full message box", async ({ page }) => {
	await page.goto("/");
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	const toggle = page.getByTestId("composer-collapse-toggle");
	await expect(toggle).toBeChecked();
	await toggle.click();
	await expect(toggle).not.toBeChecked();

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await openSettingsSection(page, "chat");
	await expect(page.getByTestId("composer-collapse-toggle")).not.toBeChecked();
	await closeSettings(page);

	await openWorkspaceChat(page);
	const composer = page.getByTestId("chat-composer");
	await page.getByTestId("chat-input").focus();
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("composer-format-bar")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	await expect(page.getByTestId("model-selector")).toBeVisible();
});

test("a working turn rides the island and leaves a short outcome", async ({ page }) => {
	const wire = await interceptAppWire(page);
	await openFixtureProject(page);
	const title = "island live";
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [
			{ role: "user", text: "Run the args test", timestamp: BASE_TS },
			{ role: "assistant", text: "On it.", timestamp: BASE_TS + 1_000 },
		],
	});
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, title);
		const composer = page.getByTestId("chat-composer");
		await expect(composer).toHaveAttribute("data-collapsed", "true");

		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			BASE_TS + 10_000,
		))
			wire().send(frame);
		const status = page.getByTestId("composer-island-status");
		await expect(status).toHaveAttribute("data-kind", "live");
		await expect(page.getByTestId("stream-indicator")).toHaveAttribute(
			"data-phase",
			"running-tool",
		);
		await expect(status).toContainText("Running bash…");
		await expect(page.getByTestId("chat-input")).toHaveAttribute("aria-placeholder", "");
		await expect(page.getByTestId("chat-input")).toHaveAccessibleName("Message");
		await expect(page.getByTestId("chat-abort")).toBeVisible();
		await expect(page.getByTestId("chat-status-slot")).toHaveCount(0);

		await page.getByTestId("chat-composer-shell").click();
		await expect(composer).toHaveAttribute("data-collapsed", "false");
		await expect(page.getByTestId("chat-input")).toBeFocused();
		await expect(page.getByTestId("stream-indicator")).toContainText("Running bash…");
		await page.getByTestId("chat-input").press("Escape");
		await expect(composer).toHaveAttribute("data-collapsed", "true");

		const push = (event: PiEvent) =>
			wire().send(
				JSON.stringify({
					channel: WS_CHANNELS.piEvent,
					data: { sessionId: seeded.id, event },
				} satisfies WsPush),
			);
		push({ type: "agent_end", messages: [], willRetry: false });
		push({ type: "agent_settled", terminal: null });
		await expect(status).toHaveAttribute("data-kind", "outcome");
		await expect(status).toHaveCount(0, { timeout: 6_000 });
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

type ResourceScope = WsParams<"session.resources">;
type BackgroundWork = Pick<SessionResources, "commands" | "subagents">;

const devCommand = (sessionId: string): SessionResources["commands"][number] => ({
	id: "cmd-dev",
	sessionId,
	name: "dev",
	command: "bun run dev",
	status: "running",
	startedAt: Date.now() - 60_000,
});

const finishedBuild = (sessionId: string): SessionResources["commands"][number] => ({
	id: "cmd-build",
	sessionId,
	name: "build",
	command: "bun run build",
	status: "completed",
	startedAt: Date.now() - 5_000,
	finishedAt: Date.now() - 1_000,
	exitCode: 0,
});

const subagentsAndDev = ({ sessionId }: ResourceScope): BackgroundWork => {
	const createdAt = new Date(Date.now() - 60_000).toISOString();
	return {
		commands: [devCommand(sessionId)],
		subagents: ["scout", "worker"].map((roleName) => ({
			childSessionId: `child-${roleName}`,
			parentSessionId: sessionId,
			roleName,
			task: `${roleName} the composer`,
			status: "running" as const,
			createdAt,
		})),
	};
};

async function mockBackgroundWork(
	page: Page,
	work: (scope: ResourceScope) => BackgroundWork = subagentsAndDev,
) {
	let socket: WebSocketRoute | null = null;
	let lastScope: ResourceScope | null = null;
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		socket = browser;
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as ResourceScope;
				lastScope = scope;
				const result: SessionResources = { ...scope, ...work(scope) };
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
	const wire = () => {
		if (!socket) throw new Error("The app wire is not connected");
		return socket;
	};
	return {
		send: (frame: string) => wire().send(frame),
		push: (sessionId: string, event: PiEvent) =>
			wire().send(
				JSON.stringify({
					channel: WS_CHANNELS.piEvent,
					data: { sessionId, event },
				} satisfies WsPush),
			),
		scope: () => {
			if (!lastScope) throw new Error("The chat never read its resources");
			return lastScope;
		},
		resourcesChanged: () => {
			if (!lastScope) throw new Error("The chat never read its resources");
			wire().send(
				JSON.stringify({ channel: WS_CHANNELS.sessionResourcesChanged, data: lastScope }),
			);
		},
	};
}

async function box(locator: Locator) {
	const value = await locator.boundingBox();
	if (!value) throw new Error("element has no layout box");
	return value;
}

async function openBackgroundChat(
	page: Page,
	title: string,
	work?: (scope: ResourceScope) => BackgroundWork,
) {
	const wire = await mockBackgroundWork(page, work);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: title,
		messages: [
			{ role: "user", text: "Delegate it.", timestamp: Date.now() - 2_000 },
			{ role: "assistant", text: "Delegated.", timestamp: Date.now() - 1_000 },
		],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, title);
	return { ...seeded, wire };
}

test("background work rides the island as bubbles that open one card on their column without opening the field", async ({
	page,
}) => {
	const seeded = await openBackgroundChat(page, "island bubbles");
	try {
		const composer = page.getByTestId("chat-composer");
		const subagents = page.getByTestId("island-bubble-subagents");
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await expect(subagents).toHaveAccessibleName("2 subagents running");
		await expect(page.getByTestId("island-bubble-commands")).toHaveAccessibleName(
			"1 command running",
		);
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "island");

		await subagents.click();
		const card = page.getByTestId("resources-card");
		const column = (kind: string) =>
			card.locator(`[data-testid="resources-card-column"][data-kind="${kind}"]`);
		await expect(card).toHaveAttribute("data-placement", "floating");
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
		await expect(column("command")).toHaveAttribute("data-highlighted", "false");
		await expect(column("subagent").getByTestId("resource-subagent")).toHaveCount(2);
		await expect(column("command").getByTestId("resource-command")).toHaveCount(1);
		await expect(composer).toHaveAttribute("data-collapsed", "true");
		await page.getByTestId("island-bubble-commands").click();
		await expect(column("command")).toHaveAttribute("data-highlighted", "true");
		await page.keyboard.press("Escape");
		await expect(card).toBeHidden();

		await page.getByTestId("turn-divider-running").click();
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
		await page.getByTestId("chat-scroll").filter({ visible: true }).click();
		await expect(card).toBeHidden();

		await page.getByTestId("chat-composer-shell").click();
		await expect(composer).toHaveAttribute("data-collapsed", "false");
		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "footer");
		await page.getByTestId("chat-input").press("Escape");
		await expect(composer).toHaveAttribute("data-collapsed", "true");

		await page.setViewportSize({ width: 700, height: 720 });
		await expect(page.getByTestId("island-bubble-stack")).toHaveAccessibleName(
			"3 in the background",
		);
		await expect(subagents).toBeHidden();
		await page.getByTestId("island-bubble-stack").click();
		await expect(card).toBeVisible();
		await expect(column("subagent")).toHaveAttribute("data-highlighted", "true");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a card row previews on click and keeps on double-click, and Open all hands the card to the Resources tool", async ({
	page,
}) => {
	const title = "card rows";
	const seeded = await openBackgroundChat(page, title);
	try {
		const subagents = page.getByTestId("island-bubble-subagents");
		const card = page.getByTestId("resources-card");
		const pane = page.getByTestId("resources-pane");
		const row = (id: string) =>
			card.locator(`[data-resource-id="${id}"]`).getByTestId("resource-inspect");
		const chatTab = page
			.locator('[data-testid="editor-tab"][data-kind="chat"]')
			.filter({ hasText: title });
		const resourceTab = (name: string) =>
			page.locator('[data-testid="editor-tab"][data-kind="resource"]').filter({ hasText: name });

		const startPreview = async () => {
			await subagents.click();
			await expect(card).toHaveAttribute("data-placement", "floating");
			await row("child-scout").hover();
			await expect(page.getByTestId("resource-preview")).toBeVisible();
			await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
			await row("child-scout").click();
		};

		await expect(page.getByTestId("island-bubbles")).toHaveAttribute("data-placement", "island");
		await page.clock.install();
		await startPreview();
		await expect(page.getByTestId("resource-preview")).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(card).toHaveCount(0);
		await page.clock.runFor(400);
		await expect(page.locator('[data-testid="editor-tab"][data-kind="resource"]')).toHaveCount(0);
		await expect(chatTab).toHaveAttribute("data-active", "true");
		await page.clock.resume();

		await startPreview();
		const scroll = await box(page.getByTestId("chat-scroll").filter({ visible: true }));
		await page.mouse.move(scroll.x + scroll.width / 2, scroll.y + 40);
		await page.mouse.down();
		await page.clock.runFor(400);
		await expect(page.locator('[data-testid="editor-tab"][data-kind="resource"]')).toHaveCount(0);
		await page.mouse.up();
		await page.clock.resume();
		await expect(card).toHaveCount(0);
		await expect(chatTab).toHaveAttribute("data-active", "true");

		await subagents.click();
		await row("child-scout").click();
		await expect(resourceTab("scout")).toHaveAttribute("data-preview", "true");
		await expect(page.getByTestId("resource-tab")).toHaveAttribute("data-resource", "subagent");

		await chatTab.click();
		await subagents.click();
		await row("child-worker").dblclick();
		await expect(resourceTab("worker")).not.toHaveAttribute("data-preview", "true");

		await chatTab.click();
		await subagents.click();
		await card.getByTestId("resources-card-open-all").click();
		await expect(pane.getByTestId("resource-subagent")).toHaveCount(2);
		await expect(pane.getByTestId("resource-command")).toHaveCount(1);
		await expect(card).toHaveCount(0);
		await expect(subagents).toBeVisible();
		// The tool showing never suppresses the card: the bubble still opens it beside the tool.
		await subagents.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		await expect(pane).toBeVisible();
		await expect(card.getByTestId("resource-subagent")).toHaveCount(2);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("Pin docks the card between the transcript and the message box for every chat until unpinned, across a reload", async ({
	page,
}) => {
	const title = "card pin";
	const seeded = await openBackgroundChat(page, title);
	try {
		const card = page.getByTestId("resources-card");
		const pin = page.getByTestId("resources-card-pin");
		const transcript = page.getByTestId("chat-scroll").filter({ visible: true });
		await page.getByTestId("island-bubble-commands").click();
		await expect(page.getByTestId("resources-card-close")).toBeVisible();
		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "docked");
		await expect(card).toHaveAttribute("data-pinned", "true");
		await expect(pin).toBeFocused();
		await expect(page.getByTestId("resources-card-close")).toHaveCount(0);
		await transcript.click();
		await expect(card).toBeVisible();
		const docked = await box(card);
		const scroll = await box(transcript);
		expect(scroll.y + scroll.height).toBeLessThanOrEqual(docked.y + 1);
		expect(docked.y + docked.height).toBeLessThanOrEqual(
			(await box(page.getByTestId("chat-composer-shell"))).y,
		);

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await openPersistedChat(page, title);
		await expect(card).toHaveAttribute("data-placement", "docked");

		await pin.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		await expect(card).toHaveAttribute("data-pinned", "false");
		await transcript.click();
		await expect(card).toBeHidden();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("at 320px an expanded box keeps Send, its options, Stop, Attach and the preview, Aa and expand toggles inside it and gives the bubbles their own row", async ({
	page,
}) => {
	const seeded = await openBackgroundChat(page, "narrow footer", ({ sessionId }) => ({
		commands: [devCommand(sessionId), finishedBuild(sessionId)],
		subagents: [],
	}));
	try {
		await page.setViewportSize({ width: 320, height: 720 });
		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			Date.now(),
		))
			seeded.wire.send(frame);
		seeded.wire.push(seeded.id, {
			type: "queue_update",
			steering: [],
			followUp: ["Then update the README"],
		});
		await expect(page.getByTestId("island-bubble-queue")).toBeVisible();
		await expect(page.getByTestId("island-bubble-commands")).toBeVisible();
		await expect(page.getByTestId("island-bubble-finished")).toBeVisible();

		await page.getByTestId("chat-input").fill("And run the tests after that");
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "false");
		const row = page.getByTestId("composer-footer-bubbles");
		await expect(row).toHaveAttribute("data-row", "own");
		const shellBox = page.getByTestId("chat-composer-shell");
		expect(await shellBox.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
		const shell = await box(shellBox);
		for (const id of [
			"chat-send",
			"send-menu",
			"chat-abort",
			"composer-preview-toggle",
			"composer-attach",
			"composer-toolbar-toggle",
			"composer-expand",
			"island-bubbles",
		]) {
			const control = await box(page.getByTestId(id));
			expect(control.x, id).toBeGreaterThanOrEqual(shell.x);
			expect(control.x + control.width, id).toBeLessThanOrEqual(shell.x + shell.width);
			expect(control.y, id).toBeGreaterThanOrEqual(shell.y);
			expect(control.y + control.height, id).toBeLessThanOrEqual(shell.y + shell.height);
		}
		const own = await box(row);
		expect(own.y + own.height).toBeLessThanOrEqual((await box(page.getByTestId("chat-send"))).y);

		await page.setViewportSize({ width: 1280, height: 720 });
		await expect(row).toHaveAttribute("data-row", "footer");
		const wide = await box(row);
		const wideSend = await box(page.getByTestId("chat-send"));
		expect(wide.x + wide.width).toBeLessThanOrEqual(wideSend.x);
		expect(Math.abs(wide.y + wide.height / 2 - (wideSend.y + wideSend.height / 2))).toBeLessThan(2);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

const PI_EVENT_FLUSH_MS = 50;

async function expectIslandHolds(page: Page, ids: readonly string[], field: number) {
	const shell = page.getByTestId("chat-composer-shell");
	const frame = await box(shell);
	for (const id of ["chat-input", ...ids]) {
		const control = await box(page.getByTestId(id));
		expect(control.x, id).toBeGreaterThanOrEqual(frame.x);
		expect(control.x + control.width, id).toBeLessThanOrEqual(frame.x + frame.width);
	}
	expect(await shell.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
	expect((await box(page.getByTestId("chat-input"))).width).toBeGreaterThanOrEqual(field);
}

async function expectAaFlips(page: Page) {
	const toggle = page.getByTestId("composer-toolbar-toggle");
	const pressed = await toggle.getAttribute("aria-pressed");
	const focused = await page
		.getByTestId("chat-input")
		.evaluate((field) => field === document.activeElement);
	await toggle.click();
	await expect(toggle).not.toHaveAttribute("aria-pressed", pressed ?? "");
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");
	expect(
		await page.getByTestId("chat-input").evaluate((field) => field === document.activeElement),
	).toBe(focused);
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-pressed", pressed ?? "");
}

for (const order of ["oldest-first", "newest-first"] as const)
	test(`at 320 and 360px an idle ${order} island keeps a usable field, Aa, Expand and Send inside it, also when focus lands in it, and opening it reaches Attach`, async ({
		page,
	}) => {
		if (order === "newest-first")
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
			});
		await openWorkspaceChat(page);
		const composer = page.getByTestId("chat-composer");
		const input = page.getByTestId("chat-input");
		const compact = ["composer-toolbar-toggle", "composer-expand", "chat-send"];
		for (const width of [320, 360]) {
			await page.setViewportSize({ width, height: 720 });
			await input.evaluate((field) => (field as HTMLElement).blur());
			await expect(composer).toHaveAttribute("data-collapsed", "true");
			await expectIslandHolds(page, compact, 48);
			await expectAaFlips(page);
			await input.focus();
			await expect(composer).toHaveAttribute("data-collapsed", "true");
			await expectIslandHolds(page, compact, 48);
			await expectAaFlips(page);
			await expect(input).toBeFocused();

			await input.click();
			await expect(composer).toHaveAttribute("data-collapsed", "false");
			const shell = await box(page.getByTestId("chat-composer-shell"));
			for (const id of ["composer-attach", ...compact]) {
				await expect(page.getByTestId(id), id).toBeVisible();
				const control = await box(page.getByTestId(id));
				expect(control.x, id).toBeGreaterThanOrEqual(shell.x);
				expect(control.x + control.width, id).toBeLessThanOrEqual(shell.x + shell.width);
			}
			await page.keyboard.press("Escape");
			await expect(composer).toHaveAttribute("data-collapsed", "true");
		}
	});

for (const order of ["oldest-first", "newest-first"] as const)
	for (const width of [320, 360])
		test(`at ${width}px a collapsed island with four bubbles keeps Aa, Expand, Stop and Send inside it, ${order}`, async ({
			page,
		}) => {
			if (order === "newest-first")
				await page.addInitScript(() => {
					localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
				});
			const seeded = await openBackgroundChat(
				page,
				`narrow island ${order} ${width}`,
				(scope) =>
					({
						...subagentsAndDev(scope),
						commands: [devCommand(scope.sessionId), finishedBuild(scope.sessionId)],
						mcpServers: [{ name: "figma", state: "needs-sign-in", transport: "http" }],
					}) as BackgroundWork,
			);
			try {
				await page.setViewportSize({ width, height: 720 });
				for (const frame of toolCallReplay(
					seeded.id,
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
					Date.now(),
				))
					seeded.wire.send(frame);
				seeded.wire.push(seeded.id, {
					type: "queue_update",
					steering: [],
					followUp: ["Then update the README"],
				});
				const bubbles = page.locator('[data-testid="island-bubbles"] button:visible');
				await expect(bubbles).toHaveCount(4);
				const composer = page.getByTestId("chat-composer");
				const input = page.getByTestId("chat-input");
				await expect(composer).toHaveAttribute("data-collapsed", "true");
				const row = page.locator("[data-island-row]");
				await expect(row).toHaveAttribute("data-island-row", "own");
				const compact = ["composer-toolbar-toggle", "composer-expand", "chat-abort", "chat-send"];
				await expectIslandHolds(page, compact, 8);
				await expectAaFlips(page);
				await input.focus();
				await expect(page.getByTestId("send-menu")).toBeVisible();
				await expect(page.getByTestId("composer-attach")).toBeHidden();
				await expect(composer).toHaveAttribute("data-collapsed", "true");
				await expectIslandHolds(page, [...compact, "send-menu"], 8);
				await expectAaFlips(page);
				await expect(input).toBeFocused();
				await page.keyboard.type("A");
				await expect(composer).toHaveAttribute("data-collapsed", "false");
				await expect(page.getByTestId("composer-attach")).toBeVisible();
				await page.keyboard.press("Backspace");
				await page.keyboard.press("Escape");
				await expect(composer).toHaveAttribute("data-collapsed", "true");
				await page.setViewportSize({ width: 1280, height: 720 });
				await expect(row).toHaveAttribute("data-island-row", "shared");
				await input.focus();
				await expect(page.getByTestId("composer-attach")).toBeVisible();
				await expectIslandHolds(page, ["composer-attach", ...compact, "send-menu"], 24);
			} finally {
				rmSync(seeded.path, { force: true });
			}
		});

for (const order of ["oldest-first", "newest-first"] as const)
	test(`working bubbles share the island's row only while both focus states fit, so focus never moves them or clips Stop and Send, ${order}`, async ({
		page,
	}) => {
		if (order === "newest-first")
			await page.addInitScript(() => {
				localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
			});
		const seeded = await openBackgroundChat(
			page,
			`island row ${order}`,
			(scope) =>
				({
					...subagentsAndDev(scope),
					mcpServers: [{ name: "figma", state: "needs-sign-in", transport: "http" }],
				}) as BackgroundWork,
		);
		try {
			for (const frame of toolCallReplay(
				seeded.id,
				{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
				Date.now(),
			))
				seeded.wire.send(frame);
			seeded.wire.push(seeded.id, {
				type: "queue_update",
				steering: [],
				followUp: ["Then update the README"],
			});
			await expect(page.getByTestId("island-bubble-queue")).toBeVisible();
			await expect(page.getByTestId("chat-abort")).toBeVisible();
			const input = page.getByTestId("chat-input");
			const compact = ["composer-toolbar-toggle", "composer-expand", "chat-abort", "chat-send"];
			const rowAt = async (width: number) => {
				await page.setViewportSize({ width, height: 720 });
				const rows: (string | null)[] = [];
				for (const focused of [false, true]) {
					if (focused) await input.focus();
					else await input.evaluate((field) => (field as HTMLElement).blur());
					await settledComposer(page, width);
					await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");
					await expectIslandHolds(page, focused ? [...compact, "send-menu"] : compact, 8);
					rows.push(await page.locator("[data-island-row]").getAttribute("data-island-row"));
				}
				expect(rows[1], `${width}px focused`).toBe(rows[0]);
				return rows[0];
			};
			let own = 760;
			let shared = 1400;
			expect(await rowAt(own)).toBe("own");
			expect(await rowAt(shared)).toBe("shared");
			while (shared - own > 1) {
				const width = Math.round((own + shared) / 2);
				if ((await rowAt(width)) === "shared") shared = width;
				else own = width;
			}
		} finally {
			rmSync(seeded.path, { force: true });
		}
	});

test("a focused working island keeps the question warning and its send options", async ({
	page,
}) => {
	const seeded = await openBackgroundChat(page, "island question", () => ({
		commands: [],
		subagents: [],
	}));
	try {
		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			Date.now(),
		))
			seeded.wire.send(frame);
		const status = page.getByTestId("composer-island-status");
		await expect(status).toHaveAttribute("data-kind", "live");
		await expect(page.getByTestId("send-menu")).toBeHidden();
		const scope = seeded.wire.scope();
		seeded.wire.send(
			JSON.stringify({
				channel: WS_CHANNELS.sessionState,
				data: {
					...scope,
					projectId: "",
					state: {
						execution: "running",
						runId: "run-1",
						needsInput: { interactionId: "ask-1", kind: "tool-response", toolCallId: "t1" },
						completion: null,
						completionUnread: false,
						queuedCount: 0,
						backgroundWork: false,
					},
				},
			}),
		);
		await page.getByTestId("chat-input").focus();
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");
		await expect(status).toBeHidden();
		await expect(page.getByTestId("chat-input")).toHaveAttribute(
			"aria-placeholder",
			"Reply in your own words — this replaces the question…",
		);
		const menu = page.getByTestId("send-menu");
		await expect(menu).toBeVisible();
		await menu.click();
		await expect(page.getByTestId("send-mode-steer")).toBeDisabled();
		await page.keyboard.press("Escape");
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a narrowing expanded box folds the model picker into its bubble before the bubbles leave the footer row", async ({
	page,
}) => {
	const seeded = await openBackgroundChat(page, "folding footer", ({ sessionId }) => ({
		commands: [devCommand(sessionId), finishedBuild(sessionId)],
		subagents: [],
	}));
	try {
		await expect(page.getByTestId("island-bubble-commands")).toBeVisible();
		await page.getByTestId("chat-input").fill("And run the tests after that");
		await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "false");
		const picker = page.getByTestId("model-selector");
		const row = page.getByTestId("composer-footer-bubbles");
		const states: string[] = [];
		for (const width of [1280, 1100, 960, 860, 760, 680, 600, 540, 480, 420, 380, 340, 320]) {
			await page.setViewportSize({ width, height: 720 });
			await page.evaluate(
				() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
			);
			states.push(
				`${await picker.getAttribute("data-variant")}/${await row.getAttribute("data-row")}`,
			);
		}
		expect(states[0]).toBe("pill/footer");
		const folded = states.indexOf("bubble/footer");
		expect(folded, states.join(" ")).toBeGreaterThan(0);
		expect(states.slice(folded)).not.toContain("pill/footer");
		const own = states.findIndex((state) => state.endsWith("/own"));
		if (own >= 0) expect(own, states.join(" ")).toBeGreaterThan(folded);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

const HELD_LOG = "    trace\n".repeat(12);
const HELD_IMAGE = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

for (const [mode, outcome, rich] of [
	["Interrupt", "removed", false],
	["Interrupt", "delivered", false],
	["Interrupt", "rejected", true],
	["idle Send", "removed", false],
	["idle Send", "delivered", false],
	["idle Send", "rejected", false],
	["idle Send", "rejected", true],
] as const) {
	test(`${mode} held across settlement is ${outcome} without an optimistic transcript copy${rich ? ", its folded paste and image back in the draft" : ""}`, async ({
		page,
	}) => {
		const socket = await interceptAppWire(page);
		await openFixtureProject(page);
		const title = `held ${mode} ${outcome}${rich ? " with attachments" : ""}`;
		const interrupt = mode === "Interrupt";
		const prefix = interrupt ? [] : ["earlier steer", "another steer"];
		const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: title,
			messages: [
				{ role: "user", text: "Start", timestamp: Date.now() - 2000 },
				{ role: "assistant", text: "Working", timestamp: Date.now() - 1000 },
			],
		});
		try {
			await enterDefaultWorkspace(page);
			await openPersistedChat(page, title);
			const wire = socket();
			const push = (event: PiEvent) =>
				wire.send(
					JSON.stringify({
						channel: WS_CHANNELS.piEvent,
						data: { sessionId: seeded.id, event },
					} satisfies WsPush),
				);
			const text = "replacement while settling";
			const requests: string[] = [];
			wire.onMessage((message) => {
				const frame = JSON.parse(message.toString()) as WsClientMessage;
				if (!("method" in frame)) return;
				if (
					frame.method === "session.abort" ||
					frame.method === "session.prompt" ||
					frame.method === "session.removeQueued"
				) {
					requests.push(frame.method);
					if (outcome === "rejected") {
						wire.send(
							JSON.stringify({ id: frame.id, ok: false, error: { message: "admission failed" } }),
						);
						return;
					}
					const queue = { steering: prefix, followUp: [] as string[] };
					if (frame.method !== "session.abort")
						push({
							type: "queue_update",
							...queue,
							steering: frame.method === "session.prompt" ? [...prefix, text] : prefix,
						});
					wire.send(
						JSON.stringify({
							id: frame.id,
							ok: true,
							result:
								frame.method === "session.removeQueued"
									? { removed: { text }, queue }
									: { ok: true },
						}),
					);
				}
			});
			push({ type: "agent_start" });
			await expect(page.getByTestId("chat-abort")).toBeVisible();
			const bubble = page.getByTestId("island-bubble-queue");
			if (!interrupt) {
				push({ type: "agent_settled", terminal: null });
				push({ type: "queue_update", steering: prefix, followUp: [] });
				await expect(page.getByTestId("chat-abort")).toBeHidden();
				await expect(bubble).toBeVisible();
			}
			const input = page.getByTestId("chat-input");
			const chip = input.locator('[data-composer-chip="paste"]');
			const image = page.getByTestId("composer-image");
			await input.fill(text);
			if (rich) {
				await input.evaluate((field, log) => {
					const data = new DataTransfer();
					data.setData("text/plain", log);
					field.dispatchEvent(
						new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
					);
				}, HELD_LOG);
				await expect(chip).toHaveCount(1);
				await page
					.getByTestId("composer-attach-input")
					.setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: HELD_IMAGE }]);
				await expect(image).toContainText("shot.png");
			}
			await input.press(interrupt ? "ControlOrMeta+Shift+Enter" : "Enter");
			const refused = outcome === "rejected";
			await expect
				.poll(() => requests)
				.toEqual(
					interrupt
						? refused
							? ["session.abort"]
							: ["session.abort", "session.prompt"]
						: ["session.prompt"],
				);
			if (interrupt && refused) await expect(bubble).toBeHidden();
			else await expect(bubble).toBeVisible();
			const copies = page.locator('[data-testid="chat-message"][data-role="user"]', {
				hasText: text,
			});
			if (refused) {
				if (rich) {
					await expect(chip).toHaveCount(1);
					await expect(image).toHaveCount(1);
					await expect(image).toContainText("shot.png");
					expect(await copy(input)).toBe(`${text}${HELD_LOG}`);
				} else await expectComposerText(input, text);
				await expect(copies).toHaveCount(0);
				return;
			}
			if (outcome === "removed") {
				await bubble.click();
				await page
					.getByTestId("queue-item")
					.filter({ hasText: text })
					.getByTestId("queue-item-remove")
					.click();
				await expect.poll(() => requests.at(-1)).toBe("session.removeQueued");
				if (interrupt) await expect(bubble).toBeHidden();
			}
			if (interrupt) push({ type: "agent_settled", terminal: null });
			await expect(page.getByTestId("chat-abort")).toBeHidden();
			if (outcome === "delivered") {
				push({ type: "queue_update", steering: [], followUp: [] });
				push({ type: "agent_start" });
				for (const earlier of prefix)
					push({
						type: "message_start",
						message: {
							role: "user",
							content: [{ type: "text", text: earlier }],
							timestamp: Date.now(),
						},
					});
				push({
					type: "message_start",
					message: { role: "user", content: [{ type: "text", text }], timestamp: Date.now() },
				});
				await expect(bubble).toBeHidden();
				await expect(page.getByTestId("chat-abort")).toBeVisible();
			}
			await expect(copies).toHaveCount(outcome === "removed" ? 0 : 1);
		} finally {
			rmSync(seeded.path, { force: true });
		}
	});
}

test("a queue card keeps a re-queued lane's rows inert until it settles, and closes once the queue drains", async ({
	page,
}) => {
	await page.clock.install();
	const seeded = await openBackgroundChat(page, "queue hold", () => ({
		commands: [],
		subagents: [],
	}));
	try {
		for (const frame of toolCallReplay(
			seeded.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			Date.now(),
		))
			seeded.wire.send(frame);
		const queue = (...followUp: string[]) =>
			seeded.wire.push(seeded.id, { type: "queue_update", steering: [], followUp });
		const bubble = page.getByTestId("island-bubble-queue");
		const card = page.getByTestId("queue-card");
		const items = card.getByTestId("queue-item");
		const actions = card.locator(
			'[data-testid="queue-item-edit"], [data-testid="queue-item-remove"]',
		);
		queue("first", "second");
		await bubble.click();
		await expect(items).toHaveCount(2);
		await expect(actions.and(page.locator(":enabled"))).toHaveCount(4);
		await page.clock.pauseAt(Date.now() + 1_000);

		queue();
		await page.clock.runFor(PI_EVENT_FLUSH_MS);
		await expect(card).toHaveAttribute("data-held", "true");
		await expect(items).toHaveCount(2);
		await expect(actions.and(page.locator(":disabled"))).toHaveCount(4);

		queue("second");
		await page.clock.runFor(PI_EVENT_FLUSH_MS);
		await expect(items).toHaveCount(1);
		await expect(items).toContainText("second");
		await expect(card).not.toHaveAttribute("data-held", "true");
		await expect(actions.and(page.locator(":enabled"))).toHaveCount(2);

		await page.clock.resume();
		queue();
		await expect(bubble).toHaveCount(0);
		queue("from another window");
		await expect(bubble).toBeVisible();
		await expect(card).toHaveCount(0);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("when a Resources section collapses on its own under the keyboard, focus lands on its toggle", async ({
	page,
}) => {
	let running = true;
	const seeded = await openBackgroundChat(page, "section focus", ({ sessionId }) => ({
		commands: [running ? devCommand(sessionId) : finishedBuild(sessionId)],
		subagents: subagentsAndDev({ sessionId } as ResourceScope).subagents.slice(0, 1),
	}));
	try {
		await page.getByTestId("tool-rail-resources").click();
		const pane = page.getByTestId("resources-pane");
		const toggle = pane.locator('[data-testid="resources-section-toggle"][data-section="command"]');
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await shot(pane, "chat-resources", "active-sections");
		const option = pane.getByTestId("resource-command").getByRole("option");
		await option.focus();
		await expect(option).toBeFocused();

		running = false;
		seeded.wire.resourcesChanged();
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(pane.getByTestId("resource-command")).toHaveCount(0);
		await expect(toggle).toBeFocused();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a Resources fold that disappears hands focus to its own section, not the other section's fold", async ({
	page,
}) => {
	let running = true;
	const seeded = await openBackgroundChat(page, "fold focus", ({ sessionId }) => {
		const scout = subagentsAndDev({ sessionId } as ResourceScope).subagents.slice(0, 1);
		const finishedScout = {
			...scout[0],
			childSessionId: "child-done",
			status: "completed" as const,
			durationMs: 30_000,
			finishedAt: Date.now() - 1_000,
		} as SessionResources["subagents"][number];
		return {
			commands: running
				? [devCommand(sessionId), finishedBuild(sessionId)]
				: [finishedBuild(sessionId)],
			subagents: [...scout, finishedScout],
		};
	});
	try {
		await page.getByTestId("tool-rail-resources").click();
		const pane = page.getByTestId("resources-pane");
		const commandFold = pane.getByTestId("resources-commands").getByTestId("resources-fold");
		await expect(
			pane.getByTestId("resources-subagents").getByTestId("resources-fold"),
		).toBeVisible();
		await commandFold.focus();
		await expect(commandFold).toBeFocused();

		running = false;
		seeded.wire.resourcesChanged();
		const toggle = pane.locator('[data-testid="resources-section-toggle"][data-section="command"]');
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(toggle).toBeFocused();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a card with nothing running leaves and stays gone, a pinned card docks only while work runs, and ✓N reveals the Resources tool", async ({
	page,
}) => {
	let running = true;
	const seeded = await openBackgroundChat(page, "card settles", ({ sessionId }) => ({
		commands: [running ? devCommand(sessionId) : finishedBuild(sessionId)],
		subagents: [],
	}));
	try {
		const card = page.getByTestId("resources-card");
		const commands = page.getByTestId("island-bubble-commands");
		const finished = page.getByTestId("island-bubble-finished");
		await commands.click();
		await expect(card).toHaveAttribute("data-placement", "floating");

		running = false;
		seeded.wire.resourcesChanged();
		await expect(commands).toHaveCount(0);
		await expect(card).toHaveCount(0);

		running = true;
		seeded.wire.resourcesChanged();
		await expect(commands).toBeVisible();
		await expect(card).toHaveCount(0);
		await commands.click();
		await expect(card).toHaveAttribute("data-placement", "floating");
		await page.getByTestId("resources-card-pin").click();
		await expect(card).toHaveAttribute("data-pinned", "true");
		await expect(card).toHaveAttribute("data-placement", "docked");
		await expect(card.locator('[data-testid="resources-card-column"]')).toHaveCount(1);

		running = false;
		seeded.wire.resourcesChanged();
		await expect(commands).toHaveCount(0);
		await expect(finished).toBeVisible();
		await expect(card).toHaveCount(0);

		await finished.click();
		const pane = page.getByTestId("resources-pane");
		await expect(pane).toBeVisible();
		await expect(pane.getByTestId("resource-command")).toHaveCount(0);
		await pane.locator('[data-testid="resources-section-toggle"][data-section="command"]').click();
		await expect(pane.getByTestId("resource-command")).toHaveAttribute("data-state", "done");
		await expect(pane.getByTestId("resource-command").getByRole("option")).toHaveAccessibleName(
			/^build: bun run build, Done/,
		);
		await expect(card).toHaveCount(0);
		// With the tool still showing, new work docks the pinned card beside it.
		running = true;
		seeded.wire.resourcesChanged();
		await expect(card).toHaveAttribute("data-placement", "docked");
		await expect(pane).toBeVisible();
		await page.getByTestId("tool-rail-resources").click();
		await expect(card).toHaveAttribute("data-placement", "docked");
		await page.getByTestId("resources-card-pin").click();
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("the card's tools never cover +N unused, even beside a staleness word in two columns", async ({
	page,
}) => {
	let fail = false;
	const wire: { socket: WebSocketRoute | null; scope: ResourceScope | null } = {
		socket: null,
		scope: null,
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		wire.socket = browser;
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				wire.scope = frame.params as ResourceScope;
				if (fail) {
					browser.send(JSON.stringify({ id: frame.id, ok: false, error: { message: "boom" } }));
					return;
				}
				const result = {
					...wire.scope,
					commands: [],
					subagents: subagentsAndDev(wire.scope).subagents,
					mcpServers: [
						{ name: "figma", state: "needs-sign-in", transport: "http" },
						{ name: "linear", state: "connected", toolCount: 3, transport: "stdio" },
					],
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "overlap",
		messages: [{ role: "user", text: "Delegate it.", timestamp: Date.now() - 2_000 }],
	});
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "overlap");
		await expect(page.getByTestId("island-bubble-subagents")).toBeVisible();
		fail = true;
		wire.socket?.send(
			JSON.stringify({ channel: WS_CHANNELS.sessionResourcesChanged, data: wire.scope }),
		);
		await expect(page.getByTestId("island-bubble-subagents")).toBeVisible();
		for (const width of [1220, 1300]) {
			await page.setViewportSize({ width, height: 720 });
			await page.getByTestId("island-bubble-subagents").click();
			const card = page.getByTestId("resources-card");
			await expect(card).toBeVisible();
			await expect(page.getByTestId("resources-card-staleness")).toBeVisible();
			const unused = await box(page.getByTestId("resources-card-unused"));
			const tools = await box(page.getByTestId("resources-card-staleness"));
			expect(Math.abs(unused.y - tools.y), "the tools share the MCP header row").toBeLessThan(8);
			expect(unused.x + unused.width, `${width}px`).toBeLessThanOrEqual(tools.x);
			await page.keyboard.press("Escape");
			await expect(card).toBeHidden();
		}
	} finally {
		rmSync(seeded.path, { force: true });
	}
});

test("a floating card stays inside its own chat pane and scrolls its rows there", async ({
	page,
}) => {
	await page.addInitScript(() => {
		localStorage.setItem(`thinkrail-chat-message-order:${location.origin}`, "newest-first");
	});
	const seeded = await openBackgroundChat(page, "card boundary", ({ sessionId }) => ({
		commands: Array.from({ length: 16 }, (_, index) => ({
			...devCommand(sessionId),
			id: `cmd-${index}`,
			name: `dev-${index}`,
		})),
		subagents: [],
	}));
	try {
		await page.setViewportSize({ width: 1280, height: 600 });
		await page.getByTestId("island-bubble-commands").click();
		const card = page.getByTestId("resources-card");
		await expect(card).toBeVisible();
		const popper = page.locator("[data-radix-popper-content-wrapper]").filter({ has: card });
		const view = await box(page.getByTestId("chat-view").filter({ visible: true }));
		await expect
			.poll(async () => {
				const content = await box(popper);
				return content.y + content.height <= view.y + view.height + 1;
			})
			.toBe(true);
		expect(
			await popper.evaluate((element) => {
				const scroller = element.firstElementChild as HTMLElement;
				return scroller.scrollHeight > scroller.clientHeight;
			}),
		).toBe(true);
	} finally {
		rmSync(seeded.path, { force: true });
	}
});
