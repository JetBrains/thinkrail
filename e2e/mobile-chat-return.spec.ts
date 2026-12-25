import { writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { defaultWorkspaceRow, openAppFresh } from "./fixtures/app";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { E2eWire } from "./fixtures/wire";

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

const modelsPath = join(E2E_PI_AGENT_DIR, "models.json");
const MODEL = "asker";
const ASK = {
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
};
let server: Server;
let origin: string;
const held: ServerResponse[] = [];
let calls = 0;

function write(response: ServerResponse, delta: object, finish: string | null = null): void {
	const chunk = {
		id: "c1",
		object: "chat.completion.chunk",
		created: 1,
		model: MODEL,
		choices: [{ index: 0, delta, finish_reason: finish }],
	};
	response.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

function finish(response: ServerResponse, reason: "tool_calls" | "stop"): void {
	write(response, {}, reason);
	response.end("data: [DONE]\n\n");
}

function callTool(response: ServerResponse, name: string, args: object): void {
	const call = {
		index: 0,
		id: `call_${++calls}`,
		type: "function" as const,
		function: { name, arguments: JSON.stringify(args) },
	};
	write(response, { tool_calls: [call] });
	finish(response, "tool_calls");
}

test.beforeAll(async () => {
	server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => {
			const { tools = [] } = JSON.parse(body || "{}");
			response.setHeader("content-type", "text/event-stream");
			if (JSON.stringify(tools).includes("ask_user_question")) {
				held.push(response);
				return;
			}
			write(response, { content: "Side task." });
			finish(response, "stop");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("no port");
	origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
	writeFileSync(modelsPath, JSON.stringify({ providers: {} }));
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function heldReply(count: number): Promise<ServerResponse> {
	await expect.poll(() => held.length).toBe(count);
	const response = held.at(-1);
	if (!response) throw new Error("no held model request");
	return response;
}

async function send(page: Page, text: string): Promise<ServerResponse> {
	const before = held.length;
	await page.getByTestId("chat-input").fill(text);
	await page.getByTestId("chat-send").tap();
	return heldReply(before + 1);
}

async function openFiles(page: Page): Promise<void> {
	await page.getByTestId("mobile-chip-files").tap();
	await expect(page.getByTestId("mobile-screen")).toHaveAttribute("data-screen", "tool");
}

async function back(page: Page): Promise<void> {
	await page.getByTestId("mobile-back").tap();
	await expect(page.getByTestId("mobile-screen")).toHaveAttribute("data-screen", "chat");
}

test.beforeEach(async ({ page }) => {
	await openAppFresh(page);
	writeFileSync(modelsPath, JSON.stringify({ providers: {} }));
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await wire.request("customEndpoints.save", {
			name: "Fake",
			baseUrl: `${origin}/v1`,
			apiKey: "sk-fake",
			models: [
				{
					id: MODEL,
					contextWindow: 65_536,
					maxTokens: 16_384,
					reasoning: null,
					vision: null,
					tools: null,
					chatTemplateThinking: null,
				},
			],
		});
		const listed = async () => (await wire.request("model.list", {})).find((m) => m.id === MODEL);
		await expect.poll(listed).toBeTruthy();
		const model = await listed();
		if (!model) throw new Error("fake model missing");
		await wire.request("settings.update", { config: { defaultModel: model } });
	} finally {
		wire.close();
	}
	await page.reload();
	await page.getByTestId("add-project-menu").tap();
	await page.getByTestId("menu-open-project").tap();
	await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
	await page.getByTestId("mobile-start-chat").tap();
});

test.afterEach(async ({ page }) => {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		for (const { workspaceId, sessionId } of await wire.request("session.stateList", {})) {
			await wire.request("session.delete", { workspaceId, sessionId });
		}
	} finally {
		wire.close();
	}
});

test("a question asked while the phone shows Files is on screen after Back", async ({ page }) => {
	const question = page.getByTestId("ask-question-text").first();
	callTool(await send(page, "Ask me while I watch."), "ask_user_question", ASK);
	await expect(question, "control: asked while watching").toHaveText("Which rollout?");
	const answered = held.length + 1;
	await page.getByTestId("ask-option").first().tap();
	await page.getByTestId("ask-submit").tap();
	const noted = await heldReply(answered);
	write(noted, { content: "Noted." });
	finish(noted, "stop");
	await expect(page.getByTestId("chat-scroll")).toHaveAttribute("data-streaming", "false");
	await expect(question).toHaveCount(0);

	const away = await send(page, "Ask me while I am away.");
	await openFiles(page);
	callTool(away, "ask_user_question", ASK);
	await back(page);
	await expect(
		page.getByTestId("mobile-inbox-count"),
		"control: the host has the chat waiting for an answer",
	).toHaveText("1");
	await expect(question).toHaveText("Which rollout?");
});

test("a question asked while the phone shows Plan is there to answer without going back", async ({
	page,
}) => {
	const away = await send(page, "Ask me while I read the plan.");
	await page.getByTestId("mobile-chip-plan").tap();
	await expect(page.getByTestId("plan-now-status")).toHaveAttribute("data-glance", "working");
	callTool(away, "ask_user_question", ASK);
	await expect(page.getByTestId("plan-now-status")).toHaveAttribute(
		"data-glance",
		"waiting_question",
	);
	const ask = page.getByTestId("plan-ask");
	await expect(ask.getByTestId("ask-question-text").first()).toHaveText("Which rollout?");
	const answered = held.length + 1;
	await ask.getByTestId("ask-option").first().tap();
	await ask.getByTestId("ask-submit").tap();
	const noted = await heldReply(answered);
	write(noted, { content: "Noted." });
	finish(noted, "stop");
	await expect(page.getByTestId("plan-agent-message")).toContainText("Noted.");
});

test("work finished while the phone shows Files is on screen after Back, and the live reply streams on once", async ({
	page,
}) => {
	const scroll = page.getByTestId("chat-scroll");
	const first = await send(page, "Read the readme and tell me about it.");
	write(first, { content: "Opening" });
	await expect(scroll.getByText("Opening")).toBeVisible();

	await openFiles(page);
	const second = held.length + 1;
	write(first, { content: " the readme now." });
	callTool(first, "read", { path: "README.md" });
	const live = await heldReply(second);
	write(live, { content: "It says" });

	await back(page);
	await expect(scroll.getByText("Opening the readme now.")).toHaveCount(1);
	await expect(scroll).toHaveAttribute("data-streaming", "true");

	write(live, { content: " hello" });
	await expect(scroll.getByText("It says hello", { exact: true })).toHaveCount(1);
	write(live, { content: " to you." });
	finish(live, "stop");
	await expect(scroll).toHaveAttribute("data-streaming", "false");
	await expect(scroll.getByText("It says hello to you.", { exact: true })).toHaveCount(1);
	await expect(scroll.getByText("Opening the readme now.")).toHaveCount(1);
});

test("a question asked in a chat the phone loaded but never showed is on screen when it opens", async ({
	page,
}) => {
	const away = await send(page, "Ask me while another chat is open.");
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const loaded = new Set<string>();
	page.on("websocket", (socket) => {
		const reads = new Map<string, string>();
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(payload.toString());
			if (frame.method === "session.getMessages") reads.set(frame.id, frame.params.sessionId);
		});
		socket.on("framereceived", ({ payload }) => {
			const sessionId = reads.get(JSON.parse(payload.toString()).id);
			if (sessionId) loaded.add(sessionId);
		});
	});
	try {
		const running = (await wire.request("session.stateList", {})).find(
			({ state }) => state.execution === "running",
		);
		if (!running) throw new Error("no running chat");
		const { workspaceId } = running;
		const other = await wire.request("session.create", { workspaceId });
		const asked = held.length + 1;
		const prompted = wire.request("session.prompt", {
			sessionId: other.sessionId,
			text: "Say hello.",
		});
		const hello = await heldReply(asked);
		write(hello, { content: "Hello from the other chat." });
		finish(hello, "stop");
		await prompted;

		const inbox = page.getByTestId("mobile-inbox-item");
		await page.getByTestId("mobile-tab-inbox").tap();
		await inbox.first().tap();
		const scroll = page.getByTestId("chat-scroll");
		await expect(scroll.getByText("Hello from the other chat.")).toBeVisible();
		await page.reload();
		await expect(scroll.getByText("Hello from the other chat.")).toBeVisible();
		await expect.poll(() => loaded.has(running.sessionId)).toBe(true);

		callTool(away, "ask_user_question", ASK);
		await expect(page.getByTestId("mobile-inbox-count")).toHaveText("1");
		await page.getByTestId("mobile-tab-inbox").tap();
		await inbox.first().tap();
		await expect(page.getByTestId("ask-question-text").first()).toHaveText("Which rollout?");
	} finally {
		wire.close();
	}
});
