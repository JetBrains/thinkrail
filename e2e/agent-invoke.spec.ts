import { realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type PiEvent,
	type SessionResources,
	SUBAGENT_USER_RUN_CUSTOM_TYPE,
	type SubagentResourceSummary,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
	type WsPush,
} from "@thinkrail/contracts";
import {
	closeSettings,
	enterDefaultWorkspace,
	keepComposerFull,
	openFixtureProject,
	openPersistedChat,
	revealWorkbenchTool,
	settingsDialog,
} from "./fixtures/app";
import { E2E_FIXTURE_REPO, E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

type StartReply =
	| { childSessionId: string }
	| { error: string; errorCode: "SUBAGENT_REFUSED" | "SUBAGENT_NOT_READY" };

interface AgentWire {
	starts: WsParams<"subagent.start">[];
	prompts: WsParams<"session.prompt">[];
	stops: WsParams<"subagent.stop">[];
	reply: { next: StartReply };
	push: (frame: WsPush) => void;
}

async function routeAgentWire(page: Page): Promise<AgentWire> {
	const wire: AgentWire = {
		starts: [],
		prompts: [],
		stops: [],
		reply: { next: { childSessionId: "user-run-1" } },
		push: () => {},
	};
	const running = new Map<string, SubagentResourceSummary>();
	await page.routeWebSocket(/\/ws(\?|$)/, (browser: WebSocketRoute) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		wire.push = send;
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame)) return server.send(message);
			if (frame.method === "subagent.start") {
				const params = frame.params as WsParams<"subagent.start">;
				wire.starts.push(params);
				const next = wire.reply.next;
				if ("error" in next) return send({ id: frame.id, ok: false, ...next });
				running.set(next.childSessionId, {
					childSessionId: next.childSessionId,
					parentSessionId: params.sessionId,
					roleName: params.agent,
					task: params.task,
					status: "running",
					createdAt: new Date(Date.now() - 90_000).toISOString(),
					detached: true,
					model: "anthropic/claude-sonnet-4-5",
					startedBy: "user",
				});
				send({ id: frame.id, ok: true, result: { childSessionId: next.childSessionId } });
				send({
					channel: WS_CHANNELS.sessionResourcesChanged,
					data: { workspaceId: params.workspaceId, sessionId: params.sessionId },
				});
				return;
			}
			if (frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const result: SessionResources = {
					...scope,
					commands: [],
					subagents: [...running.values()],
					history: {
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
					},
				};
				return send({ id: frame.id, ok: true, result });
			}
			if (frame.method === "subagent.stop") {
				wire.stops.push(frame.params as WsParams<"subagent.stop">);
				return send({ id: frame.id, ok: true, result: { ok: true } });
			}
			if (frame.method === "session.prompt") {
				wire.prompts.push(frame.params as WsParams<"session.prompt">);
				return send({ id: frame.id, ok: true, result: { ok: true } });
			}
			server.send(message);
		});
		server.onMessage((message) => browser.send(message));
	});
	return wire;
}

async function openAgentChat(page: Page): Promise<string> {
	await keepComposerFull(page);
	await openFixtureProject(page);
	const seeded = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Agent invocation",
		messages: [{ role: "user", text: "Get ready for some help.", timestamp: Date.now() }],
	});
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, "Agent invocation");
	await expect(page.getByTestId("chat-input")).toBeVisible();
	return seeded.id;
}

const input = (page: Page) => page.getByTestId("chat-input");
const send = (page: Page) => page.getByTestId("chat-send");

test("an @ that starts the draft lists agents above files; a pick inserts a tinted mention and arms Start", async ({
	page,
}) => {
	await routeAgentWire(page);
	await openAgentChat(page);
	await input(page).fill("@");
	const menu = page.getByTestId("mention-menu");
	await expect(menu.getByTestId("mention-agent").first()).toBeVisible();
	await expect(menu.getByTestId("mention-section").first()).toHaveAttribute(
		"data-section",
		"agents",
	);
	await expect(menu.locator('[data-testid="mention-agent"][data-agent="reviewer"]')).toBeVisible();
	await expect(menu.locator('[data-testid="mention-agent"][data-agent="scout"]')).toBeVisible();
	await expect(menu.getByTestId("mention-item").first()).toBeVisible();
	const order = await menu
		.locator("[data-mention-option]")
		.evaluateAll((options) => options.map((option) => option.getAttribute("data-testid")));
	expect(order.indexOf("mention-item")).toBeGreaterThan(order.lastIndexOf("mention-agent"));

	await input(page).pressSequentially("rev");
	await expect(menu.getByTestId("mention-agent")).toHaveCount(1);
	await expect(menu.getByTestId("mention-agent")).toHaveAttribute("data-agent", "reviewer");
	await input(page).fill("@");
	await expect(menu.getByTestId("mention-item").first()).toBeVisible();
	const menuBox = await menu.boundingBox();
	const composerBox = await page.getByTestId("chat-composer").boundingBox();
	if (menuBox && composerBox) {
		const top = Math.min(menuBox.y, composerBox.y) - 8;
		await page.screenshot({
			path: join(E2E_SCREENSHOT_DIR, "agent-invoke", "picker.png"),
			animations: "disabled",
			clip: {
				x: composerBox.x,
				y: top,
				width: composerBox.width,
				height: composerBox.y + composerBox.height - top,
			},
		});
	}
	await input(page).pressSequentially("rev");
	await input(page).press("Enter");
	await expect(input(page)).toHaveValue("@reviewer ");
	await expect(page.getByTestId("prompt-tint").locator('[data-tint="command"]')).toHaveText(
		"@reviewer",
	);
	await expect(send(page)).toHaveAttribute("aria-label", "Start reviewer");
	await expect(send(page)).toBeDisabled();
	await expect(page.getByTestId("send-menu")).toHaveCount(0);
	await input(page).pressSequentially("Review the session store diff");
	await expect(send(page)).toBeEnabled();

	await input(page).fill("Read @READ");
	await expect(menu.getByTestId("mention-item").first()).toBeVisible();
	await expect(menu.getByTestId("mention-agent")).toHaveCount(0);
	await expect(menu.getByTestId("mention-section")).toHaveCount(0);
	await input(page).fill("@./rev");
	await expect(menu.getByTestId("mention-agent")).toHaveCount(0);
	await input(page).fill("@reviewers please");
	await expect(send(page)).toHaveAttribute("aria-label", "Send");
});

test("Start runs the agent without a chat turn and shows an optimistic card with its live line and Stop, one card after the host echo and by you in Resources", async ({
	page,
}) => {
	const wire = await routeAgentWire(page);
	const sessionId = await openAgentChat(page);
	await input(page).fill("@reviewer Review the session store diff");
	await input(page).press("Enter");
	await expect.poll(() => wire.starts).toHaveLength(1);
	expect(wire.starts[0]).toMatchObject({
		sessionId,
		agent: "reviewer",
		task: "Review the session store diff",
	});
	expect(wire.prompts).toHaveLength(0);
	await expect(input(page)).toHaveValue("");
	const card = page.getByTestId("user-agent-run");
	await expect(card).toHaveCount(1);
	await expect(card).toHaveAttribute("data-child-session-id", "user-run-1");
	await expect(card.getByTestId("user-agent-run-header")).toContainText("@reviewer");
	await expect(card.getByTestId("user-agent-run-task")).toHaveText("Review the session store diff");
	await expect(card.getByTestId("subagent-run-line")).toHaveAttribute("data-state", "working");
	await expect(card.getByTestId("user-agent-run-open")).toBeVisible();
	await shot(card, "agent-invoke", "user-run-card");

	const echo = {
		type: "message_end",
		message: {
			role: "custom",
			customType: SUBAGENT_USER_RUN_CUSTOM_TYPE,
			content: "The user started the reviewer subagent.",
			display: true,
			details: {
				childSessionId: "user-run-1",
				roleName: "reviewer",
				task: "Review the session store diff",
			},
			timestamp: Date.now(),
		},
	} satisfies PiEvent;
	wire.push({ channel: WS_CHANNELS.piEvent, data: { sessionId, event: echo } });
	await page.waitForTimeout(200);
	await expect(card).toHaveCount(1);

	await card.getByTestId("user-agent-run-stop").click();
	await expect
		.poll(() => wire.stops)
		.toEqual([
			expect.objectContaining({ parentSessionId: sessionId, childSessionId: "user-run-1" }),
		]);

	await revealWorkbenchTool(page, "resources");
	const row = page.locator('[data-testid="resource-subagent"][data-resource-id="user-run-1"]');
	await expect(row.getByTestId("resource-by-you")).toHaveText("by you");

	wire.reply.next = { childSessionId: "user-run-2" };
	await input(page).fill("/agent scout Map the cookie jar");
	await input(page).press("Enter");
	await expect.poll(() => wire.starts.map((start) => start.agent)).toEqual(["reviewer", "scout"]);
	expect(wire.starts[1]?.task).toBe("Map the cookie jar");
	await expect(page.getByTestId("user-agent-run")).toHaveCount(2);
});

test("edge states: empty task, attachments, a refusal and an unknown @name", async ({ page }) => {
	const wire = await routeAgentWire(page);
	await openAgentChat(page);
	await input(page).fill("@reviewer ");
	await expect(send(page)).toBeDisabled();
	await input(page).press("Enter");
	expect(wire.starts).toHaveLength(0);

	await page
		.getByTestId("composer-attach-input")
		.setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: PNG }]);
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	await input(page).fill("@reviewer Look at this");
	await send(page).click();
	await expect(page.getByTestId("composer-command-error")).toContainText("Agents take text only");
	expect(wire.starts).toHaveLength(0);
	await page.getByTestId("composer-image").getByRole("button", { name: "Remove image" }).click();
	await expect(page.getByTestId("composer-image")).toHaveCount(0);

	wire.reply.next = {
		error:
			"Refused: subagent_type \"reviewer\" is outside this agent's spawn_agents (scout, set by the user's settings).",
		errorCode: "SUBAGENT_REFUSED",
	};
	await input(page).fill("@reviewer Look again");
	await input(page).press("Enter");
	await expect(page.getByTestId("composer-command-error")).toContainText(
		'Refused: subagent_type "reviewer"',
	);
	await expect(input(page)).toHaveValue("@reviewer Look again");
	await expect(page.getByTestId("user-agent-run")).toHaveCount(0);

	await input(page).fill("@nobody hello there");
	await expect(send(page)).toHaveAttribute("aria-label", "Send");
	await input(page).press("Enter");
	await expect
		.poll(() => wire.prompts.map((prompt) => prompt.text))
		.toEqual(["@nobody hello there"]);
	expect(wire.starts).toHaveLength(1);
});

test("with subagents off, a matching @ shows an inert row whose link opens Settings", async ({
	page,
}) => {
	await routeAgentWire(page);
	await openAgentChat(page);
	const hostWire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await hostWire.request("settings.update", { config: { subagentsEnabled: false } });
		await input(page).fill("@rev");
		const menu = page.getByTestId("mention-menu");
		await expect(menu.getByTestId("mention-agents-off")).toBeVisible();
		await expect(menu.getByTestId("mention-agent")).toHaveCount(0);
		await input(page).fill("@reviewer Review it");
		await expect(send(page)).toHaveAttribute("aria-label", "Send");
		await input(page).fill("@rev");
		await menu.getByTestId("mention-agents-settings").click();
		await expect(settingsDialog(page)).toBeVisible();
		await expect(page.getByTestId("settings-nav-subagents")).toHaveAttribute("data-active", "true");
		await closeSettings(page);
	} finally {
		await hostWire.request("settings.update", { config: { subagentsEnabled: true } });
		hostWire.close();
	}
});
