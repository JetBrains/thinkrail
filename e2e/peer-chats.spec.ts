import { realpathSync, rmSync } from "node:fs";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { type SessionSummary, WS_CHANNELS } from "@thinkrail/contracts";
import {
	defaultWorkspaceRow,
	enterDefaultWorkspace,
	openFixtureProject,
	openPersistedChat,
	revealFirstProjectWorkspaces,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const SPAWNER = "Release prep";
const PEER = "Worker: Fix the changelog.";
const PEER_ID = "e2e-peer-changelog";

const chatTabs = (page: Page) => page.locator('[data-testid="editor-tab"][data-kind="chat"]');
const chatTab = (page: Page, title: string) =>
	chatTabs(page).filter({ hasText: new RegExp(`^${title.replace(/[.]/g, "\\.")}`) });

test("a new peer opens beside its spawner with its glyph and lineage chip; its policy converges across clients and a reload keeps the link", async ({
	page,
	browser,
}) => {
	let socket: WebSocketRoute | undefined;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		socket = route;
		route.connectToServer();
	});
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const repo = realpathSync(E2E_FIXTURE_REPO);
	const now = Date.now();
	const spawner = seedWorkspaceSession(repo, {
		name: SPAWNER,
		messages: [
			{ role: "user", text: "Get the release ready.", timestamp: now - 60_000 },
			{ role: "assistant", text: "A worker peer takes the changelog.", timestamp: now - 59_000 },
			{
				role: "custom",
				customType: "peer-report",
				text: `Peer chat "${PEER}" ("worker", ${PEER_ID}) finished its run:\n\nThe changelog lists every fix now.\n\nSend it more work with Agent({ resume: "${PEER_ID}", task }).`,
				details: {
					peerSessionId: PEER_ID,
					roleName: "worker",
					title: PEER,
					outcome: "completed",
					delivery: "wake",
				},
				timestamp: now - 20_000,
			},
			{ role: "assistant", text: "The peer fixed the changelog.", timestamp: now - 19_000 },
		],
	});
	let page2: Page | undefined;
	let peerPath: string | undefined;
	try {
		const project = (await wire.request("project.list", {}))[0];
		const workspace = (await wire.request("workspace.list", { projectId: project?.id ?? "" })).find(
			(candidate) => candidate.kind === "default",
		);
		if (!workspace) throw new Error("Missing default workspace");
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, SPAWNER);
		await expect(chatTabs(page)).toHaveCount(1);
		const report = page.getByTestId("peer-report");
		await expect(report).toHaveAttribute("data-outcome", "completed");
		await expect(report).toContainText(`Peerworker${PEER}finished`);
		await report.getByRole("button", { name: `Show the report of ${PEER}` }).click();
		await expect(report).toContainText("The changelog lists every fix now.");
		await expect(report).not.toContainText("Send it more work");
		await shot(report, "peer-chats", "peer-report");
		const peerOf = {
			spawnerSessionId: spawner.id,
			roleName: "worker",
			notify: "auto" as const,
			access: "edit" as const,
		};
		const peer = seedWorkspaceSession(repo, {
			id: PEER_ID,
			name: PEER,
			messages: [
				{
					role: "customEntry",
					customType: "thinkrail/peer-link",
					data: {
						spawnerSessionId: spawner.id,
						roleName: "worker",
						notify: "auto",
						profile: {
							relation: "worker",
							access: "edit",
							ask: "parent",
							spawn: { depth: 1, agents: "all" },
							backgroundCommands: false,
							budget: { turns: 80 },
							depth: 1,
						},
					},
					timestamp: now - 30_000,
				},
				{
					role: "custom",
					customType: "peer-task",
					text: `Task from "${SPAWNER}":\n\nFix the changelog.`,
					details: {
						spawnerSessionId: spawner.id,
						spawnerTitle: SPAWNER,
						roleName: "worker",
						task: "Fix the changelog.",
					},
					timestamp: now - 29_000,
				},
				{ role: "assistant", text: "The changelog lists every fix now.", timestamp: now - 28_000 },
			],
		});
		peerPath = peer.path;

		const created: SessionSummary = {
			sessionId: peer.id,
			workspaceId: workspace.id,
			title: PEER,
			model: null,
			thinkingLevel: "medium",
			isStreaming: false,
			messageCount: 2,
			updatedAt: now,
			live: false,
			peerOf,
		};
		socket?.send(JSON.stringify({ channel: WS_CHANNELS.sessionCreated, data: created }));
		await expect(chatTabs(page)).toHaveCount(2);
		await expect(chatTabs(page).nth(0)).toContainText(SPAWNER);
		await expect(chatTabs(page).nth(1)).toContainText(PEER);
		await expect(chatTab(page, SPAWNER)).toHaveAttribute("data-active", "true");
		const glyph = chatTab(page, PEER).getByTestId("chat-tab-peer");
		await expect(glyph).toHaveAttribute("title", `Peer of ${SPAWNER}`);
		await shot(page.getByTestId("center-tabs").first(), "peer-chats", "peer-tab");

		await chatTab(page, PEER).click();
		const chip = page.getByTestId("peer-lineage");
		await expect(chip).toContainText(`Peer of ${SPAWNER}`);
		await expect(chip).toContainText("Reports: Auto");
		await expect(page.getByTestId("peer-task-card")).toContainText("Fix the changelog.");
		await shot(page.getByTestId("chat-toolbar"), "peer-chats", "lineage-chip");

		const context2 = await browser.newContext();
		page2 = await context2.newPage();
		await page2.goto("/");
		await expect(page2.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
		);
		await revealFirstProjectWorkspaces(page2);
		await defaultWorkspaceRow(page2).click();
		await openPersistedChat(page2, PEER);
		await chatTab(page2, PEER).click();
		await expect(page2.getByTestId("peer-lineage")).toContainText("Reports: Auto");

		await chip.click();
		await expect(page.getByTestId("peer-lineage-menu")).toBeVisible();
		await shot(page.getByTestId("peer-lineage-menu"), "peer-chats", "lineage-menu");
		await page.getByTestId("peer-notify-stuck").click();
		await expect(chip).toContainText("Reports: When stuck");
		await expect(page2.getByTestId("peer-lineage")).toContainText("Reports: When stuck");
		await expect(chip).toHaveAttribute("data-notify", "stuck");

		await chatTab(page, SPAWNER).click();
		await revealWorkbenchTool(page, "resources");
		const peers = page.getByTestId("resources-peers");
		const row = peers.locator(`[data-testid="resources-peer-row"][data-session-id="${peer.id}"]`);
		await expect(row).toBeVisible();
		await expect(row.getByTestId("resources-peer-open")).toHaveAccessibleName(
			`worker: ${PEER}, idle`,
		);
		await shot(page.getByTestId("resources-pane"), "peer-chats", "peers-section");

		await page.reload();
		await expect(chatTabs(page)).toHaveCount(2);
		await expect(chatTab(page, PEER).getByTestId("chat-tab-peer")).toHaveCount(1);
		await chatTab(page, PEER).click();
		await expect(page.getByTestId("peer-lineage")).toContainText("Reports: When stuck");
		await page.getByTestId("peer-lineage").click();
		await page.getByTestId("peer-open-parent").click();
		await expect(chatTab(page, SPAWNER)).toHaveAttribute("data-active", "true");

		await chatTab(page, PEER).getByTestId("editor-tab-close").click();
		await page.getByTestId("chat-history").first().click();
		await expect(
			page.getByTestId("closed-chat-row").filter({ hasText: PEER }).getByTestId("closed-chat-peer"),
		).toBeVisible();
	} finally {
		await page2?.context().close();
		wire.close();
		if (peerPath) rmSync(peerPath, { force: true });
		rmSync(spawner.path, { force: true });
	}
});
