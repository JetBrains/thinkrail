import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { ReviewComment, SessionStats, WsClientMessage, WsParams } from "@thinkrail/contracts";
import { defaultWorkspaceRow, openAppFresh, openChatMenu } from "./fixtures/app";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

const BASE_TS = 1_704_000_000_000;
const screen = (page: Page) => page.getByTestId("mobile-screen");
const title = (page: Page) => page.getByTestId("mobile-title");
const chatRows = (page: Page) => page.getByTestId("mobile-chat-item");

const seeded: string[] = [];

test.beforeEach(async ({ page }) => {
	await openAppFresh(page);
	await page.getByTestId("add-project-menu").tap();
	await page.getByTestId("menu-open-project").tap();
	await expect(defaultWorkspaceRow(page)).toBeVisible({ timeout: 15_000 });
});

test.afterEach(() => {
	for (const path of seeded.splice(0)) rmSync(path, { force: true });
	rmSync(join(E2E_DATA_DIR, "reviews"), { force: true, recursive: true });
});

function seedChat(name: string, at: number, answer = `Answer about ${name}`): void {
	const { path } = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name,
		messages: [
			{ role: "user", text: `Ask about ${name}`, timestamp: BASE_TS + at },
			{ role: "assistant", text: answer, timestamp: BASE_TS + at + 10 },
		],
	});
	seeded.push(path);
}

async function openWorkspace(page: Page): Promise<void> {
	await page.reload();
	await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
	await expect(screen(page)).toHaveAttribute("data-screen", "chat");
}

async function seedReviewComment(page: Page, comment: Partial<ReviewComment>): Promise<void> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const [project] = await wire.request("project.list", {});
		if (!project) throw new Error("missing fixture project");
		const workspace = (await wire.request("workspace.list", { projectId: project.id })).find(
			(candidate) => candidate.kind === "default",
		);
		if (!workspace) throw new Error("missing default workspace");
		mkdirSync(join(E2E_DATA_DIR, "reviews"), { recursive: true });
		writeFileSync(
			join(E2E_DATA_DIR, "reviews", `${workspace.id}.json`),
			JSON.stringify({
				review: { id: "rev_phone", workspaceId: workspace.id, status: "open", createdAt: 1 },
				comments: [
					{
						id: "phone-comment",
						reviewId: "rev_phone",
						kind: "diff",
						anchor: {
							path: "notes.txt",
							side: "worktree",
							selectors: [{ kind: "lineRange", startLine: 1, endLine: 1 }],
						},
						status: "draft",
						anchorState: "anchored",
						createdAt: 1,
						...comment,
					},
				],
			}),
		);
	} finally {
		wire.close();
	}
}

async function withChangedNotes(run: () => Promise<void>): Promise<void> {
	const notes = join(E2E_FIXTURE_REPO, "notes.txt");
	const committed = readFileSync(notes);
	writeFileSync(notes, "a note edited from a phone\n");
	try {
		await run();
	} finally {
		writeFileSync(notes, committed);
	}
}

test("a review comment saved before a reload is in Changes, ready to send", async ({ page }) => {
	await withChangedNotes(async () => {
		seedChat("Release notes", 1);
		await seedReviewComment(page, { body: "Say which release." });
		await openWorkspace(page);
		await page.getByTestId("mobile-chip-changes").tap();
		await expect(page.getByTestId("changes-review")).toBeVisible();
		await expect(page.getByTestId("changes-review-send")).toBeVisible();
		await expect(page.getByTestId("changes-review").getByText("Say which release.")).toBeVisible();
	});
});

test("the plan's comments button opens Changes", async ({ page }) => {
	await withChangedNotes(async () => {
		seedChat("Release notes", 1);
		await seedReviewComment(page, { author: "agent", body: "RISK: no date." });
		await openWorkspace(page);
		await page.getByTestId("mobile-chip-plan").tap();
		await expect(page.getByTestId("plan-pane")).toBeVisible();
		await page.getByTestId("plan-review-comments").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "resource");
		await expect(page.getByTestId("changes-review").getByText("RISK: no date.")).toBeVisible();
	});
});

test("the chat menu shows how full the context is without a row that leads nowhere", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame) || frame.method !== "session.getStats") {
				server.send(message);
				return;
			}
			const { sessionId } = frame.params as WsParams<"session.getStats">;
			const result: SessionStats = {
				sessionId,
				totalMessages: 2,
				tokens: { input: 60_000, output: 2_000, cacheRead: 0, cacheWrite: 0, total: 62_000 },
				cost: 0.42,
				contextUsage: { tokens: 62_000, contextWindow: 200_000, percent: 31 },
			};
			browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
		});
	});
	seedChat("Release notes", 1);
	await openWorkspace(page);
	const menu = await openChatMenu(page);
	await expect(menu.getByTestId("chat-header-usage")).toContainText("$0.42");
	await expect(menu.getByTestId("chat-header-context")).toHaveCount(0);
});

test("a new chat opened from a chat scrolled up starts at its end, without a Latest button", async ({
	page,
}) => {
	seedChat("Long chat", 1, "One more line.\n\n".repeat(120));
	await openWorkspace(page);
	const latest = page.getByTestId("scroll-to-bottom");
	const scroll = page.getByTestId("chat-scroll");
	await expect(scroll.getByText("One more line.").first()).toBeAttached();
	await expect(async () => {
		await scroll.hover();
		await page.mouse.wheel(0, -1_500);
		await expect(latest).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await page.getByTestId("mobile-new-chat").tap();
	await expect(title(page)).toHaveText("Chat");
	await expect(latest).toHaveCount(0);
});

test("in a chat without a project the files-changed chip lists the files and a file opens itself", async ({
	page,
}) => {
	const methods: string[] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const { method, params } = JSON.parse(payload.toString());
			methods.push(`${method} ${params?.workspaceId ?? ""}`);
		}),
	);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const { workspace, sessionId } = await wire.request("chat.create", {});
	try {
		await wire.request("session.dispose", { sessionId });
		writeFileSync(join(workspace.worktreePath, "groceries.txt"), "milk\n");
		seedWorkspaceSession(workspace.worktreePath, {
			id: sessionId,
			name: "Groceries",
			messages: [
				{ role: "user", text: "Write the list.", timestamp: BASE_TS },
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "write-1",
							name: "write",
							arguments: { path: "groceries.txt", content: "milk\n" },
						},
					],
					stopReason: "toolUse",
					timestamp: BASE_TS + 1,
				},
				{
					role: "toolResult",
					toolCallId: "write-1",
					toolName: "write",
					content: [{ type: "text", text: "Wrote groceries.txt" }],
					isError: false,
					timestamp: BASE_TS + 2,
				},
				{ role: "assistant", text: "Written.", timestamp: BASE_TS + 3 },
			],
		});
		await page.reload();
		await page.getByTestId("chat-item").tap();
		await expect(title(page)).toHaveText("Groceries");
		await page.getByTestId("turn-divider-files").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "chat");
		await page.getByTestId("turn-divider-files-list-item").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "resource");
		await expect(title(page)).toHaveText("groceries.txt");
		await expect(screen(page).getByText("milk")).toBeVisible();
		expect(methods.filter((call) => /^(workspace\.turns|review\.get)/.test(call))).toEqual([]);
	} finally {
		wire.close();
	}
});
