import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	CHAT_RESOURCES_PROTOCOL_VERSION,
	type ResourceRecord,
	type SessionResources,
	type SessionState,
	type SessionStateRecord,
	type WsClientMessage,
	type WsParams,
	type WsResult,
} from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	expectResourcesCount,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

async function openResourceChat(page: Page) {
	await openFixtureProject(page);
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Resource UI",
		messages: [{ role: "user", text: "Inspect this chat's resources.", timestamp: Date.now() }],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Resource UI");
	await expect(page.getByTestId("chat-toolbar")).toBeVisible();
}

async function observeResourceWire(
	page: Page,
	options: { protocolVersion?: number; completedChildId?: string } = {},
) {
	let protocolVersion = options.protocolVersion;
	let reads = 0;
	let welcomes = 0;
	let resourceScope: WsParams<"session.resources"> | undefined;
	const transcriptRequests: WsParams<"subagent.getTranscript">[] = [];
	let disconnect: () => Promise<void> = () => Promise.resolve();
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		disconnect = () => browser.close({ code: 1012, reason: "Reconnect probe" });
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				reads++;
				resourceScope = frame.params as WsParams<"session.resources">;
				if (options.completedChildId) {
					const result: SessionResources = {
						...resourceScope,
						commands: [],
						subagents: [
							{
								childSessionId: options.completedChildId,
								parentSessionId: resourceScope.sessionId,
								task: "Focus fixture",
								status: "completed",
								createdAt: "2026-01-01T00:00:00.000Z",
								model: "acme/reviewer-1",
								thinkingLevel: "high",
								durationMs: 7 * 60_000,
							},
						],
					};
					browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
					return;
				}
			}
			if (
				"method" in frame &&
				frame.method === "subagent.getTranscript" &&
				options.completedChildId
			) {
				transcriptRequests.push(frame.params as WsParams<"subagent.getTranscript">);
				const result: WsResult<"subagent.getTranscript"> = {
					messages: [
						{
							role: "user",
							content: [{ type: "text", text: "FOCUS_CHILD" }],
							timestamp: 1_700_000_000_000,
						},
					],
					status: "completed",
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as {
				channel?: string;
				data?: Record<string, unknown>;
			};
			if (frame.channel === "server.welcome") welcomes++;
			if (protocolVersion !== undefined && frame.channel === "server.welcome") {
				browser.send(JSON.stringify({ ...frame, data: { ...frame.data, protocolVersion } }));
			} else {
				browser.send(message);
			}
		});
	});
	return {
		get reads() {
			return reads;
		},
		get welcomes() {
			return welcomes;
		},
		get resourceScope() {
			return resourceScope;
		},
		transcriptRequests,
		setProtocolVersion: (version: number) => {
			protocolVersion = version;
		},
		disconnect: () => disconnect(),
	};
}

test("the More menu's Resources row reveals an empty Resources tool beside a usable chat, with no bubbles", async ({
	page,
}) => {
	await openResourceChat(page);
	const trigger = page.getByTestId("chat-header-more");
	const menu = await openChatMenu(page);
	const row = menu.getByTestId("resources-trigger");
	await expect(row).toHaveAttribute("data-active-count", "0");
	await expect(row).toHaveAccessibleName("Resources, 0 active");
	await expect(row).not.toHaveAttribute("data-live");
	await expect(page.getByTestId("island-bubbles")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await shot(page.getByTestId("chat-toolbar"), "chat-resources", "after-header");
	await trigger.focus();
	await page.keyboard.press("Enter");
	await expect(menu).toBeVisible();
	await row.focus();
	await page.keyboard.press("Enter");
	const pane = page.getByTestId("resources-pane");
	await expect(pane).toBeVisible();
	await expect(page.getByTestId("tool-rail-resources")).toHaveAttribute("aria-pressed", "true");
	await expect(pane.getByTestId("resources-scope")).toHaveText("· Resource UI");
	await expect(pane.getByTestId("resources-empty")).toHaveText(
		"Nothing has run in the background in this chat yet.",
	);
	await expect(pane.getByTestId("resources-commands")).toHaveCount(0);
	await expect(pane.getByTestId("resources-subagents")).toHaveCount(0);
	await expect(pane.getByTestId("resource-stop")).toHaveCount(0);
	await expect(pane.getByTestId("resources-stop-all")).toHaveCount(0);
	await shot(pane, "chat-resources", "empty-tool");
	await page.getByTestId("chat-input").click();
	await expect(page.getByTestId("chat-input")).toBeFocused();
	await expect(pane).toBeVisible();
});

test("the Resources tool's chip says the chat works while its own turn runs, even with no background work, and idle once it settles", async ({
	page,
}) => {
	let browser: WebSocketRoute | null = null;
	let scope: WsParams<"session.resources"> | undefined;
	let projectId = "";
	const findProject = (value: unknown): void => {
		if (projectId || value === null || typeof value !== "object") return;
		if (Array.isArray(value)) {
			for (const item of value) findProject(item);
			return;
		}
		const object = value as Record<string, unknown>;
		if (scope && object.workspaceId === scope.workspaceId && typeof object.projectId === "string") {
			projectId = object.projectId;
			return;
		}
		for (const item of Object.values(object)) findProject(item);
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		browser = route;
		const server = route.connectToServer();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources")
				scope = frame.params as WsParams<"session.resources">;
			server.send(message);
		});
		server.onMessage((message) => {
			findProject(JSON.parse(message.toString()));
			route.send(message);
		});
	});
	await openResourceChat(page);
	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const chip = pane.getByTestId("resources-summary");
	await expect(chip).toHaveText("idle");
	await expect.poll(() => scope).toBeDefined();
	const push = (execution: SessionState["execution"]) => {
		if (!browser || !scope) throw new Error("the chat's socket and scope were not observed");
		const record: SessionStateRecord = {
			...scope,
			projectId,
			state: {
				execution,
				runId: execution === "running" ? "run-1" : null,
				needsInput: null,
				completion: null,
				completionUnread: false,
				queuedCount: 0,
				backgroundWork: false,
			},
		};
		browser.send(JSON.stringify({ channel: "session.state", data: record }));
	};
	push("running");
	await expect(chip).toHaveText("working");
	await expect(chip).toHaveAttribute("data-working", "true");
	push("idle");
	await expect(chip).toHaveText("idle");
});

test("without a chat the Resources tool says so", async ({ page }) => {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await revealWorkbenchTool(page, "resources");
	await expect(page.getByTestId("resources-rail-empty")).toHaveText(
		"Open a chat to see its background work here.",
	);
});

test("Resources rehydrates on welcome after a real socket reconnect and browser reload", async ({
	page,
}) => {
	const wire = await observeResourceWire(page);
	await openResourceChat(page);
	await expectResourcesCount(page, "0");
	await expect.poll(() => wire.reads).toBeGreaterThan(0);
	const initial = wire.reads;
	await wire.disconnect();
	await expect.poll(() => wire.reads).toBeGreaterThan(initial);
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expectResourcesCount(page, "0");
	const reconnected = wire.reads;
	await page.reload();
	await expect.poll(() => wire.reads).toBeGreaterThan(reconnected);
	await expectResourcesCount(page, "0");
});

test("an older host hides Resources without issuing unsupported resource reads", async ({
	page,
}) => {
	const wire = await observeResourceWire(page, {
		protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION - 1,
	});
	await openResourceChat(page);
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	const menu = await openChatMenu(page);
	await expect(menu.getByTestId("resources-trigger")).toHaveCount(0);
	expect(wire.reads).toBe(0);
});

test("a Resources row previews its transcript on Enter and keeps it on double-click, and an older welcome retires the roster", async ({
	page,
}) => {
	const childSessionId = "resource-focus-child";
	const wire = await observeResourceWire(page, { completedChildId: childSessionId });
	await openResourceChat(page);
	await openChatMenu(page);
	await page.getByTestId("resources-trigger").click();
	const pane = page.getByTestId("resources-pane");
	const row = pane.getByTestId("resource-subagent");
	await pane.locator('[data-testid="resources-section-toggle"][data-section="subagent"]').click();
	await expect(row).toHaveAttribute("data-resource-id", childSessionId);
	await expect(row).not.toHaveAttribute("data-selected");
	await expect(row.getByRole("treeitem")).toHaveAccessibleName(/Focus fixture, Done/);
	await expect(row.getByRole("treeitem")).toContainText("7 min");

	await row.getByRole("treeitem").focus();
	await page.keyboard.press("Enter");
	const strip = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
	const tab = page.getByTestId("resource-tab");
	await expect(strip).toHaveAttribute("data-preview", "true");
	await expect(tab).toHaveAttribute("data-resource", "subagent");
	await expect(row).toHaveAttribute("data-selected", "true");
	await expect(tab).toContainText("Duration7 min");
	await expect(tab.getByTestId("resource-detail-model")).toContainText("acme/reviewer-1");
	await expect(tab.getByTestId("resource-detail-model")).toContainText("high");
	await expect(tab.getByTestId("subagent-transcript")).toContainText("FOCUS_CHILD");
	expect(wire.transcriptRequests).toEqual([
		{
			workspaceId: wire.resourceScope?.workspaceId,
			parentSessionId: wire.resourceScope?.sessionId,
			childSessionId,
		},
	]);
	await row.getByRole("treeitem").dblclick();
	await expect(strip).toHaveCount(1);
	await expect(strip).toHaveAttribute("data-preview", "false");
	await expect(row).toHaveAttribute("data-selected", "true");

	const initialWelcomes = wire.welcomes;
	wire.setProtocolVersion(CHAT_RESOURCES_PROTOCOL_VERSION - 1);
	await wire.disconnect();
	await expect.poll(() => wire.welcomes).toBeGreaterThan(initialWelcomes);
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(pane).toHaveAttribute("data-state", "unsupported");
	await expect(pane.getByTestId("resources-roster")).toHaveCount(0);
	await page.locator('[data-testid="editor-tab"][data-kind="chat"]').getByRole("tab").click();
	await openChatMenu(page);
	await expect(page.getByTestId("resources-trigger")).toHaveCount(0);
});

const MINUTE = 60_000;

function archivedHistory(sessionId: string, base: number): ResourceRecord[] {
	const suites = Array.from({ length: 26 }, (_, index): ResourceRecord => {
		const n = String(index + 1).padStart(2, "0");
		const failed = n === "03" || n === "11";
		return {
			kind: "command",
			summary: {
				id: `cmd-suite-${n}`,
				sessionId,
				name: `suite ${n}`,
				command: `bun test --shard ${n}`,
				status: failed ? "error" : "completed",
				startedAt: base + index * MINUTE,
				finishedAt: base + index * MINUTE + MINUTE / 2,
				exitCode: failed ? 1 : 0,
				...(failed ? { errorMessage: "Command exited with code 1" } : {}),
			},
		};
	});
	const child = (
		id: string,
		roleName: string,
		status: "completed" | "running",
		createdAt: number,
	): ResourceRecord => ({
		kind: "subagent",
		summary: {
			childSessionId: `019a0000-0000-7000-8000-00000000000${id}`,
			parentSessionId: sessionId,
			roleName,
			task: `${roleName} the archive`,
			status,
			createdAt: new Date(createdAt).toISOString(),
			...(status === "completed" ? { durationMs: MINUTE, finishedAt: createdAt + MINUTE } : {}),
		},
	});
	return [
		...suites,
		{
			kind: "command",
			summary: {
				id: "cmd-dev",
				sessionId,
				name: "dev server",
				command: "bun run dev",
				status: "running",
				startedAt: base - 10 * MINUTE,
			},
		},
		child("a", "scout", "completed", base - 5 * MINUTE),
		child("b", "reviewer", "completed", base - 4 * MINUTE),
		child("c", "planner", "running", base - 2 * MINUTE),
	];
}

function writeArchive(
	scope: WsParams<"session.resources">,
	records: ResourceRecord[],
	logs: Record<string, string> = { "cmd-suite-26": "SUITE_26_LOG\n" },
): void {
	const dir = join(E2E_DATA_DIR, "resource-history", scope.workspaceId, scope.sessionId);
	mkdirSync(join(dir, "logs"), { recursive: true });
	writeFileSync(
		join(dir, "index.jsonl"),
		`${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
	);
	for (const [id, text] of Object.entries(logs))
		writeFileSync(join(dir, "logs", `${id}.json`), JSON.stringify({ text, truncated: false }));
}

test("Resources keeps a chat's archived history: the tool folds and pages it, its highlight follows the open tab, and an interrupted run says its log is gone", async ({
	page,
}) => {
	let sessionId: string | undefined;
	const historyReads: WsParams<"session.resourceHistory">[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		let seeded = false;
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				if (!seeded && sessionId && scope.sessionId === sessionId) {
					writeArchive(scope, archivedHistory(sessionId, Date.now() - 40 * MINUTE));
					seeded = true;
				}
			}
			if ("method" in frame && frame.method === "session.resourceHistory")
				historyReads.push(frame.params as WsParams<"session.resourceHistory">);
			server.send(message);
		});
	});
	await openFixtureProject(page);
	sessionId = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Resource history",
		messages: [{ role: "user", text: "Show the archived resources.", timestamp: Date.now() }],
	}).id;
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Resource history");

	await expect(page.getByTestId("island-bubbles")).toHaveCount(0);
	await expectResourcesCount(page, "0");

	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const tab = page.getByTestId("resource-tab");
	const commands = pane.getByTestId("resources-commands");
	const toggle = (section: string) =>
		pane.locator(`[data-testid="resources-section-toggle"][data-section="${section}"]`);
	// Nothing runs any more (the host restarted), so each kind collapses to its header line.
	await expect(toggle("command")).toHaveAttribute("aria-expanded", "false");
	await expect(toggle("command")).toHaveAccessibleName(
		"Commands, 27 finished: 24 done, 2 failed, 1 stopped or interrupted",
	);
	await expect(commands.getByTestId("resource-command")).toHaveCount(0);
	await expect(commands.getByTestId("resources-fold")).toHaveCount(0);
	await expect(pane).toContainText("History and logs are kept until this workspace is archived.");
	const subagents = pane.getByTestId("resources-subagents");
	await expect(toggle("subagent")).toHaveAttribute("aria-expanded", "false");
	await expect(subagents.getByTestId("resource-subagent")).toHaveCount(0);
	const sections = await pane
		.getByTestId("resources-section-toggle")
		.evaluateAll((toggles) => toggles.map((element) => element.getAttribute("data-section")));
	expect(sections.slice(0, 2)).toEqual(["subagent", "command"]);
	await shot(pane, "chat-resources", "history-folded");

	// Opened, a kind with no live work shows its history straight away — no second fold.
	await toggle("command").click();
	await expect(toggle("command")).toHaveAttribute("aria-expanded", "true");
	await expect(commands.getByTestId("resources-fold")).toHaveCount(0);
	await expect(commands.getByTestId("resources-collapse")).toHaveCount(0);
	await expect(commands.getByTestId("resource-command")).toHaveCount(20);
	const suite = commands.locator('[data-resource-id="cmd-suite-26"]');
	await suite.getByRole("treeitem").click();
	await expect(suite).toHaveAttribute("data-selected", "true");
	await expect(tab).toHaveAttribute("data-preview", "true");
	await expect(tab.getByTestId("command-log-output")).toContainText("SUITE_26_LOG");
	const more = commands.getByTestId("resources-show-more");
	await expect(more).toHaveText("Show 7 more · 7 left");
	await more.click();
	await expect(commands.getByTestId("resource-command")).toHaveCount(27);
	await expect(more).toHaveCount(0);
	expect(historyReads).toHaveLength(1);
	expect(historyReads[0]).toMatchObject({ kind: "command", before: { id: "cmd-suite-07" } });
	await shot(pane, "chat-resources", "history-open");

	const dev = commands.locator('[data-resource-id="cmd-dev"]');
	await expect(dev).toHaveAttribute("data-state", "interrupted");
	await dev.getByRole("treeitem").dblclick();
	await expect(dev).toHaveAttribute("data-selected", "true");
	await expect(suite).not.toHaveAttribute("data-selected");
	await expect(tab).not.toHaveAttribute("data-preview");
	await expect(tab.getByTestId("resource-detail-interrupted")).toBeVisible();
	await expect(tab.getByTestId("command-log-unavailable")).toHaveText(
		"The log wasn’t saved — the host stopped while this command was running.",
	);
	await shot(page.getByTestId("center-tabs"), "chat-resources", "history-interrupted");

	// Collapsed by hand, the section keeps only the selected row under its header.
	await toggle("command").click();
	await expect(toggle("command")).toHaveAttribute("aria-expanded", "false");
	await expect(commands.getByTestId("resource-command")).toHaveCount(1);
	await expect(dev).toHaveAttribute("data-selected", "true");

	await toggle("subagent").click();
	const firstSubagent = subagents.getByTestId("resource-subagent").first();
	const firstSubagentId = await firstSubagent.getAttribute("data-resource-id");
	await firstSubagent.getByRole("treeitem").dblclick();
	const kept = subagents.locator(`[data-resource-id="${firstSubagentId}"]`);
	await expect(kept).toHaveAttribute("data-selected", "true");
	await expect(tab).not.toHaveAttribute("data-preview");
	await expect(tab).toHaveAttribute("data-resource", "subagent");
	await expect(dev).toHaveCount(0);
	await page
		.locator('[data-testid="editor-tab"][data-kind="resource"]')
		.filter({ hasText: "dev server" })
		.getByRole("tab")
		.click();
	await expect(dev).toHaveAttribute("data-selected", "true");
	await expect(kept).not.toHaveAttribute("data-selected");
});

test("a kept tab for a command from an older history page still shows its log after a reload", async ({
	page,
}) => {
	let sessionId: string | undefined;
	let seeded = false;
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				if (!seeded && sessionId && scope.sessionId === sessionId) {
					writeArchive(scope, archivedHistory(sessionId, Date.now() - 40 * MINUTE), {
						"cmd-suite-02": "SUITE_02_LOG\n",
					});
					seeded = true;
				}
			}
			server.send(message);
		});
	});
	await openFixtureProject(page);
	sessionId = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Resource history reload",
		messages: [{ role: "user", text: "Keep an archived log open.", timestamp: Date.now() }],
	}).id;
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Resource history reload");

	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	const commands = pane.getByTestId("resources-commands");
	const toggle = pane.locator('[data-testid="resources-section-toggle"][data-section="command"]');
	await toggle.click();
	await commands.getByTestId("resources-show-more").click();
	const archived = commands.locator('[data-resource-id="cmd-suite-02"]');
	await archived.getByRole("treeitem").dblclick();
	const tab = page.getByTestId("resource-tab");
	await expect(tab).not.toHaveAttribute("data-preview");
	await expect(tab.getByTestId("command-log-output")).toContainText("SUITE_02_LOG");

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(archived).toHaveCount(0);
	await expect(tab.getByTestId("command-log-output")).toContainText("SUITE_02_LOG");
	await expect(tab).toContainText("suite 02");
	await expect(tab.getByTestId("resource-tab-unavailable")).toHaveCount(0);
});
