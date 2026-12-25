import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import type { SessionResources, WsClientMessage, WsParams } from "@thinkrail/contracts";
import type { AskUserQuestionArgs } from "@thinkrail/pi-ask-user-question/core";
import { defaultWorkspaceRow, openAppFresh, openChatMenu } from "./fixtures/app";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { toolCallReplay } from "./fixtures/streamReplay";
import { E2eWire } from "./fixtures/wire";

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

const BASE_TS = 1_704_000_000_000;
const CHAT = "phone rollout question";
const EDIT = "a note edited from a phone";

const QUESTION = {
	questions: [
		{
			question: "Which rollout?",
			header: "Rollout",
			options: [
				{ label: "Canary", description: "Start small" },
				{ label: "All", description: "Ship everywhere" },
			],
		},
	],
} satisfies AskUserQuestionArgs;

function seedWaitingChat(): { path: string } {
	return seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [
			{ role: "user", text: "Ask me how to roll out.", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "phone-question",
						name: "ask_user_question",
						arguments: QUESTION,
					},
				],
				stopReason: "toolUse",
				timestamp: BASE_TS + 1,
			},
		],
	});
}

async function openFixtureProjectOnPhone(page: Page): Promise<void> {
	await openAppFresh(page);
	await expect(page.getByTestId("mobile-shell")).toBeVisible();
	await expect(page.getByTestId("topbar")).toHaveCount(0);
	await page.getByTestId("add-project-menu").tap();
	await page.getByTestId("menu-open-project").tap();
	await expect(defaultWorkspaceRow(page)).toBeVisible({ timeout: 15_000 });
}

test("a phone walks the projects tree into a chat, opens its changes and back, and lists the chat waiting in the inbox", async ({
	page,
}) => {
	await openFixtureProjectOnPhone(page);
	const notes = join(E2E_FIXTURE_REPO, "notes.txt");
	const committed = readFileSync(notes);
	writeFileSync(notes, `${EDIT}\n`);
	const session = seedWaitingChat();
	try {
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		const screen = page.getByTestId("mobile-screen");
		const title = page.getByTestId("mobile-title");
		await expect(screen).toHaveAttribute("data-screen", "projects");
		await expect(
			page.getByTestId("mobile-projects").getByTestId("project-item").first(),
		).toContainText("sample-project");
		const workspace = defaultWorkspaceRow(page);
		await expect(workspace).toHaveAttribute("data-attention", "true");

		await workspace.locator("[data-focus-row-primary]").tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await expect(title).toHaveText(CHAT);
		await expect(page.getByTestId("ask-question-text").first()).toHaveText("Which rollout?");
		await expect(page).toHaveURL(/#\/v1\/projects\/[^/]+\/workspaces\/[^/]+\/chats\/[^/]+$/);

		await page.getByTestId("mobile-chip-changes").tap();
		await expect(screen).toHaveAttribute("data-screen", "resource");
		const review = page.getByTestId("changes-review");
		await expect(review).toBeVisible();
		await expect(review.getByText(EDIT).first()).toBeVisible({ timeout: 15_000 });

		await page.getByTestId("mobile-back").tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await expect(title).toHaveText(CHAT);

		await page.reload();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await expect(title).toHaveText(CHAT);

		await page.getByTestId("mobile-tab-inbox").tap();
		await expect(screen).toHaveAttribute("data-screen", "inbox");
		const waiting = page.getByTestId("mobile-inbox-item").filter({ hasText: CHAT });
		await expect(waiting).toHaveAttribute("data-attention", "needs-input");
		await expect(page.getByTestId("mobile-inbox-count")).toHaveText("1");
		await waiting.tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await expect(title).toHaveText(CHAT);

		await page.getByTestId("mobile-back").tap();
		await expect(screen).toHaveAttribute("data-screen", "inbox");
	} finally {
		writeFileSync(notes, committed);
		rmSync(session.path, { force: true });
	}
});

test("with the keyboard up a phone still shows one whole answer and the way to answer", async ({
	page,
}) => {
	await openFixtureProjectOnPhone(page);
	const session = seedWaitingChat();
	try {
		await page.reload();
		await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
		await expect(page.getByTestId("ask-question-text").first()).toHaveText("Which rollout?");
		await page.getByTestId("chat-input").tap();
		await page.setViewportSize({ width: 393, height: 400 });
		await expect(page.getByTestId("mobile-chips")).toBeHidden();
		await expect(page.getByTestId("mobile-tab-bar")).toBeHidden();
		const body = page.getByTestId("ask-dock-body");
		await expect(async () => {
			const area = await body.boundingBox();
			const option = await page.getByTestId("ask-option").first().boundingBox();
			if (!area || !option) throw new Error("the question is not laid out");
			expect(option.y).toBeGreaterThanOrEqual(area.y);
			expect(option.y + option.height).toBeLessThanOrEqual(area.y + area.height);
		}).toPass();
		await expect(page.getByTestId("ask-submit")).toBeInViewport();
		await page.getByTestId("ask-option").first().tap();
		await expect(page.getByTestId("ask-submit")).toBeEnabled();
	} finally {
		rmSync(session.path, { force: true });
	}
});

/** Resizes the page alone, as the on-screen keyboard or a split screen does, unless a new screen is given. */
async function tabletResizer(page: Page) {
	const device = await page.context().newCDPSession(page);
	return (width: number, height: number, screen = { width: 1024, height: 640 }) =>
		device.send("Emulation.setDeviceMetricsOverride", {
			width,
			height,
			screenWidth: screen.width,
			screenHeight: screen.height,
			deviceScaleFactor: 1,
			mobile: true,
		});
}

test.describe("a tablet on its side", () => {
	test.use({
		viewport: { width: 1024, height: 640 },
		contextOptions: { screen: { width: 1024, height: 640 } },
	});

	test("keeps its layout and the focused field while the keyboard is open, and turns into a phone when narrow", async ({
		page,
	}) => {
		await openAppFresh(page);
		await page.getByTestId("open-settings").tap();
		const field = page.getByTestId("settings-search");
		await field.tap();
		const resize = await tabletResizer(page);
		await resize(1024, 340);
		await expect.poll(() => page.evaluate(() => innerHeight)).toBe(340);
		await page.keyboard.type("font");
		await expect(field).toBeFocused();
		await expect(field).toHaveValue("font");
		await expect(page.getByTestId("mobile-shell")).toHaveCount(0);
		await resize(1024, 640);
		await expect(field).toHaveValue("font");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");

		await resize(600, 640);
		await expect(page.getByTestId("mobile-shell")).toBeVisible();
		await resize(1024, 640);
		await expect(page.getByTestId("mobile-shell")).toHaveCount(0);
		await resize(844, 390, { width: 844, height: 390 });
		await expect(page.getByTestId("mobile-shell")).toBeVisible();
	});

	test("shows the line being typed beside an open terminal while the keyboard is open, and gives the terminal its height back", async ({
		page,
	}) => {
		await openAppFresh(page);
		await page.getByTestId("add-chat").tap();
		const terminal = page.locator('[data-panel-id="layout-bottom"]');
		await expect(terminal).toBeVisible();
		const height = async () => Math.round((await terminal.boundingBox())?.height ?? 0);
		const before = await height();
		const input = page.getByTestId("chat-input");
		await input.tap();
		const resize = await tabletResizer(page);
		await resize(1024, 340);
		await expect.poll(() => page.evaluate(() => innerHeight)).toBe(340);
		await page.keyboard.type("add a gift card");
		await expect(input).toBeInViewport({ ratio: 1 });
		await expect(terminal).toBeInViewport();
		expect(await height()).toBeLessThan(before);
		await resize(1024, 640);
		await expect.poll(height).toBe(before);
	});

	test("keeps room for the terminal while it is the one typed in, and gives the chat its height back after", async ({
		page,
	}) => {
		await openAppFresh(page);
		await page.getByTestId("add-chat").tap();
		const terminal = page.locator('[data-panel-id="layout-bottom"]');
		const body = terminal.locator(".xterm").first();
		await body.tap();
		const typed = terminal.locator(".xterm-helper-textarea").first();
		await expect(typed).toBeFocused();
		const height = async () => Math.round((await terminal.boundingBox())?.height ?? 0);
		const before = await height();
		const typedInHeight = 32 + 120 - 1;
		const resize = await tabletResizer(page);
		await resize(1024, 260);
		await expect.poll(() => page.evaluate(() => innerHeight)).toBe(260);
		await expect.poll(height).toBeGreaterThanOrEqual(typedInHeight);
		await expect(typed).toBeFocused();
		await resize(1024, 640);
		await expect.poll(height).toBe(before);

		await resize(1024, 340);
		const input = page.getByTestId("chat-input");
		await input.tap();
		await expect(input).toBeInViewport({ ratio: 1 });
		await expect.poll(height).toBeLessThan(typedInHeight);
	});
});

async function seedTurnReceipt(page: Page): Promise<{ path: string }> {
	const promptAt = 1_700_000_000_000;
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [
			{ role: "user", text: "add the feature flag", timestamp: promptAt },
			{ role: "assistant", text: "Added feature.ts with the flag.", timestamp: promptAt + 4_000 },
		],
	});
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const [project] = await wire.request("project.list", {});
		if (!project) throw new Error("missing fixture project");
		const workspaces = await wire.request("workspace.list", { projectId: project.id });
		const workspace = workspaces.find((candidate) => candidate.kind === "default");
		if (!workspace) throw new Error("missing default workspace");
		writeFileSync(
			join(E2E_DATA_DIR, "turns.json"),
			JSON.stringify({
				version: 1,
				byWorkspace: {
					[workspace.id]: [
						{
							id: `${session.id}:${promptAt + 500}`,
							workspaceId: workspace.id,
							sessionId: session.id,
							startedAt: promptAt + 500,
							settledAt: promptAt + 3_500,
							baseTree: "a".repeat(40),
							headTree: "b".repeat(40),
							changes: [{ path: "feature.ts", status: "added", added: 1, removed: 0 }],
						},
					],
				},
			}),
		);
	} finally {
		wire.close();
	}
	return session;
}

test("on a phone, the files-changed chip and Review turn open the changes screen", async ({
	page,
}) => {
	await openFixtureProjectOnPhone(page);
	const session = await seedTurnReceipt(page);
	try {
		await page.reload();
		await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
		const screen = page.getByTestId("mobile-screen");
		const divider = page.getByTestId("turn-divider").first();
		await expect(divider.getByTestId("turn-divider-files")).toContainText("1 file changed");

		await divider.getByTestId("turn-divider-review").tap();
		await expect(screen).toHaveAttribute("data-screen", "resource");
		await expect(page.getByTestId("changes-review-scope")).toContainText("Last turn");

		await page.getByTestId("mobile-back").tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await divider.getByTestId("turn-divider-files").tap();
		await expect(screen).toHaveAttribute("data-screen", "resource");
		await expect(page.getByTestId("changes-review")).toBeVisible();
	} finally {
		rmSync(join(E2E_DATA_DIR, "turns.json"), { force: true });
		rmSync(session.path, { force: true });
	}
});

async function serveRunningCommand(page: Page): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame) || frame.method !== "session.resources") {
				server.send(message);
				return;
			}
			const scope = frame.params as WsParams<"session.resources">;
			const result: SessionResources = {
				...scope,
				commands: [
					{
						id: "phone-command",
						sessionId: scope.sessionId,
						name: "phone watch",
						command: "bun run watch",
						status: "running",
						startedAt: BASE_TS,
					},
				],
				subagents: [],
			};
			browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
		});
	});
}

test("a phone lists the chats of a workspace, opens a read one and starts a new one", async ({
	page,
}) => {
	await openFixtureProjectOnPhone(page);
	const sessions = ["Checkout page", "Button colours"].map((name, index) =>
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name,
			messages: [
				{ role: "user", text: `Ask about ${name}`, timestamp: BASE_TS + index },
				{ role: "assistant", text: `Answer about ${name}`, timestamp: BASE_TS + index + 10 },
			],
		}),
	);
	try {
		await page.reload();
		await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
		const screen = page.getByTestId("mobile-screen");
		const title = page.getByTestId("mobile-title");
		const rows = page.getByTestId("mobile-chat-item");
		await expect(screen).toHaveAttribute("data-screen", "chat");

		for (const name of ["Button colours", "Checkout page"]) {
			await page.getByTestId("mobile-chip-chats").tap();
			await expect(title).toHaveText("Chats");
			await expect(rows).toHaveCount(2);
			await rows.filter({ hasText: name }).tap();
			await expect(title).toHaveText(name);
			await expect(page.getByText(`Answer about ${name}`)).toBeVisible();
		}

		await page.getByTestId("mobile-new-chat").tap();
		await expect(title).toHaveText("Chat");
		await expect(page.getByTestId("chat-input")).toBeVisible();
		await page.getByTestId("mobile-chip-chats").tap();
		await expect(rows).toHaveCount(3);
		await expect(rows.and(page.locator("[aria-current]"))).toHaveText("Chat");

		await page.getByTestId("mobile-new-chat").tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
		await page.getByTestId("mobile-chip-chats").tap();
		await expect(rows).toHaveCount(4);
		await page.getByTestId("mobile-back").tap();
		await expect(screen).toHaveAttribute("data-screen", "chat");
	} finally {
		for (const session of sessions) rmSync(session.path, { force: true });
	}
});

test("a chat that loses its host says Disconnected and stops looking busy", async ({ page }) => {
	let offline = false;
	let browserSocket: WebSocketRoute | undefined;
	await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
		if (offline) return void socket.close();
		browserSocket = socket;
		socket.connectToServer();
	});
	await openFixtureProjectOnPhone(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [
			{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS },
			{ role: "assistant", text: "On it.", timestamp: BASE_TS + 1 },
		],
	});
	try {
		await page.reload();
		await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
		await expect(page.getByText("On it.")).toBeVisible();
		const status = page.getByTestId("connection-status");
		const activity = page.getByTestId("stream-indicator");
		await expect(status).toHaveCount(0);
		for (const frame of toolCallReplay(
			session.id,
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 8" } },
			BASE_TS + 10_000,
		)) {
			browserSocket?.send(frame);
		}
		await expect(activity).toBeVisible();

		offline = true;
		await browserSocket?.close();
		await expect(status).toHaveAttribute("data-status", "disconnected");
		await expect(status).toBeInViewport();
		await expect(status).toHaveText("Disconnected");
		await expect(activity).toHaveCount(0);

		offline = false;
		await expect(status).toHaveCount(0, { timeout: 20_000 });
	} finally {
		rmSync(session.path, { force: true });
	}
});

test("the chat's Resources row and its card's Open all show the Resources screen", async ({
	page,
}) => {
	await serveRunningCommand(page);
	await openFixtureProjectOnPhone(page);
	const session = seedWaitingChat();
	try {
		await page.reload();
		await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
		const screen = page.getByTestId("mobile-screen");
		const title = page.getByTestId("mobile-title");
		const pane = page.getByTestId("resources-pane");
		await expect(title).toHaveText(CHAT);

		const menu = await openChatMenu(page);
		await menu.getByTestId("resources-trigger").tap();
		await expect(screen).toHaveAttribute("data-screen", "tool");
		await expect(title).toHaveText("Resources");
		await expect(pane).toContainText("phone watch");

		await page.getByTestId("mobile-back").tap();
		await expect(title).toHaveText(CHAT);
		await page
			.getByTestId("island-bubble-commands")
			.or(page.getByTestId("island-bubble-stack"))
			.filter({ visible: true })
			.tap();
		await page.getByTestId("resources-card-open-all").tap();
		await expect(screen).toHaveAttribute("data-screen", "tool");
		await expect(pane).toContainText("phone watch");
	} finally {
		rmSync(session.path, { force: true });
	}
});

test("the host serves an installable app: a manifest from the Dark theme and an install-only service worker", async ({
	page,
}) => {
	await openAppFresh(page);
	await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
		"href",
		"/manifest.webmanifest",
	);
	const manifest = await page.request.get("/manifest.webmanifest");
	expect(manifest.ok()).toBe(true);
	expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
	const body = await manifest.json();
	expect(body).toMatchObject({ name: "ThinkRail", display: "standalone" });
	for (const icon of body.icons as { src: string }[]) {
		const response = await page.request.get(icon.src);
		expect(response.ok(), icon.src).toBe(true);
		expect(response.headers()["content-type"]).toContain("image/png");
	}
	const worker = await page.request.get("/sw.js");
	expect(worker.ok()).toBe(true);
	expect(worker.headers()["content-type"]).toContain("javascript");
	const scriptURL = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.ready;
		return registration.active?.scriptURL ?? "";
	});
	expect(new URL(scriptURL).pathname).toBe("/sw.js");
});
