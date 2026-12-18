import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { WsRequest } from "@thinkrail/contracts";
import {
	closeSettings,
	enterDefaultWorkspace,
	openAppFresh,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	revealWorkbenchTool,
} from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { E2E_FIXTURE_REPO, E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const BUN = resolveBunExecutable();
const STDIO_SERVER = fileURLToPath(
	new URL("../packages/server/src/agent/mcp/fixtures/stdioServer.ts", import.meta.url),
);
const USER_CONFIG = join(E2E_PI_AGENT_DIR, "mcp.json");
const MCP_LOG = join(E2E_PI_AGENT_DIR, "mcp.log");
const PROJECT_CONFIG_DIR = join(E2E_FIXTURE_REPO, ".pi");

async function openMcpSettings(page: Page): Promise<void> {
	await openSettingsSection(page, "mcp");
	await expect(page.getByTestId("settings-mcp")).toBeVisible();
}

function serverRow(page: Page, name: string) {
	return page.locator(`[data-testid="mcp-server-row"][data-name="${name}"]`);
}

function groupRow(page: Page, group: "mcp-user-servers" | "mcp-project-servers", name: string) {
	return page.getByTestId(group).locator(`[data-testid="mcp-server-row"][data-name="${name}"]`);
}

/** Switches pi's built-in MCP client through the wire, as another window would; also the tests' cleanup. */
async function setMcpClient(page: Page, enabled: boolean): Promise<void> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await wire.request("packages.setResourceEnabled", {
			path: "builtin:mcp",
			type: "extensions",
			scope: "user",
			enabled,
		});
	} finally {
		wire.close();
	}
}

/** Routes the app's socket so a test can hold chosen requests and release them one by one. */
async function holdRequests(
	page: Page,
	shouldHold: (frame: { method: string | undefined; text: string }) => boolean,
	dropPush: (push: { channel: string | undefined }) => boolean = () => false,
) {
	const held: { id: string; text: string }[] = [];
	const delivered = new Set<string>();
	let toServer: ((message: string) => void) | undefined;
	let toPage: ((message: string) => void) | undefined;
	const rendered = () =>
		page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		);
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		toServer = (message) => server.send(message);
		toPage = (message) => route.send(message);
		route.onMessage((message) => {
			const text = message.toString();
			const frame = JSON.parse(text) as { id?: string; method?: string };
			if (frame.id && shouldHold({ method: frame.method, text })) {
				held.push({ id: frame.id, text });
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => {
			const reply = JSON.parse(message.toString()) as { id?: string; channel?: string };
			if (!reply.id && dropPush({ channel: reply.channel })) return;
			route.send(message);
			if (reply.id) delivered.add(reply.id);
		});
	});
	return {
		held,
		/** Sends the held request, waits for its reply to reach the page and for the page to render it. */
		async release(request: { id: string; text: string }) {
			held.splice(held.indexOf(request), 1);
			toServer?.(request.text);
			await expect.poll(() => delivered.has(request.id), { timeout: 15_000 }).toBe(true);
			await rendered();
		},
		/** Answers the held request in the host's place, then waits for the page to render it. */
		async answer(
			request: { id: string; text: string },
			reply: { ok: boolean; result?: unknown; error?: string },
		) {
			held.splice(held.indexOf(request), 1);
			toPage?.(JSON.stringify({ id: request.id, ...reply }));
			await rendered();
		},
	};
}

function userEntry(name: string): Record<string, unknown> | undefined {
	const config = JSON.parse(readFileSync(USER_CONFIG, "utf8")) as {
		mcpServers?: Record<string, Record<string, unknown>>;
	};
	return config.mcpServers?.[name];
}

test("MCP form fields and segment groups have accessible names", async ({ page }) => {
	await openFixtureProject(page);
	await enterDefaultWorkspace(page);
	await openMcpSettings(page);
	await page.getByTestId("mcp-empty-add").click();
	const dialog = page.getByTestId("mcp-add-dialog");
	await dialog.getByText("Name", { exact: true }).click();
	await shot(dialog, "mcp-settings", "accessible-fields");
	await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
	await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
	for (const name of ["Command", "Arguments", "Description"]) {
		await expect(dialog.getByRole("textbox", { name, exact: true })).toBeVisible();
	}
	await expect(
		dialog.getByRole("group", { name: "Configuration format", exact: true }),
	).toBeVisible();
	await expect(dialog.getByRole("group", { name: "Scope", exact: true })).toBeVisible();
	await expect(dialog.getByRole("group", { name: "Exposure", exact: true })).toBeVisible();
	const transport = dialog.getByRole("group", { name: "Transport", exact: true });
	await transport.getByRole("button", { name: "HTTP URL", exact: true }).click();
	await expect(dialog.getByRole("textbox", { name: "URL", exact: true })).toBeVisible();
	await dialog.getByRole("button", { name: "Paste JSON", exact: true }).click();
	await expect(dialog.getByRole("textbox", { name: "mcpServers JSON", exact: true })).toBeVisible();
});

type McpWrite = WsRequest<"mcp.add"> | WsRequest<"mcp.setProjectOverride">;

async function interceptMcpWrites(
	page: Page,
	intercept: (write: McpWrite) => McpWrite | string,
): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			let frame: McpWrite | null;
			try {
				frame = JSON.parse(message.toString()) as McpWrite | null;
			} catch {
				server.send(message);
				return;
			}
			if (frame?.id && (frame.method === "mcp.add" || frame.method === "mcp.setProjectOverride")) {
				const result = intercept(frame);
				if (typeof result === "string") {
					browser.send(JSON.stringify({ id: frame.id, ok: false, error: result }));
				} else server.send(JSON.stringify(result));
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
}

test("a preset's failed project opt-in closes Add and retries from its row without adding again", async ({
	page,
}) => {
	rmSync(USER_CONFIG, { force: true });
	const writes: McpWrite[] = [];
	await interceptMcpWrites(page, (write) => {
		writes.push(write);
		if (write.method === "mcp.add" && write.params.name === "playwright") {
			return {
				...write,
				params: {
					...write.params,
					entry: { ...write.params.entry, command: BUN, args: [STDIO_SERVER] },
				},
			};
		}
		if (
			write.method === "mcp.setProjectOverride" &&
			writes.filter((request) => request.method === "mcp.setProjectOverride").length === 1
		) {
			return "Project enable response unavailable";
		}
		return write;
	});
	try {
		await openFixtureProject(page);
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "Preset MCP chat",
			messages: [{ role: "user", text: "Use the fixture server.", timestamp: Date.now() }],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "Preset MCP chat");
		await openMcpSettings(page);
		await page.getByTestId("mcp-empty-add").click();
		const dialog = page.getByTestId("mcp-add-dialog");
		await dialog.locator('[data-preset="playwright"]').getByTestId("mcp-preset-add").click();
		await expect(dialog.getByTestId("mcp-run-review")).toContainText("@playwright/mcp@");
		await dialog.getByTestId("mcp-add-confirm").click();
		await expect(dialog).toBeHidden();
		await expect(page.getByTestId("mcp-add-errors")).toHaveCount(0);

		const row = serverRow(page, "playwright");
		await expect(row).toHaveAttribute("data-scope", "user");
		await expect(row.getByRole("alert")).toHaveText(
			"Added, couldn't confirm enabling for this project; use its switch to retry. Project enable response unavailable",
		);
		const toggle = row.getByTestId("mcp-server-toggle");
		await expect(toggle).toBeEnabled();
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		expect(writes.map((write) => write.method)).toEqual(["mcp.add", "mcp.setProjectOverride"]);
		expect(writes[0]?.params).toMatchObject({
			name: "playwright",
			scope: "user",
			entry: { command: "npx", enabled: false },
		});

		await toggle.click();
		await expect(row.getByRole("alert")).toHaveCount(0);
		await expect(toggle).toHaveAttribute("aria-checked", "true");
		await expect(row.getByTestId("mcp-server-status")).toHaveText("Connected · 4 tools", {
			timeout: 30_000,
		});
		expect(writes.map((write) => write.method)).toEqual([
			"mcp.add",
			"mcp.setProjectOverride",
			"mcp.setProjectOverride",
		]);
		expect(writes[2]?.params).toEqual({
			workspaceId: expect.any(String),
			name: "playwright",
			enabled: true,
		});
		expect(writes[2]?.params).toEqual(writes[1]?.params);
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a partially successful JSON import keeps only failed adds for retry and never opts in", async ({
	page,
}) => {
	rmSync(USER_CONFIG, { force: true });
	const writes: McpWrite[] = [];
	await interceptMcpWrites(page, (write) => {
		writes.push(write);
		if (
			write.method === "mcp.add" &&
			write.params.name === "retry-fixture" &&
			writes.filter((request) => request.params.name === "retry-fixture").length === 1
		) {
			return "Add refused for fixture";
		}
		return write;
	});
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		await page.getByTestId("mcp-empty-import").click();
		const dialog = page.getByTestId("mcp-add-dialog");
		const entry = { command: BUN, args: [STDIO_SERVER], enabled: false };
		await dialog
			.getByTestId("mcp-json-input")
			.fill(JSON.stringify({ mcpServers: { "saved-fixture": entry, "retry-fixture": entry } }));
		await dialog.getByTestId("mcp-add-submit").click();
		await dialog.getByTestId("mcp-add-confirm").click();
		await expect(dialog.getByTestId("mcp-add-errors")).toHaveText(
			"retry-fixture: Add refused for fixture",
		);
		await expect(dialog.getByTestId("mcp-json-input")).toHaveValue(
			JSON.stringify({ mcpServers: { "retry-fixture": entry } }, null, 2),
		);
		await dialog.getByTestId("mcp-add-submit").click();
		await dialog.getByTestId("mcp-add-confirm").click();
		await expect(dialog).toBeHidden();
		await expect(serverRow(page, "saved-fixture")).toBeVisible();
		await expect(serverRow(page, "retry-fixture")).toBeVisible();
		expect(writes.map((write) => [write.method, write.params.name])).toEqual([
			["mcp.add", "saved-fixture"],
			["mcp.add", "retry-fixture"],
			["mcp.add", "retry-fixture"],
		]);
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a stdio server added through the form connects in a chat, is disabled there, and is removed", async ({
	page,
}) => {
	rmSync(USER_CONFIG, { force: true });
	try {
		await openFixtureProject(page);
		const at = Date.now();
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "MCP chat",
			messages: [
				{ role: "user", text: "Use the fixture server.", timestamp: at },
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "call-fixture-echo",
							name: "mcp__fixture__echo",
							arguments: { text: "ping" },
						},
					],
					stopReason: "toolUse",
					timestamp: at + 1,
				},
				{
					role: "toolResult",
					toolCallId: "call-fixture-echo",
					toolName: "mcp__fixture__echo",
					content: [{ type: "text", text: "ECHO_PING" }],
					details: { server: "fixture", tool: "echo" },
					isError: false,
					timestamp: at + 2,
				},
			],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "MCP chat");

		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		await expect(settings.getByTestId("mcp-confirm-text")).toHaveText(
			"ThinkRail asks in the chat before MCP calls that may change data. Always allow trusts a tool in every chat of this project; those tools are listed on their server below.",
		);
		await expect(settings.getByTestId("mcp-host-notice")).toHaveText(
			"Servers run on the host that runs ThinkRail and inherit its environment.",
		);
		await settings.getByTestId("mcp-empty-add").click();
		const dialog = page.getByTestId("mcp-add-dialog");
		await dialog.getByTestId("mcp-form-name").fill("fixture");
		await dialog.getByTestId("mcp-form-command").fill(BUN);
		await dialog.getByTestId("mcp-form-args").fill(STDIO_SERVER);
		await dialog.getByTestId("mcp-form-add-value").click();
		await dialog.getByTestId("mcp-form-value-name").fill("FIXTURE_TOKEN");
		await dialog.getByTestId("mcp-form-value-value").fill("plain-secret");
		await dialog.getByTestId("mcp-add-submit").click();
		await expect(dialog.getByRole("alert")).toContainText('"FIXTURE_TOKEN" is not a reference');
		await expect(dialog.getByTestId("mcp-run-review")).toHaveCount(0);
		await dialog.getByTestId("mcp-form-value-value").fill(`\${HOME}`);
		await dialog.getByTestId("mcp-add-submit").click();
		await expect(dialog.getByTestId("mcp-run-item")).toContainText(STDIO_SERVER);
		await dialog.getByTestId("mcp-add-confirm").click();
		await expect(dialog).toBeHidden();
		await expect(settings.getByTestId("mcp-feedback")).toHaveText(
			"Saved — applies to open chats as they reload; a busy chat waits until it is idle.",
		);

		const row = serverRow(page, "fixture");
		await expect(groupRow(page, "mcp-user-servers", "fixture")).toHaveCount(1);
		await expect(row).toHaveAttribute("data-scope", "user");
		await expect(row.getByTestId("mcp-server-transport")).toContainText("stdio");
		await expect(row.getByTestId("mcp-server-status")).toHaveText("Connected · 4 tools", {
			timeout: 30_000,
		});
		await closeSettings(page);

		await openChatMenu(page);
		await page.getByTestId("resources-trigger").click();
		const pane = page.getByTestId("resources-pane");
		await expect(pane.getByTestId("resources-section-toggle")).toHaveCount(0);
		const chatRow = mcpPopoverRow(page, "fixture");
		await openMcpPopover(page);
		await expect(chatRow).toHaveAttribute("data-state", "connected", { timeout: 30_000 });
		await expect(chatRow.getByTestId("resources-mcp-popover-state")).toHaveText("4 tools · 1 call");
		await expect(chatRow.getByTestId("resources-mcp-use")).toHaveAttribute("aria-checked", "true");
		await expect(pane.getByTestId("resources-mcp-summary")).toHaveText(
			"· 1 connected · 1 used in this chat",
		);
		await expect(pane.getByTestId("resources-mcp-chips")).toHaveCount(0);
		await shot(page.getByTestId("resources-mcp-popover"), "chat-resources", "mcp-popover");
		await chatRow.getByTestId("resources-mcp-popover-open").click();
		await expect(page.getByTestId("resources-mcp-popover")).toBeHidden();
		const chip = mcpChip(pane, "fixture");
		await expect(chip).toHaveAttribute("data-selected", "true");
		await shot(pane.getByTestId("resources-mcp-bar"), "chat-resources", "mcp-bar");
		const tab = page.getByTestId("resource-tab");
		await expect(tab).toHaveAttribute("data-resource", "mcp");
		await expect(tab).toHaveAttribute("data-preview", "true");
		const detail = tab.getByTestId("resource-mcp-detail");
		await expect(detail).toHaveAttribute("data-name", "fixture");
		await expect(detail).toContainText("stdio · runs on host");
		const call = tab.locator('[data-testid="resource-mcp-call"]');
		await expect(call).toHaveCount(1);
		await expect(call).toHaveAttribute("data-status", "done");
		await expect(call).toContainText("echo");
		await call.getByTestId("resource-mcp-call-toggle").click();
		await expect(call).toContainText("ECHO_PING");
		await shot(tab, "chat-resources", "mcp-detail");
		await detail.getByTestId("resource-mcp-disable").click();
		await expect(chip).toHaveAttribute("data-state", "disabled-in-chat", { timeout: 30_000 });
		await expect(detail.getByTestId("resource-mcp-enable")).toBeVisible();
		await openMcpPopover(page);
		await expect(chatRow).toHaveAttribute("data-state", "disabled-in-chat");
		await expect(chatRow.getByTestId("resources-mcp-popover-state")).toHaveText(
			"Disabled in this chat",
		);
		await expect(chatRow.getByTestId("resources-mcp-use")).toHaveAttribute("aria-checked", "false");
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("resources-mcp-popover")).toBeHidden();

		await openMcpSettings(page);
		await row.getByTestId("mcp-server-menu").click();
		const edit = page.getByTestId("mcp-menu-edit");
		await expect(edit).toHaveAttribute("data-disabled", "");
		await expect(edit).toContainText("mcp.json directly");
		await page.getByTestId("mcp-menu-remove").click();
		await page.getByTestId("mcp-remove-confirm").click();
		await expect(row).toHaveCount(0);
		await expect(page.getByTestId("mcp-empty")).toBeVisible();
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

function seedMcpCallHistory(name: string) {
	const at = Date.now();
	return seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name,
		messages: [
			{ role: "user", text: "Echo, then keep a note.", timestamp: at },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-history-echo",
						name: "mcp__fixture__echo",
						arguments: { text: "ping" },
					},
					{
						type: "toolCall",
						id: "call-history-note",
						name: "mcp__fixture__write_note",
						arguments: { text: "remember the island" },
					},
				],
				stopReason: "toolUse",
				timestamp: at + 1,
			},
			{
				role: "toolResult",
				toolCallId: "call-history-echo",
				toolName: "mcp__fixture__echo",
				content: [{ type: "text", text: "ECHO_PING" }],
				details: { server: "fixture", tool: "echo" },
				isError: false,
				timestamp: at + 2,
			},
			{
				role: "toolResult",
				toolCallId: "call-history-note",
				toolName: "mcp__fixture__write_note",
				content: [{ type: "text", text: "Notes are read-only here" }],
				details: { server: "fixture", tool: "write_note" },
				isError: true,
				timestamp: at + 3,
			},
		],
	});
}

/** The Resources tool's MCP bar lists every server of the chat in its popover. */
async function openMcpPopover(page: Page) {
	const trigger = page.getByTestId("resources-pane").getByTestId("resources-mcp-trigger");
	await expect(trigger).toBeVisible({ timeout: 30_000 });
	await trigger.click();
	await expect(page.getByTestId("resources-mcp-popover")).toBeVisible();
}

function mcpPopoverRow(page: Page, name: string) {
	return page
		.getByTestId("resources-mcp-popover")
		.locator(`[data-testid="resources-mcp-popover-row"][data-name="${name}"]`);
}

function mcpChip(pane: Locator, name: string) {
	return pane.locator(`[data-testid="resources-mcp-chip"][data-name="${name}"]`);
}

/** Opens the connected fixture's tab as a preview from its popover row; its chip then shows selected. */
async function revealConnectedFixture(page: Page) {
	await revealWorkbenchTool(page, "resources");
	const pane = page.getByTestId("resources-pane");
	await openMcpPopover(page);
	const row = mcpPopoverRow(page, "fixture");
	await expect(row).toHaveAttribute("data-state", "connected", { timeout: 30_000 });
	await expect(row.getByTestId("resources-mcp-popover-state")).toHaveText("4 tools · 2 calls");
	await row.getByTestId("resources-mcp-popover-open").click();
	const chip = mcpChip(pane, "fixture");
	await expect(chip).toHaveAttribute("data-selected", "true");
	return { pane, chip };
}

test("a server's tab summarizes this chat's calls to it and Show in chat reveals one in the transcript", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { fixture: { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openFixtureProject(page);
		seedMcpCallHistory("MCP history chat");
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "MCP history chat");
		await revealConnectedFixture(page);

		const tab = page.getByTestId("resource-tab");
		await expect(tab).toHaveAttribute("data-resource", "mcp");
		await expect(tab).toHaveAttribute("data-preview", "true");
		await expect(tab.getByTestId("mcp-calls-summary")).toHaveText(
			/^2 calls in this chat\s*1 failed\s*2 of 4 tools used$/,
		);
		const calls = tab.getByTestId("resource-mcp-call");
		await expect(calls).toHaveCount(2);
		const failed = calls.first();
		await expect(failed).toHaveAttribute("data-tool-call-id", "call-history-note");
		await expect(failed).toHaveAttribute("data-status", "error");
		await expect(failed).toContainText("write_note");
		await expect(failed).toContainText('text="remember the island"');
		await expect(failed.getByTestId("resource-mcp-call-result")).toContainText(
			"Notes are read-only here",
		);
		await expect(calls.nth(1)).toHaveAttribute("data-tool-call-id", "call-history-echo");
		await expect(calls.nth(1)).toHaveAttribute("data-status", "done");
		await expect(tab).toContainText("Calls come from this chat's transcript.");

		const viewport = page.viewportSize();
		await page.setViewportSize({ width: 320, height: viewport?.height ?? 720 });
		const width = async (locator: Locator) => (await locator.boundingBox())?.width ?? 0;
		expect(await width(failed.getByText("write_note"))).toBeGreaterThan(24);
		expect(await width(failed.getByTestId("resource-mcp-call-result"))).toBeGreaterThan(24);
		const tabBox = await tab.boundingBox();
		const showBox = await failed.getByTestId("mcp-call-show-in-chat").boundingBox();
		if (!tabBox || !showBox)
			throw new Error("the narrow tab and its Show in chat were not measurable");
		expect(showBox.x + showBox.width).toBeLessThanOrEqual(tabBox.x + tabBox.width);
		if (viewport) await page.setViewportSize(viewport);

		await failed.getByTestId("mcp-call-show-in-chat").click();
		await expect(
			page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]'),
		).toContainText("MCP history chat");
		await expect(page.locator('[data-testid="editor-tab"][data-kind="resource"]')).toHaveCount(1);
		await expect(page.locator("[data-flash]")).toHaveAttribute(
			"data-transcript-item",
			"call-history-note",
		);
		const revealed = page.locator('[data-transcript-item="call-history-note"]');
		await expect(revealed).toBeInViewport();
		await expect(revealed).toContainText("write_note");
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a kept server tab whose chat was closed shows that chat's calls after a reload, leads the Resources tool, and leaves the chat reopenable", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { fixture: { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openFixtureProject(page);
		seedMcpCallHistory("MCP kept tab chat");
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "MCP other chat",
			messages: [{ role: "user", text: "Something else entirely.", timestamp: Date.now() }],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "MCP kept tab chat");
		const { pane, chip } = await revealConnectedFixture(page);
		const chatTabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
		const resourceTab = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
		await chip.getByTestId("resources-mcp-chip-open").dblclick();
		await expect(resourceTab).toHaveAttribute("data-preview", "false");
		await chatTabs.filter({ hasText: "MCP kept tab chat" }).getByTestId("editor-tab-close").click();
		await expect(chatTabs.filter({ hasText: "MCP kept tab chat" })).toHaveCount(0);
		await openPersistedChat(page, "MCP other chat");
		const otherChat = chatTabs.filter({ hasText: "MCP other chat" });
		await otherChat.getByRole("tab").click();
		await expect(otherChat).toHaveAttribute("data-active", "true");
		await expect(pane.getByTestId("resources-scope")).toContainText("MCP other chat");

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await expect(otherChat).toHaveAttribute("data-active", "true");
		await expect(pane.getByTestId("resources-scope")).toContainText("MCP other chat");
		await resourceTab.getByRole("tab").click();
		const tab = page.getByTestId("resource-tab");
		await expect(tab).toHaveAttribute("data-resource", "mcp");
		await expect(tab.getByTestId("mcp-calls-summary")).toHaveText(
			/^2 calls in this chat\s*1 failed\s*2 of 4 tools used$/,
			{ timeout: 30_000 },
		);
		await expect(tab.getByTestId("resource-mcp-call")).toHaveCount(2);
		await expect(pane.getByTestId("resources-scope")).not.toContainText("MCP other chat");
		await expect(chip).toHaveAttribute("data-selected", "true");
		await expect(chatTabs.filter({ hasText: "MCP kept tab chat" })).toHaveCount(0);

		const kept = chatTabs.filter({ hasText: "MCP kept tab chat" });
		const view = page.getByTestId("chat-view").filter({ visible: true });
		await tab.getByTestId("resource-mcp-call").first().click();
		await tab.getByTestId("mcp-call-show-in-chat").first().click();
		await expect(kept).toHaveAttribute("data-active", "true");
		await expect(view.getByTestId("chat-message").first()).toBeVisible();
		await kept.getByTestId("editor-tab-close").click();
		await expect(kept).toHaveCount(0);
		await openPersistedChat(page, "MCP kept tab chat");
		await expect(kept).toHaveAttribute("data-active", "true");
		await expect(view.getByTestId("chat-message").first()).toBeVisible();
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a kept server tab re-reads its closed chat's transcript after a reconnect", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { fixture: { command: BUN, args: [STDIO_SERVER] } } }),
	);
	const reads: { socket: number; sessionId: unknown }[] = [];
	const sockets: { close: () => Promise<void> }[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const socket = sockets.length;
		const server = route.connectToServer();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as {
				method?: string;
				params?: { sessionId?: unknown };
			};
			if (frame.method === "session.getMessages")
				reads.push({ socket, sessionId: frame.params?.sessionId });
			server.send(message);
		});
		sockets.push({ close: () => route.close({ code: 1012, reason: "Reconnect probe" }) });
	});
	try {
		await openFixtureProject(page);
		const seeded = seedMcpCallHistory("MCP reconnect chat");
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "MCP reconnect chat");
		const { chip } = await revealConnectedFixture(page);
		const chatTabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
		const resourceTab = page.locator('[data-testid="editor-tab"][data-kind="resource"]');
		await chip.getByTestId("resources-mcp-chip-open").dblclick();
		await expect(resourceTab).toHaveAttribute("data-preview", "false");
		const sourceChat = chatTabs.filter({ hasText: "MCP reconnect chat" });
		await sourceChat.getByTestId("editor-tab-close").click();
		await expect(sourceChat).toHaveCount(0);
		await expect(resourceTab).toHaveAttribute("data-active", "true");
		const tab = page.getByTestId("resource-tab");
		await expect(tab.getByTestId("resource-mcp-call")).toHaveCount(2, { timeout: 30_000 });

		const before = sockets.length;
		await sockets.at(-1)?.close();
		await expect.poll(() => sockets.length).toBeGreaterThan(before);
		await expect(page.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{
				timeout: 30_000,
			},
		);
		await expect
			.poll(() => reads.some((read) => read.socket >= before && read.sessionId === seeded.id))
			.toBe(true);
		await expect(tab.getByTestId("resource-mcp-call")).toHaveCount(2);
		await expect(sourceChat).toHaveCount(0);
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a not-running server opens a chat; a failed one reconnects per chat and shows its masked log", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({
			mcpServers: {
				broken: { command: BUN, args: ["-e", "console.error('fixture boom'); process.exit(1)"] },
			},
		}),
	);
	writeFileSync(
		MCP_LOG,
		[
			"2026-10-08T09:00:00.000Z [broken] error fixture log line api_key=fixture-log-secret",
			"2026-10-08T09:00:01.000Z [other] info unrelated line",
			"",
		].join("\n"),
	);
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const row = serverRow(page, "broken");
		await expect(row).toHaveAttribute("data-state", "not-running");
		const openChat = row.getByTestId("mcp-server-action");
		await expect(openChat).toHaveAttribute("data-action", "open-chat");
		await openChat.click();
		await expect(page.getByTestId("settings-dialog")).toBeHidden();
		await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(1);

		await openMcpSettings(page);
		await expect(row).toHaveAttribute("data-state", "failed", { timeout: 30_000 });
		const reconnect = row.getByTestId("mcp-server-action");
		await expect(reconnect).toHaveAttribute("data-action", "reconnect");
		await reconnect.click();
		await expect(row.getByRole("alert")).toContainText("failed to connect", { timeout: 30_000 });

		const showLog = row.getByTestId("mcp-server-secondary");
		await expect(showLog).toHaveAttribute("data-action", "show-log");
		await showLog.click();
		const log = page.getByTestId("mcp-log-dialog");
		await expect(log.getByTestId("mcp-log-report")).toContainText("fixture boom");
		await expect(log.getByTestId("mcp-log-text")).toHaveText(
			"2026-10-08T09:00:00.000Z [broken] error fixture log line api_key=***",
		);
		await expect(log).toContainText(MCP_LOG);
		await expect(log).not.toContainText("fixture-log-secret");
		await expect(log).not.toContainText("unrelated line");
	} finally {
		rmSync(USER_CONFIG, { force: true });
		rmSync(MCP_LOG, { force: true });
	}
});

test("an unreadable user mcp.json is named in Settings with an edit hint while no server parses", async ({
	page,
}) => {
	writeFileSync(USER_CONFIG, '{ "mcpServers": { "fixture": ');
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const notice = settings.getByTestId("mcp-config-error");
		await expect(notice).toHaveAttribute("data-source", USER_CONFIG);
		await expect(notice).toContainText(`Problem in ${USER_CONFIG}`);
		await expect(notice).toContainText("Edit the file directly");
		await expect(settings.getByTestId("mcp-empty")).toBeVisible();
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("a repository-defined server flags the chat, waits for approval and starts once approved", async ({
	page,
}) => {
	mkdirSync(PROJECT_CONFIG_DIR, { recursive: true });
	writeFileSync(
		join(PROJECT_CONFIG_DIR, "mcp.json"),
		JSON.stringify(
			{
				mcpServers: {
					"repo-fixture": {
						command: BUN,
						args: [STDIO_SERVER, "--api-key", "fixture-arg-secret"],
						env: { FIXTURE_HOME: `\${HOME}`, FIXTURE_SECRET: "fixture-literal-secret" },
					},
				},
			},
			null,
			2,
		),
	);
	try {
		await openFixtureProject(page);
		const notice = page.getByTestId("project-trust-notice");
		await expect(notice.getByTestId("project-trust-enables")).toContainText(
			"Its 1 MCP server still needs your approval one by one.",
		);
		await notice.getByTestId("project-trust-button").click();
		await expect(notice).toHaveAttribute("data-state", "trusted");
		await notice.getByTestId("project-untrust-button").click();
		await page.getByTestId("project-untrust-confirm").click();
		await expect(notice).toHaveAttribute("data-state", "untrusted");
		await notice.getByTestId("project-trust-button").click();
		await expect(notice).toHaveAttribute("data-state", "trusted");
		seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "Repo MCP chat",
			messages: [{ role: "user", text: "Use the repository server.", timestamp: Date.now() }],
		});
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, "Repo MCP chat");

		await expect(page.getByTestId("chat-header-more")).toHaveAttribute("data-attention", "true", {
			timeout: 30_000,
		});
		await revealWorkbenchTool(page, "resources");
		const pane = page.getByTestId("resources-pane");
		await expect(pane.getByTestId("resources-mcp-warning")).toHaveText("1 awaits approval");
		const chip = mcpChip(pane, "repo-fixture");
		await expect(chip).toHaveAttribute("data-state", "pending-approval");
		await expect(chip.getByTestId("resources-mcp-chip-action")).toHaveText("Review");
		await shot(pane.getByTestId("resources-mcp-bar"), "chat-resources", "mcp-bar-attention");
		const attention = (await openChatMenu(page)).getByTestId("resources-mcp-attention");
		await expect(attention).toHaveAttribute("data-count", "1");
		await attention.click();
		await expect(page.getByTestId("settings-mcp")).toBeVisible();
		const row = serverRow(page, "repo-fixture");
		await expect(row).toHaveAttribute("data-state", "pending-approval");
		await expect(groupRow(page, "mcp-project-servers", "repo-fixture")).toHaveCount(1);
		await expect(row).toHaveAttribute("data-scope", "project");
		await expect(row.getByTestId("mcp-server-status")).toHaveText("Pending approval");
		await expect(row.getByTestId("mcp-server-toggle")).toBeDisabled();

		await row.getByTestId("mcp-server-action").click();
		const dialog = page.getByTestId("mcp-approve-dialog");
		await expect(dialog.getByTestId("mcp-approve-run")).toContainText(
			`${STDIO_SERVER} --api-key ***`,
		);
		const env = dialog.getByTestId("mcp-approve-env");
		await expect(env).toContainText(`FIXTURE_HOME=\${HOME}`);
		await expect(env).toContainText("FIXTURE_SECRET=<literal value hidden>");
		await expect(dialog).not.toContainText("fixture-literal-secret");
		await expect(dialog).not.toContainText("fixture-arg-secret");
		await dialog.getByTestId("mcp-approve-confirm").click();
		await expect(dialog).toBeHidden();

		await expect(row.getByTestId("mcp-server-status")).toHaveText("Connected · 4 tools", {
			timeout: 30_000,
		});
		await expect(row.getByTestId("mcp-server-toggle")).toBeEnabled();
		await row.getByTestId("mcp-server-menu").click();
		await page.getByTestId("mcp-menu-edit").click();
		const editor = page.getByTestId("mcp-edit-dialog");
		await expect(
			editor.getByRole("textbox", { name: "Server configuration JSON", exact: true }),
		).toBeVisible();
		await expect(editor.getByTestId("mcp-edit-input")).toHaveValue(
			/"FIXTURE_SECRET": "<literal value hidden>"/,
		);
		await expect(editor.getByTestId("mcp-edit-input")).not.toHaveValue(/fixture-literal-secret/);
		await editor.getByRole("button", { name: "Cancel" }).click();
		await expect(editor).toBeHidden();
		await closeSettings(page);
		await expect(attention).toHaveCount(0, { timeout: 30_000 });
		await expect(pane.getByTestId("resources-mcp-summary")).toHaveText("· 1 connected");
		await expect(pane.getByTestId("resources-mcp-chips")).toHaveCount(0);
	} finally {
		rmSync(PROJECT_CONFIG_DIR, { recursive: true, force: true });
	}
});

test("with no workspace open, user servers are listed, added, switched off for every project and removed", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		await expect(settings.getByTestId("mcp-no-workspace")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-project-servers")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-project-servers-hint")).toHaveText(
			"Project servers appear when a workspace is open.",
		);
		const alpha = groupRow(page, "mcp-user-servers", "user-alpha");
		await expect(alpha.getByTestId("mcp-server-status")).toHaveText("On");
		await expect(alpha.getByTestId("mcp-server-action")).toHaveCount(0);

		await settings.getByTestId("mcp-add").click();
		const dialog = page.getByTestId("mcp-add-dialog");
		await expect(dialog.getByTestId("mcp-add-scope")).toHaveCount(0);
		await expect(dialog.getByTestId("mcp-add-user-only")).toBeVisible();
		await dialog.getByTestId("mcp-form-name").fill("user-beta");
		await dialog.getByTestId("mcp-form-command").fill(BUN);
		await dialog.getByTestId("mcp-form-args").fill(STDIO_SERVER);
		await dialog.getByTestId("mcp-add-submit").click();
		await dialog.getByTestId("mcp-add-confirm").click();
		await expect(dialog).toBeHidden();
		const beta = groupRow(page, "mcp-user-servers", "user-beta");
		await expect(beta.getByTestId("mcp-server-status")).toHaveText("On");
		await expect(settings.getByTestId("mcp-feedback")).toContainText("pi CLI");
		expect(userEntry("user-beta")).toMatchObject({ command: BUN, args: [STDIO_SERVER] });

		const toggle = beta.getByTestId("mcp-server-toggle");
		await expect(toggle).toHaveAttribute("aria-label", "Disable user-beta");
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		await expect(beta).toContainText("Turned off.");
		await expect(beta).not.toContainText("this project");
		expect(userEntry("user-beta")?.enabled).toBe(false);
		await toggle.click();
		await expect(toggle).toHaveAttribute("aria-checked", "true");
		await expect.poll(() => userEntry("user-beta")?.enabled).toBeUndefined();

		await beta.focus();
		await page.keyboard.press("Delete");
		await expect(page.getByRole("alertdialog", { name: "Remove user-beta?" })).toBeVisible();
		await page.getByTestId("mcp-remove-confirm").click();
		await expect(beta).toHaveCount(0);
		expect(userEntry("user-beta")).toBeUndefined();
		await expect(alpha).toBeFocused();
		await expect(settings.getByTestId("mcp-project-servers-hint")).toBeVisible();
		await closeSettings(page);
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("switching pi's MCP client off and back on from Engine features updates the page without reopening it", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const add = settings.getByTestId("mcp-add");
		const engine = settings.getByTestId("settings-builtins");
		const mcpSwitch = engine.getByTestId("builtin-toggle-mcp");
		await expect(add).toBeEnabled();
		await expect(mcpSwitch).toHaveAttribute("data-active", "true");

		await mcpSwitch.click();
		await expect(mcpSwitch).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible();
		await expect(add).toBeDisabled();

		await engine.getByRole("button", { name: "Reset MCP client to default" }).click();
		await expect(mcpSwitch).toHaveAttribute("data-active", "true", { timeout: 15_000 });
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toHaveCount(0);
		await expect(add).toBeEnabled();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("pi's MCP client switched off elsewhere updates Engine features and the page's controls here", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const mcpSwitch = settings.getByTestId("builtin-toggle-mcp");
		await expect(mcpSwitch).toHaveAttribute("data-active", "true");
		await expect(settings.getByTestId("mcp-add")).toBeEnabled();

		await setMcpClient(page, false);
		await expect(mcpSwitch).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible();
		await expect(settings.getByTestId("mcp-add")).toBeDisabled();

		await setMcpClient(page, true);
		await expect(mcpSwitch).toHaveAttribute("data-active", "true", { timeout: 15_000 });
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-add")).toBeEnabled();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("after the MCP client switch a workspace page shows no list until a fresh read succeeds, even across sections", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	let mode: "pass" | "drop" | "hold" = "pass";
	const dropped: { workspaceId?: string }[] = [];
	const held: string[] = [];
	let toServer: ((message: string) => void) | undefined;
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		toServer = (message) => server.send(message);
		route.onMessage((message) => {
			const text = message.toString();
			const frame = JSON.parse(text) as {
				id?: string;
				method?: string;
				params?: { workspaceId?: string };
			};
			if (frame.method === "packages.setResourceEnabled" && mode === "pass") mode = "drop";
			if (frame.method === "mcp.list" && frame.id && mode === "drop") {
				dropped.push(frame.params ?? {});
				route.send(JSON.stringify({ id: frame.id, ok: false, error: "e2e: list dropped" }));
				return;
			}
			if (frame.method === "mcp.list" && mode === "hold") {
				held.push(text);
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => route.send(message));
	});
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const mcpSwitch = settings.getByTestId("builtin-toggle-mcp");
		await expect(settings.getByTestId("mcp-project-servers")).toBeVisible();
		await expect(settings.getByTestId("mcp-add")).toBeEnabled();

		await mcpSwitch.click();
		await expect(mcpSwitch).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(settings.getByTestId("mcp-error")).toContainText("e2e: list dropped");
		await expect(settings.getByTestId("mcp-retry")).toBeVisible();
		await expect(settings.getByTestId("mcp-add")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-server-row")).toHaveCount(0);
		expect(dropped.length).toBeGreaterThan(0);
		expect(dropped.every((params) => typeof params.workspaceId === "string")).toBe(true);

		mode = "hold";
		await openSettingsSection(page, "privacy");
		await openMcpSettings(page);
		await expect.poll(() => held.length).toBeGreaterThan(0);
		await expect(settings.getByTestId("mcp-error")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-add")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-server-row")).toHaveCount(0);

		mode = "pass";
		for (const message of held.splice(0)) toServer?.(message);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible();
		await expect(settings.getByTestId("mcp-add")).toBeDisabled();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("a Review read still in flight when pi's MCP client is switched off never opens Approve", async ({
	page,
}) => {
	mkdirSync(PROJECT_CONFIG_DIR, { recursive: true });
	writeFileSync(
		join(PROJECT_CONFIG_DIR, "mcp.json"),
		JSON.stringify({ mcpServers: { "repo-fixture": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	let holdReads = false;
	const socket = await holdRequests(
		page,
		({ method, text }) => holdReads && method === "fs.readFile" && text.includes(".pi/mcp.json"),
	);
	try {
		await openFixtureProject(page);
		const notice = page.getByTestId("project-trust-notice");
		await notice.getByTestId("project-trust-button").click();
		await expect(notice).toHaveAttribute("data-state", "trusted");
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const row = serverRow(page, "repo-fixture");
		await expect(row.getByTestId("mcp-server-action")).toBeEnabled({ timeout: 30_000 });

		holdReads = true;
		await row.getByTestId("mcp-server-action").click();
		await expect.poll(() => socket.held.length).toBe(1);
		holdReads = false;
		await setMcpClient(page, false);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible({ timeout: 15_000 });

		const [read] = socket.held;
		if (!read) throw new Error("the Review read was not held");
		await socket.release(read);
		await expect(settings).toBeVisible();
		await expect(page.getByTestId("mcp-approve-dialog")).toHaveCount(0);
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(PROJECT_CONFIG_DIR, { recursive: true, force: true });
		}
	}
});

test("a list read that a MCP client switch overtook is never shown, even before the switch's first catalog", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	let hold = false;
	const socket = await holdRequests(
		page,
		({ method }) => hold && (method === "mcp.list" || method === "packages.list"),
	);
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		await expect(settings.getByTestId("mcp-add")).toBeEnabled();
		await openSettingsSection(page, "privacy");

		hold = true;
		await openMcpSettings(page);
		await expect
			.poll(() => socket.held.filter((request) => request.text.includes('"mcp.list"')).length)
			.toBeGreaterThan(0);
		const stale = socket.held.find((request) => request.text.includes('"mcp.list"'));
		if (!stale) throw new Error("the remount's list read was not held");
		const catalogs = () =>
			socket.held.filter((request) => request.text.includes('"packages.list"')).length;
		const catalogsBefore = catalogs();
		await setMcpClient(page, false);
		await expect.poll(catalogs, { timeout: 15_000 }).toBeGreaterThan(catalogsBefore);

		await socket.release(stale);
		await expect(settings.getByTestId("mcp-add")).toHaveCount(0);
		await expect(settings.getByTestId("mcp-server-row")).toHaveCount(0);

		hold = false;
		for (const request of [...socket.held]) await socket.release(request);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible({ timeout: 15_000 });
		await expect(settings.getByTestId("mcp-add")).toBeDisabled();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("an open Remove confirmation closes when pi's MCP client is switched elsewhere", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const alpha = groupRow(page, "mcp-user-servers", "user-alpha");
		await alpha.focus();
		await page.keyboard.press("Delete");
		const confirm = page.getByRole("alertdialog", { name: "Remove user-alpha?" });
		await expect(confirm).toBeVisible();

		await setMcpClient(page, false);
		await expect(confirm).toBeHidden({ timeout: 15_000 });
		await expect(
			page.getByTestId("settings-mcp").getByTestId("mcp-handled-elsewhere"),
		).toBeVisible();
		expect(userEntry("user-alpha")).toBeDefined();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("a search jump to Engine features lands while pi's package list is slow, then moves onto its first row", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		route.onMessage((message) => {
			if (message.toString().includes('"packages.list"')) {
				setTimeout(() => server.send(message), 2_500);
			} else server.send(message);
		});
		server.onMessage((message) => route.send(message));
	});
	await openAppFresh(page);
	await openSettingsSection(page, "privacy");
	await page.keyboard.press("s");
	await page.keyboard.type("tool search");
	const hit = page.locator('[data-testid="settings-search-result"][data-result-id="pi-builtins"]');
	await expect(hit).toBeVisible();
	await hit.click();
	await expect(page.getByTestId("settings-nav-mcp")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("builtins-loading")).toBeFocused();
	await expect(page.getByTestId("builtin-row-mcp")).toBeFocused({ timeout: 10_000 });
	await closeSettings(page);
});

test("a search jump to Engine features follows a slow failed package list onto its Retry row", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		const server = route.connectToServer();
		route.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
			if (frame.method === "packages.list" && frame.id) {
				const id = frame.id;
				setTimeout(
					() => route.send(JSON.stringify({ id, ok: false, error: "e2e: catalog down" })),
					2_500,
				);
				return;
			}
			server.send(message);
		});
		server.onMessage((message) => route.send(message));
	});
	await openAppFresh(page);
	await openSettingsSection(page, "privacy");
	await page.keyboard.press("s");
	await page.keyboard.type("tool search");
	const hit = page.locator('[data-testid="settings-search-result"][data-result-id="pi-builtins"]');
	await expect(hit).toBeVisible();
	await hit.click();
	await expect(page.getByTestId("settings-nav-mcp")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("builtins-loading")).toBeFocused();
	await expect(page.getByTestId("builtins-failed")).toBeFocused({ timeout: 10_000 });
	await expect(page.getByTestId("builtins-retry")).toBeVisible();
	await closeSettings(page);
});

test("a search jump to Add MCP servers lands while the page's fresh list read is held, then moves onto Add", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	let holdReads = false;
	const socket = await holdRequests(page, ({ method }) => holdReads && method === "mcp.list");
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		await expect(page.getByTestId("settings-mcp").getByTestId("mcp-add")).toBeEnabled();

		holdReads = true;
		await openSettingsSection(page, "privacy");
		await page.keyboard.press("s");
		await page.keyboard.type("Add MCP servers");
		const hit = page.locator('[data-testid="settings-search-result"][data-result-id="mcp-add"]');
		await expect(hit).toBeVisible();
		await hit.click();
		await expect(page.getByTestId("settings-nav-mcp")).toHaveAttribute("data-active", "true");
		await expect.poll(() => socket.held.length).toBeGreaterThan(0);
		await expect(page.getByTestId("mcp-loading")).toBeFocused();
		const landing = page.getByTestId("mcp-list-landing");
		for (const id of ["mcp-add", "mcp-user-servers", "mcp-project-servers"]) {
			await expect(landing.locator(`[data-setting-id="${id}"]`)).toHaveCount(1);
		}

		holdReads = false;
		for (const request of [...socket.held]) await socket.release(request);
		await expect(
			page.getByTestId("settings-mcp").locator('[data-setting-row="mcp-add"]'),
		).toBeFocused();
		await closeSettings(page);
	} finally {
		rmSync(USER_CONFIG, { force: true });
	}
});

test("an open Add form keeps its draft through the MCP client switch and pauses submitting while read-only", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "user-alpha": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	let holdCatalog = false;
	const adds: string[] = [];
	await holdRequests(page, ({ method, text }) => {
		if (method === "mcp.add") adds.push(text);
		return holdCatalog && method === "packages.list";
	});
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		await expect(settings.getByTestId("builtin-toggle-mcp")).toHaveAttribute("data-active", "true");
		await settings.getByTestId("mcp-add").click();
		const dialog = page.getByTestId("mcp-add-dialog");
		await dialog.getByTestId("mcp-form-name").fill("user-beta");
		await dialog.getByTestId("mcp-form-command").fill(BUN);

		holdCatalog = true;
		await setMcpClient(page, false);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible({ timeout: 15_000 });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("mcp-form-name")).toHaveValue("user-beta");

		await expect(dialog.getByTestId("mcp-add-paused")).toContainText("Your draft is kept");
		await expect(dialog.getByTestId("mcp-add-submit")).toBeDisabled();
		expect(adds).toEqual([]);
		expect(userEntry("user-beta")).toBeUndefined();
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("an open Edit keeps its unsaved JSON through a package change elsewhere and saves once the list is back", async ({
	page,
}) => {
	mkdirSync(PROJECT_CONFIG_DIR, { recursive: true });
	writeFileSync(
		join(PROJECT_CONFIG_DIR, "mcp.json"),
		JSON.stringify({ mcpServers: { "repo-edit": { command: BUN, args: [STDIO_SERVER] } } }),
	);
	const setToolSearch = async (enabled: boolean) => {
		const wire = await E2eWire.connect(Number(new URL(page.url()).port));
		try {
			await wire.request("packages.setResourceEnabled", {
				path: "builtin:tool-search",
				type: "extensions",
				scope: "user",
				enabled,
			});
		} finally {
			wire.close();
		}
	};
	try {
		await openFixtureProject(page);
		const notice = page.getByTestId("project-trust-notice");
		await notice.getByTestId("project-trust-button").click();
		await expect(notice).toHaveAttribute("data-state", "trusted");
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const row = serverRow(page, "repo-edit");
		await expect(row.getByTestId("mcp-server-action")).toBeEnabled({ timeout: 30_000 });
		await row.getByTestId("mcp-server-action").click();
		const approve = page.getByTestId("mcp-approve-dialog");
		await approve.getByTestId("mcp-approve-confirm").click();
		await expect(approve).toBeHidden();
		await row.getByTestId("mcp-server-menu").click();
		await page.getByTestId("mcp-menu-edit").click();
		const editor = page.getByTestId("mcp-edit-dialog");
		const input = editor.getByTestId("mcp-edit-input");
		await expect(input).toBeVisible();
		const draft = JSON.stringify({ command: BUN, args: [STDIO_SERVER, "--edited"] }, null, 2);
		await input.fill(draft);

		await setToolSearch(false);
		await expect(
			page.getByTestId("settings-mcp").getByTestId("builtin-toggle-tool-search"),
		).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(editor).toBeVisible();
		await expect(input).toHaveValue(draft);
		await expect(editor.getByTestId("mcp-edit-save")).toBeEnabled({ timeout: 15_000 });
		await editor.getByTestId("mcp-edit-save").click();
		const confirm = editor.getByTestId("mcp-edit-confirm");
		if (await confirm.isVisible()) await confirm.click();
		await expect(editor).toBeHidden({ timeout: 15_000 });
		expect(readFileSync(join(PROJECT_CONFIG_DIR, "mcp.json"), "utf8")).toContain("--edited");
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setToolSearch(true);
		} finally {
			rmSync(PROJECT_CONFIG_DIR, { recursive: true, force: true });
		}
	}
});

test("granting repository trust elsewhere keeps the engine switches inert until the repository's catalog arrives", async ({
	page,
}) => {
	mkdirSync(PROJECT_CONFIG_DIR, { recursive: true });
	writeFileSync(
		join(PROJECT_CONFIG_DIR, "settings.json"),
		JSON.stringify({ extensions: ["-builtin:mcp"] }),
	);
	let holdCatalog = false;
	const socket = await holdRequests(
		page,
		({ method }) => holdCatalog && method === "packages.list",
	);
	const userSettings = join(E2E_PI_AGENT_DIR, "settings.json");
	const userSettingsBefore = existsSync(userSettings) ? readFileSync(userSettings, "utf8") : null;
	const wire = await (async () => {
		await openFixtureProject(page);
		return E2eWire.connect(Number(new URL(page.url()).port));
	})();
	try {
		const project = (await wire.request("project.list", {}))[0];
		if (!project) throw new Error("Missing fixture project");
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const engine = page.getByTestId("settings-mcp").getByTestId("settings-builtins");
		const mcpSwitch = engine.getByTestId("builtin-toggle-mcp");
		await expect(mcpSwitch).toHaveAttribute("data-active", "true");
		await expect(mcpSwitch).toBeEnabled();

		holdCatalog = true;
		await wire.request("project.setTrust", { id: project.id, trusted: true, resources: true });
		await expect.poll(() => socket.held.length, { timeout: 15_000 }).toBeGreaterThan(0);
		await expect(mcpSwitch).toBeDisabled();

		holdCatalog = false;
		for (const request of [...socket.held]) await socket.release(request);
		await expect(mcpSwitch).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(engine.getByTestId("builtin-scope-mcp")).toBeVisible();
		await expect(mcpSwitch).toBeEnabled();
		expect(existsSync(userSettings) ? readFileSync(userSettings, "utf8") : null).toBe(
			userSettingsBefore,
		);
		await closeSettings(page);
	} finally {
		try {
			const project = (await wire.request("project.list", {}))[0];
			if (project) await wire.request("project.setTrust", { id: project.id, trusted: false });
		} finally {
			wire.close();
			rmSync(PROJECT_CONFIG_DIR, { recursive: true, force: true });
		}
	}
});

test("returning to an earlier trust value keeps the engine switches inert until the catalog for that transition arrives", async ({
	page,
}) => {
	let holdCatalog = false;
	const socket = await holdRequests(
		page,
		({ method }) => holdCatalog && method === "packages.list",
		({ channel }) => holdCatalog && channel === "packages.changed",
	);
	const userSettings = join(E2E_PI_AGENT_DIR, "settings.json");
	const userSettingsBefore = existsSync(userSettings) ? readFileSync(userSettings, "utf8") : null;
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const project = (await wire.request("project.list", {}))[0];
		if (!project) throw new Error("Missing fixture project");
		await wire.request("project.setTrust", { id: project.id, trusted: true, resources: true });
		await enterDefaultWorkspace(page);
		await openMcpSettings(page);
		const engine = page.getByTestId("settings-mcp").getByTestId("settings-builtins");
		const mcpSwitch = engine.getByTestId("builtin-toggle-mcp");
		await expect(mcpSwitch).toHaveAttribute("data-active", "true");
		await expect(mcpSwitch).toBeEnabled();

		holdCatalog = true;
		await wire.request("project.setTrust", { id: project.id, trusted: false });
		await expect.poll(() => socket.held.length, { timeout: 15_000 }).toBeGreaterThan(0);
		mkdirSync(PROJECT_CONFIG_DIR, { recursive: true });
		writeFileSync(
			join(PROJECT_CONFIG_DIR, "settings.json"),
			JSON.stringify({ extensions: ["-builtin:mcp"] }),
		);
		const heldBeforeGrant = socket.held.length;
		await wire.request("project.setTrust", { id: project.id, trusted: true, resources: true });
		await expect
			.poll(() => socket.held.length, { timeout: 15_000 })
			.toBeGreaterThan(heldBeforeGrant);
		await expect(mcpSwitch).toBeDisabled();

		holdCatalog = false;
		for (const request of [...socket.held]) await socket.release(request);
		await expect(mcpSwitch).toHaveAttribute("data-active", "false", { timeout: 15_000 });
		await expect(engine.getByTestId("builtin-scope-mcp")).toBeVisible();
		await expect(mcpSwitch).toBeEnabled();
		expect(existsSync(userSettings) ? readFileSync(userSettings, "utf8") : null).toBe(
			userSettingsBefore,
		);
		await closeSettings(page);
	} finally {
		try {
			const project = (await wire.request("project.list", {}))[0];
			if (project) await wire.request("project.setTrust", { id: project.id, trusted: false });
		} finally {
			wire.close();
			rmSync(PROJECT_CONFIG_DIR, { recursive: true, force: true });
		}
	}
});

test("a Sign out that finishes after the MCP client switch and its fresh list leaves that list shown, reading it once", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "remote-oauth": { url: "http://127.0.0.1:9/mcp" } } }),
	);
	let holdLogout = false;
	let holdReads = false;
	const socket = await holdRequests(
		page,
		({ method }) => (holdLogout && method === "mcp.logout") || (holdReads && method === "mcp.list"),
	);
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const row = groupRow(page, "mcp-user-servers", "remote-oauth");
		await expect(row).toBeVisible();

		holdLogout = true;
		await row.getByTestId("mcp-server-menu").click();
		await page.getByTestId("mcp-menu-sign-out").click();
		await expect.poll(() => socket.held.length).toBe(1);
		holdLogout = false;

		await setMcpClient(page, false);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible({ timeout: 15_000 });

		const [logout] = socket.held;
		if (!logout) throw new Error("the sign-out was not held");
		holdReads = true;
		await socket.answer(logout, { ok: true, result: { ok: true } });
		await expect.poll(() => socket.held.length).toBe(1);
		const [reread] = socket.held;
		if (!reread) throw new Error("the post-sign-out read was not held");
		await socket.release(reread);
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible({ timeout: 15_000 });
		await expect(row).toBeVisible();
		expect(socket.held).toHaveLength(0);
		holdReads = false;
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});

test("a Sign out whose follow-up read succeeds after the MCP client switch's fresh read failed shows the list, clearing the error", async ({
	page,
}) => {
	writeFileSync(
		USER_CONFIG,
		JSON.stringify({ mcpServers: { "remote-oauth": { url: "http://127.0.0.1:9/mcp" } } }),
	);
	let holdLogout = false;
	let holdReads = false;
	const socket = await holdRequests(
		page,
		({ method }) => (holdLogout && method === "mcp.logout") || (holdReads && method === "mcp.list"),
	);
	const heldLists = () => socket.held.filter((request) => request.text.includes('"mcp.list"'));
	try {
		await openAppFresh(page);
		await openMcpSettings(page);
		const settings = page.getByTestId("settings-mcp");
		const row = groupRow(page, "mcp-user-servers", "remote-oauth");
		await expect(row).toBeVisible();

		holdLogout = true;
		await row.getByTestId("mcp-server-menu").click();
		await page.getByTestId("mcp-menu-sign-out").click();
		await expect.poll(() => socket.held.length).toBe(1);
		holdLogout = false;
		const [logout] = socket.held;
		if (!logout) throw new Error("the sign-out was not held");

		holdReads = true;
		await setMcpClient(page, false);
		await expect.poll(() => heldLists().length).toBeGreaterThan(0);
		for (const read of heldLists()) {
			await socket.answer(read, { ok: false, error: "e2e: list dropped" });
		}
		await expect(settings.getByTestId("mcp-error")).toBeVisible();

		await socket.answer(logout, { ok: true, result: { ok: true } });
		await expect.poll(() => heldLists().length).toBe(1);
		const [reread] = heldLists();
		if (!reread) throw new Error("the post-sign-out read was not held");
		await socket.release(reread);
		await expect(settings.getByTestId("mcp-error")).toBeHidden();
		await expect(settings.getByTestId("mcp-handled-elsewhere")).toBeVisible();
		await expect(row).toBeVisible();
		expect(socket.held).toHaveLength(0);
		holdReads = false;
		await closeSettings(page);
	} finally {
		try {
			if (page.url().startsWith("http")) await setMcpClient(page, true);
		} finally {
			rmSync(USER_CONFIG, { force: true });
		}
	}
});
