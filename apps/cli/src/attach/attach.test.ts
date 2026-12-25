import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptMessage, WireModel } from "@thinkrail/contracts";
import { createServer, type RunningServer } from "@thinkrail/server";
import { version } from "@thinkrail/shared/version";
import { removeServeRecord, runClaimLink, writeServeRecord } from "../claimLink";
import { localConnect } from "./connect";
import { createAttachController } from "./controller";
import { runAttach } from "./run";
import { CTRL_C, DOWN, ENTER, ESC, ScriptedTerminal, UP } from "./scriptedTerminal.fixture";
import { readHosts } from "./store";
import { createWireClient, type WireClient } from "./wire";

const QUESTION = {
	questions: [
		{
			question: "Which colour should the button be?",
			header: "Colour",
			options: [
				{ label: "Red", description: "Warm and loud" },
				{ label: "Blue", description: "Calm and familiar" },
			],
		},
	],
};

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "thinkrail-attach-")));
const repo = join(root, "fixture-repo");
const requests: { messages: { role: string; content?: unknown }[] }[] = [];
let server: RunningServer;
let origin: string;
let model: Bun.Server<undefined>;
let setup: WireClient;
let release = Promise.withResolvers<void>();
let workspaceId: string;
let sessionId: string;

function sse(chunks: unknown[]): string {
	return `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
}

const textOf = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content.map((part) => (part as { text?: string }).text ?? "").join("")
			: "";

/** An OpenAI-compatible model: asks a question when told to, else says what it was given. */
function fakeModel(): Bun.Server<undefined> {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		async fetch(req) {
			const body = (await req.json()) as (typeof requests)[number];
			requests.push(body);
			const last = body.messages.at(-1);
			const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: "fake-model" };
			const usage = {
				...base,
				choices: [],
				usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
			};
			const text = (content: string) =>
				sse([
					{ ...base, choices: [{ index: 0, delta: { role: "assistant", content } }] },
					{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
					usage,
				]);
			if (textOf(last?.content).includes("take your time")) {
				const encoder = new TextEncoder();
				const held = release.promise;
				const stream = new ReadableStream<Uint8Array>({
					async start(controller) {
						const first = sse([
							{
								...base,
								choices: [{ index: 0, delta: { role: "assistant", content: "Thinking…" } }],
							},
						]);
						controller.enqueue(encoder.encode(first.slice(0, first.lastIndexOf("data: [DONE]"))));
						await held;
						controller.enqueue(
							encoder.encode(
								sse([
									{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
									usage,
								]),
							),
						);
						controller.close();
					},
				});
				return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
			}
			const reply =
				last?.role === "tool"
					? text(`The answer reached the model: ${textOf(last.content)}`)
					: textOf(last?.content).includes("ask me")
						? sse([
								{
									...base,
									choices: [
										{
											index: 0,
											delta: {
												role: "assistant",
												tool_calls: [
													{
														index: 0,
														id: "call_1",
														type: "function",
														function: {
															name: "ask_user_question",
															arguments: JSON.stringify(QUESTION),
														},
													},
												],
											},
										},
									],
								},
								{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
								usage,
							])
						: text(`Fake model heard: ${textOf(last?.content)}`);
			return new Response(reply, { headers: { "Content-Type": "text/event-stream" } });
		},
	});
}

function git(...args: string[]): void {
	const result = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "ignore", stderr: "pipe" });
	if (!result.success) throw new Error(result.stderr.toString());
}

async function until(
	check: () => boolean,
	what: string,
	timeoutMs = 15_000,
	poll: () => Promise<void> = async () => {},
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (await poll(); !check(); await poll()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(20);
	}
}

async function transcript(): Promise<TranscriptMessage[]> {
	return (await setup.request("session.getMessages", { sessionId, workspaceId })).messages;
}

/** Waits until the chat's turn, and whatever it queued, is over. */
async function idle(): Promise<void> {
	let working = true;
	await until(
		() => !working,
		"the chat to settle",
		15_000,
		async () => {
			const records = await setup.request("session.stateList", {});
			const state = records.find((record) => record.sessionId === sessionId)?.state;
			working = state?.execution !== "idle" || state.queuedCount > 0;
		},
	);
}

const userTexts = (messages: TranscriptMessage[]): string[] =>
	messages.flatMap((message) =>
		message.role === "user"
			? [typeof message.content === "string" ? message.content : textOf(message.content)]
			: [],
	);

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	model = fakeModel();
	mkdirSync(join(root, "agent"), { recursive: true });
	writeFileSync(
		join(root, "agent", "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: `http://127.0.0.1:${model.port}/v1`,
					api: "openai-completions",
					apiKey: "sk-fake",
					models: [
						{
							id: "fake-model",
							name: "Fake model",
							reasoning: false,
							input: ["text"],
							contextWindow: 65_536,
							maxTokens: 4096,
						},
					],
				},
			},
		}),
	);
	mkdirSync(repo);
	git("init", "-b", "main");
	git("config", "user.email", "t@thinkrail.test");
	git("config", "user.name", "test");
	git("config", "commit.gpgsign", "false");
	writeFileSync(join(repo, "README.md"), "# fixture\n");
	git("add", "-A");
	git("commit", "-m", "init");

	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		appVersion: version,
		analytics: { mute: true },
	});
	origin = `http://127.0.0.1:${server.port}`;
	setup = createWireClient(localConnect(origin, server.ownerToken));
	const project = await setup.request("project.open", { path: repo });
	const [workspace] = await setup.request("workspace.list", { projectId: project.id });
	if (!workspace) throw new Error("the project has no workspace");
	workspaceId = workspace.id;
	const fake = (await setup.request("model.list", {})).find(
		(candidate: WireModel) => candidate.provider === "fake",
	);
	if (!fake) throw new Error("the fake model is not listed");
	({ sessionId } = await setup.request("session.create", { workspaceId, model: fake }));
	await setup.request("session.rename", { workspaceId, sessionId, title: "Fixture chat" });
}, 60_000);

afterAll(async () => {
	setup?.close();
	await server?.shutdown();
	model?.stop(true);
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

test("lists, attaches, prompts and answers a question on the local host as its owner", async () => {
	const terminal = new ScriptedTerminal();
	const exit = runAttach(["--url", origin], { terminal, interactive: true });

	await until(() => terminal.text().includes("fixture-repo"), "the project list");
	terminal.press(ENTER);
	await until(() => terminal.text().includes("main"), "the workspace list");
	let mark = terminal.written.length;
	terminal.press(ENTER);
	await until(() => terminal.text(mark).includes("Fixture chat"), "the chat list");
	expect(terminal.text(mark)).toContain("+ New chat");
	expect(terminal.text(mark)).toContain("● done");

	terminal.press(DOWN, ENTER);
	await until(() => terminal.text().includes("Enter: prompt"), "the attached chat");
	mark = terminal.written.length;
	terminal.type("hello from the terminal");
	await until(
		() => terminal.text(mark).includes("Fake model heard: hello from the terminal"),
		"the streamed reply",
	);
	expect(userTexts(await transcript())).toContain("hello from the terminal");

	mark = terminal.written.length;
	terminal.type("ask me something");
	await until(() => terminal.text(mark).includes("Which colour should the button be?"), "the card");
	expect(terminal.text(mark)).toContain("Calm and familiar");
	expect(terminal.text(mark)).toContain("Other…");
	terminal.press(DOWN, DOWN, ENTER, ..."abandoned", ESC, UP, ENTER);
	await until(
		() => terminal.text(mark).includes("The answer reached the model"),
		"the answered question's turn",
	);
	const toolMessage = requests.at(-1)?.messages.at(-1);
	expect(toolMessage?.role).toBe("tool");
	expect(textOf(toolMessage?.content)).toContain('"Which colour should the button be?"="Blue"');

	mark = terminal.written.length;
	terminal.type("ask me again");
	await until(() => terminal.text(mark).includes("Which colour should the button be?"), "a card");
	terminal.press(DOWN, DOWN, ENTER);
	await until(() => terminal.text(mark).includes("Type your answer below"), "the Other field");
	terminal.type("Teal, please");
	await until(() => textOf(requests.at(-1)?.messages.at(-1)?.content).includes("Teal"), "Other");
	expect(textOf(requests.at(-1)?.messages.at(-1)?.content)).toContain(
		'"Which colour should the button be?"="Teal, please"',
	);
	await idle();

	mark = terminal.written.length;
	release = Promise.withResolvers<void>();
	terminal.type("take your time");
	await until(() => terminal.text(mark).includes("Enter: steer"), "the working chat's composer");
	expect(terminal.text(mark)).toContain("● working");
	terminal.type("and mention the steer");
	let queued: readonly string[] = [];
	await until(
		() => queued.includes("and mention the steer"),
		"the queued steer",
		10_000,
		async () => {
			queued =
				(await setup.request("session.getMessages", { sessionId, workspaceId })).summary.queue
					?.steering ?? [];
		},
	);
	release.resolve();
	await until(
		() => terminal.text(mark).includes("Fake model heard: and mention the steer"),
		"the steered turn",
	);
	expect(terminal.text(mark)).toContain("› and mention the steer");

	terminal.press(CTRL_C);
	expect(await exit).toBe(0);
}, 60_000);

test("the owner secret stays on this computer: another address or a redirect never gets it", async () => {
	const seen: (string | null)[] = [];
	const elsewhere = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) => {
			seen.push(req.headers.get("authorization"));
			return new Response(null, { status: 401 });
		},
	});
	const moved = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => Response.redirect(`http://127.0.0.1:${elsewhere.port}/`),
	});
	const errors: string[] = [];
	const attach = (...argv: string[]) =>
		runAttach(argv, {
			terminal: new ScriptedTerminal(),
			interactive: true,
			error: (line) => errors.push(line),
		});
	try {
		expect(await attach("--url", "https://host.example.com")).toBe(1);
		expect(errors[0]).toContain("host.example.com is not this computer");
		expect(await attach("--url", `http://127.0.0.1:${moved.port}`)).toBe(1);
		writeServeRecord({
			pid: process.pid,
			url: `http://127.0.0.1:${moved.port}`,
			serverName: "host.example.com",
		});
		expect(await attach()).toBe(1);
		expect(errors.at(-1)).toContain(`No ThinkRail host answers at http://127.0.0.1:${moved.port}`);
		expect(seen).toEqual([]);
	} finally {
		removeServeRecord(process.pid);
		elsewhere.stop(true);
		moved.stop(true);
	}
});

test("the owner secret never goes through a proxy the shell names", async () => {
	const seen: string[] = [];
	const proxy = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) => {
			seen.push(`${req.method} ${req.url}`);
			return new Response(null, { status: 502 });
		},
	});
	const names = ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"] as const;
	const before = names.map((name) => [name, process.env[name]] as const);
	for (const name of names) delete process.env[name];
	process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`;
	const terminal = new ScriptedTerminal();
	try {
		expect(await runClaimLink(["--url", origin])).toBe(0);
		const exit = runAttach(["--url", origin], { terminal, interactive: true });
		await until(() => terminal.text().includes("fixture-repo"), "the project list");
		terminal.press(CTRL_C);
		expect(await exit).toBe(0);
		expect(seen).toEqual([]);
	} finally {
		for (const [name, value] of before) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		proxy.stop(true);
	}
});

test("a pairing link without the host's fingerprint, or with another's, is refused before anything is sent", async () => {
	const claim = server.claimToken;
	if (!claim) throw new Error("the fresh host has an owner");
	const errors: string[] = [];
	const code = await runAttach(
		["--pair", `${origin}/claim#k=${claim.token}&fp=${"A".repeat(43)}`, "--person", "Olya"],
		{ interactive: false, log: () => {}, error: (line) => errors.push(line) },
	);
	expect(code).toBe(1);
	expect(errors.join("\n")).toContain("not the one the link was made for; nothing was sent");
	const unpinned = await runAttach(["--pair", `${origin}/claim#k=${claim.token}`], {
		interactive: false,
		log: () => {},
		error: (line) => errors.push(line),
	});
	expect(unpinned).toBe(1);
	expect(errors.join("\n")).toContain("names its host's key");
	expect(server.claimToken?.token).toBe(claim.token);
});

test("pairs through a claim link and attaches to the host over the channel", async () => {
	const claim = server.claimToken;
	if (!claim) throw new Error("the fresh host has an owner");
	const fp = server.linkFingerprint;
	const logs: string[] = [];
	const terminal = new ScriptedTerminal();
	const exit = runAttach(
		[
			"--pair",
			`${origin}/claim#k=${claim.token}&fp=${fp}`,
			"--person",
			"Olya",
			"--name",
			"Olya's CLI",
		],
		{
			terminal,
			interactive: true,
			log: (line) => logs.push(line),
			error: (line) => logs.push(line),
		},
	);
	await until(() => terminal.text().includes("fixture-repo"), "the project list over the channel");
	expect(logs.join("\n")).toContain(`fingerprint ${server.fingerprint}`);
	expect(server.claimToken).toBeNull();
	const [record] = readHosts(join(root, "data", "attach"));
	expect(record?.pins.signingPublicKey).toBeString();

	terminal.press(ENTER);
	await until(() => terminal.text().includes("main"), "the workspaces over the channel");
	terminal.press(CTRL_C);
	expect(await exit).toBe(0);

	const again = new ScriptedTerminal();
	const reattach = runAttach([record?.name ?? ""], { terminal: again, interactive: true });
	await until(() => again.text().includes("fixture-repo"), "the paired host by name");

	const devices = (await setup.request("access.state", {})).people.flatMap(
		(person) => person.devices,
	);
	const device = devices.find((candidate) => candidate.name === "Olya's CLI");
	if (!device) throw new Error("the CLI's device is not listed");
	const errors: string[] = [];
	const refused = runAttach([record?.name ?? ""], {
		terminal: new ScriptedTerminal(),
		interactive: true,
		error: (line) => errors.push(line),
	});
	await setup.request("access.revokeDevice", { deviceId: device.id });
	expect(await reattach).toBe(1);
	expect(await refused).toBe(1);
	expect(errors.join("\n")).toContain("The host refused this device");
}, 60_000);

test("New chat in a chat without a project opens another chat beside it", async () => {
	const first = await setup.request("chat.create", {});
	const wire = createWireClient(localConnect(origin, server.ownerToken));
	const controller = createAttachController(wire, "box");
	try {
		await until(() => controller.state.projects.length > 1, "the Chats project");
		await controller.openProject(first.workspace.projectId);
		await controller.openWorkspace(first.workspace.id);
		await controller.newChat();
		const { screen, notice } = controller.state;
		expect(notice).toBeNull();
		if (screen.kind !== "chat") throw new Error(`still on ${screen.kind}`);
		expect(screen.workspace.id).not.toBe(first.workspace.id);
		expect(screen.sessionId).not.toBe(first.sessionId);
		expect(controller.state.hydrated).toBe(true);
		controller.back();
		await until(() => controller.state.chats.length > 0, "the new chat's list");
		expect(controller.state.chats.map((chat) => chat.sessionId)).toEqual([screen.sessionId]);
	} finally {
		controller.close();
	}
}, 60_000);
