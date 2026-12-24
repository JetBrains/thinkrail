import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { AgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { setTrashImplementationForTests } from "../trash";
import {
	abortSession,
	createSession,
	deleteSession,
	disposeAllSessions,
	followUpSession,
	getSessionMessages,
	getSessionState,
	hasActivelyWorkingSession,
	hasSession,
	promptSession,
	reloadSessionResources,
	removeQueuedSession,
	requestSessionReload,
	setSessionManagerFactory,
	setSessionProjectResolver,
	setSessionStatePublisher,
	settleSessionsForShutdown,
	steerSession,
} from "./agentSessionManager";
import { configurePiRuntime } from "./piRuntime";

const model = {
	id: "gate",
	name: "gate",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
// Slow enough that a turn stays observably streaming for a while.
const faux = createFauxCore({
	provider: "gate",
	api: "gate",
	models: [model],
	tokensPerSecond: 40,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "reload-gate-"));
const agentDir = join(root, "agent");
const marker = join(root, "lifecycle.jsonl");
const latch = join(root, "COMMAND_MAY_FINISH");
const inputHold = join(root, "HOLD_SLOW_INPUT");
const reloadHold = join(root, "HOLD_RELOAD");
const settlementHold = join(root, "HOLD_SETTLEMENT");
const startHold = join(root, "HOLD_START");
let sequence = 0;

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_OFFLINE = "1";
	mkdirSync(join(agentDir, "extensions"), { recursive: true });
	writeFileSync(
		join(agentDir, "extensions", "gate-probe.ts"),
		[
			'import { appendFileSync, existsSync } from "node:fs";',
			`const marker = ${JSON.stringify(marker)};`,
			`const latch = ${JSON.stringify(latch)};`,
			`const inputHold = ${JSON.stringify(inputHold)};`,
			`const reloadHold = ${JSON.stringify(reloadHold)};`,
			"const held = async (file) => {",
			"  while (existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 10));",
			"};",
			"export default function probe(pi) {",
			'  pi.on("session_shutdown", async (event) => {',
			'    if (event.reason === "reload") await held(reloadHold);',
			"    await new Promise((resolve) => setTimeout(resolve, 40));",
			'    appendFileSync(marker, JSON.stringify({ kind: "shutdown", reason: event.reason }) + "\\n");',
			"  });",
			'  pi.on("agent_settled", async () => {',
			`    if (!existsSync(${JSON.stringify(settlementHold)})) return;`,
			'    appendFileSync(marker, JSON.stringify({ kind: "settling" }) + "\\n");',
			`    await held(${JSON.stringify(settlementHold)});`,
			"  });",
			'  pi.on("before_agent_start", async (event) => {',
			'    if (event.prompt !== "held start") return;',
			'    appendFileSync(marker, JSON.stringify({ kind: "starting" }) + "\\n");',
			`    await held(${JSON.stringify(startHold)});`,
			"  });",
			'  pi.on("input", async (event) => {',
			'    if (event.text === "ignore") return { action: "handled" };',
			'    if (event.text.startsWith("forward:")) {',
			'      appendFileSync(marker, JSON.stringify({ kind: "parent" }) + "\\n");',
			'      if (event.text !== "forward:admission") await held(inputHold);',
			'      if (event.text === "forward:custom") pi.sendMessage({customType:"note",content:"FORWARDED",display:true},{triggerTurn:true,deliverAs:"steer"});',
			'      else if (event.text === "forward:implicit") pi.sendUserMessage("FORWARDED");',
			'      else pi.sendUserMessage("FORWARDED", {deliverAs:"steer"});',
			'      appendFileSync(marker, JSON.stringify({ kind: "dispatched" }) + "\\n");',
			`      if (event.text === "forward:transform") { await held(${JSON.stringify(startHold)}); return { action: "transform", text: "TRANSFORMED" }; }`,
			'      return { action: "handled" };',
			"    }",
			'    if (event.text === "FORWARDED") {',
			'      appendFileSync(marker, JSON.stringify({ kind: "child" }) + "\\n");',
			"      await held(inputHold);",
			'      appendFileSync(marker, JSON.stringify({ kind: "ready" }) + "\\n");',
			"    }",
			'    if (event.text === "slow:next") appendFileSync(marker, JSON.stringify({ kind: "next" }) + "\\n");',
			'    if (event.text.startsWith("slow:")) await held(inputHold);',
			'    if (event.text === "slow:next") appendFileSync(marker, JSON.stringify({ kind: "prepared" }) + "\\n");',
			"  });",
			'  pi.registerCommand("gate-wait", {',
			'    description: "wait for the test latch",',
			"    handler: async () => {",
			'      appendFileSync(marker, JSON.stringify({ kind: "next" }) + "\\n");',
			"      while (!existsSync(latch)) await new Promise((resolve) => setTimeout(resolve, 10));",
			'      appendFileSync(marker, JSON.stringify({ kind: "command" }) + "\\n");',
			"    },",
			"  });",
			"}",
			"",
		].join("\n"),
	);
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("gate", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd));
});

afterAll(async () => {
	await settleSessionsForShutdown();
	disposeAllSessions();
	configurePiRuntime(null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = saved.agent;
	if (saved.data === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = saved.data;
	if (saved.offline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = saved.offline;
	rmSync(root, { recursive: true, force: true });
});

function events(): { kind: string; reason?: string }[] {
	try {
		return readFileSync(marker, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as { kind: string; reason?: string });
	} catch {
		return [];
	}
}
const reloads = () => events().filter((e) => e.kind === "shutdown" && e.reason === "reload").length;

async function waitFor(read: () => boolean, ms = 8000): Promise<void> {
	const until = Date.now() + ms;
	while (!read()) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

async function parent() {
	const workspaceId = `gate-${++sequence}`;
	const cwd = mkdtempSync(join(root, "cwd-"));
	const { sessionId } = await createSession({
		workspaceId,
		cwd,
		model: { ...model, provider: "gate", thinkingLevels: ["off"] },
	});
	return { workspaceId, cwd, sessionId };
}

test("an idle session reloads immediately and extensions see the reload lifecycle", async () => {
	const p = await parent();
	const before = reloads();
	expect(await requestSessionReload(p.sessionId)).toBe("reloaded");
	expect(reloads()).toBe(before + 1);
	await reloadSessionResources(p.sessionId);
	expect(reloads()).toBe(before + 2);
});

test("a reload requested while the turn streams is deferred and runs at settlement", async () => {
	const p = await parent();
	const before = reloads();
	faux.setResponses([fauxAssistantMessage("word ".repeat(60))]);
	const turn = promptSession(p.sessionId, "host", "Say many words.");
	await waitFor(() => getSessionState(p.sessionId).execution === "running");
	expect(await requestSessionReload(p.sessionId)).toBe("deferred");
	await expect(reloadSessionResources(p.sessionId)).rejects.toThrow(/busy/);
	expect(reloads()).toBe(before);
	await turn;
	await waitFor(() => reloads() === before + 1);
});

test.each(["steering", "followUp", "staged steer", "withdrawn steer", "compacting steer"])(
	"a %s image enters its native lane during the first post-settlement turn",
	async (lane) => {
		const p = await parent();
		const start = events().length;
		const observed = (kind: string) =>
			events()
				.slice(start)
				.some((e) => e.kind === kind);
		const images = [{ type: "image" as const, data: "AA==", mimeType: "image/png" }];
		const running = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		faux.setResponses([
			fauxAssistantMessage("First"),
			async () => {
				running.resolve();
				await finish.promise;
				return fauxAssistantMessage("Second");
			},
		]);
		for (const file of [settlementHold, startHold, inputHold]) writeFileSync(file, "");
		const turn = promptSession(p.sessionId, "host", "Start");
		try {
			await waitFor(() => observed("settling"));
			await followUpSession(p.sessionId, "host", "held start");
			const staged = lane.endsWith("steer");
			if (staged) await steerSession(p.sessionId, "host", "slow:next", images);
			rmSync(settlementHold);
			await waitFor(() => observed("starting"));
			const send = lane === "followUp" ? followUpSession : steerSession;
			const sending = staged ? undefined : send(p.sessionId, "host", "slow:next", images);
			if (sending) await waitFor(() => observed("next"));
			rmSync(startHold);
			await running.promise;
			await waitFor(() => observed("next"), 1500);
			if (lane === "withdrawn steer") {
				const stopping = abortSession(p.sessionId, true);
				rmSync(inputHold);
				finish.resolve();
				expect((await stopping)?.steering).toEqual([{ text: "slow:next", images }]);
				await waitFor(() => observed("prepared") && !hasActivelyWorkingSession(p.workspaceId));
				expect(getSessionState(p.sessionId).queuedCount).toBe(0);
				return;
			}
			const compacting =
				lane === "compacting steer"
					? Object.getOwnPropertyDescriptor(AgentSession.prototype, "isCompacting")
					: undefined;
			if (compacting)
				Object.defineProperty(AgentSession.prototype, "isCompacting", {
					get: () => true,
					configurable: true,
				});
			try {
				rmSync(inputHold);
				await sending;
				if (compacting) await waitFor(() => observed("prepared"));
				await waitFor(() => getSessionState(p.sessionId).queuedCount === 1);
				if (compacting) {
					const admitted = spyOn(AgentSession.prototype, "getSteeringMessages");
					try {
						await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
						expect(admitted.mock.results.at(-1)?.value).toEqual(["slow:next"]);
					} finally {
						admitted.mockRestore();
					}
				}
			} finally {
				if (compacting) Object.defineProperty(AgentSession.prototype, "isCompacting", compacting);
			}
			const { summary } = await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
			expect(summary.queue?.hasImages).toBe(true);
			const stopping = abortSession(p.sessionId, true);
			finish.resolve();
			const restored = await stopping;
			expect(restored?.[lane === "followUp" ? "followUp" : "steering"]).toEqual([
				{ text: "slow:next", images },
			]);
		} finally {
			for (const file of [settlementHold, startHold, inputHold]) rmSync(file, { force: true });
			finish.resolve();
			await turn;
			await abortSession(p.sessionId, true);
		}
	},
);

test("a slow staged steer that outlives its run waits through the next settlement hook exactly once", async () => {
	const p = await parent();
	const start = events().length;
	const count = (kind: string) =>
		events()
			.slice(start)
			.filter((e) => e.kind === kind).length;
	const finish = Promise.withResolvers<void>();
	const delivered = Promise.withResolvers<void>();
	faux.setResponses([
		fauxAssistantMessage("First"),
		async () => {
			await finish.promise;
			return fauxAssistantMessage("Second");
		},
		() => {
			delivered.resolve();
			return fauxAssistantMessage("Third");
		},
	]);
	writeFileSync(inputHold, "");
	writeFileSync(settlementHold, "");
	const first = promptSession(p.sessionId, "host", "Start");
	try {
		await waitFor(() => count("settling") === 1);
		await followUpSession(p.sessionId, "host", "second turn");
		await steerSession(p.sessionId, "host", "slow:next");
		rmSync(settlementHold);
		await waitFor(() => count("next") === 1);
		writeFileSync(settlementHold, "");
		finish.resolve();
		await waitFor(() => count("settling") === 2);
		rmSync(inputHold);
		await waitFor(() => count("prepared") === 1);
		expect(getSessionState(p.sessionId).queuedCount).toBe(1);
		expect(hasActivelyWorkingSession(p.workspaceId)).toBe(true);
		rmSync(settlementHold);
		await delivered.promise;
		expect(count("next")).toBe(1);
		expect(getSessionState(p.sessionId).queuedCount).toBe(0);
	} finally {
		finish.resolve();
		for (const file of [settlementHold, inputHold]) rmSync(file, { force: true });
		await first;
		await abortSession(p.sessionId, true);
	}
});

test.each(["delete", "rollback", "rollback in preflight"])(
	"staged input respects the chat tombstone: %s",
	async (scenario) => {
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		setTrashImplementationForTests(async () => {
			started.resolve();
			await finish.promise;
			if (scenario !== "delete") throw new Error("trash failed");
		});
		const start = events().length;
		const count = (kind: string) =>
			events()
				.slice(start)
				.filter((e) => e.kind === kind).length;
		let deletion: Promise<void> | undefined;
		try {
			const p = await parent();
			const calls = faux.state.callCount;
			faux.setResponses([fauxAssistantMessage("First"), fauxAssistantMessage("After rollback")]);
			writeFileSync(settlementHold, "");
			writeFileSync(inputHold, "");
			const first = promptSession(p.sessionId, "host", "Start");
			await waitFor(() => count("settling") === 1);
			await steerSession(p.sessionId, "host", "slow:next");
			const preflight = scenario === "rollback in preflight";
			if (preflight) {
				rmSync(settlementHold);
				await waitFor(() => count("next") === 1);
			}
			deletion = deleteSession(p.sessionId, p.workspaceId, p.cwd);
			await started.promise;
			expect(hasSession(p.sessionId)).toBe(false);
			rmSync(settlementHold, { force: true });
			await first;
			rmSync(inputHold);
			if (preflight) await waitFor(() => count("prepared") === 1);
			await Bun.sleep(30);
			expect(count("next")).toBe(preflight ? 1 : 0);
			expect(faux.state.callCount).toBe(calls + 1);
			finish.resolve();
			if (scenario === "delete") {
				await deletion;
				expect(hasSession(p.sessionId)).toBe(false);
				expect(count("next")).toBe(0);
			} else {
				await expect(deletion).rejects.toThrow("trash failed");
				await waitFor(
					() => faux.state.callCount === calls + 2 && !hasActivelyWorkingSession(p.workspaceId),
				);
				expect(count("next")).toBe(1);
				expect(
					userTexts((await getSessionMessages(p.sessionId, p.workspaceId, p.cwd)).messages),
				).toEqual(["Start", "slow:next"]);
			}
		} finally {
			finish.resolve();
			for (const file of [inputHold, settlementHold]) rmSync(file, { force: true });
			await deletion?.catch(() => {});
			setTrashImplementationForTests(undefined);
			setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd));
		}
	},
);

test.each([
	["user", "rollback"],
	["custom", "rollback"],
	["admission", "rollback"],
	["admission", "remove"],
	["admission", "delete"],
	["user", "delete"],
	["custom", "delete"],
	["user", "Interrupt"],
	["custom", "Interrupt"],
	["admission", "Interrupt"],
	["implicit", "Interrupt"],
	["transform", "Interrupt"],
	["transform", "rollback"],
	["user", "Stop"],
	["custom", "Stop"],
] as const)(
	"staged %s forwarding respects %s before admission",
	async (kind, action) => {
		setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		const trash = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		setTrashImplementationForTests(async () => {
			trash.resolve();
			await finish.promise;
			if (action === "rollback") throw new Error("trash failed");
		});
		const start = events().length;
		const count = (kind: string) =>
			events()
				.slice(start)
				.filter((event) => event.kind === kind).length;
		let deletion: Promise<void> | undefined;
		try {
			const p = await parent();
			const calls = faux.state.callCount;
			faux.setResponses([
				fauxAssistantMessage("first"),
				fauxAssistantMessage("second"),
				fauxAssistantMessage("third"),
			]);
			await promptSession(p.sessionId, "host", "Start");
			writeFileSync(inputHold, "");
			if (kind === "transform" && action === "rollback") writeFileSync(startHold, "");
			await abortSession(p.sessionId);
			await steerSession(p.sessionId, "host", `forward:${kind}`);
			await promptSession(p.sessionId, "host", "ignore");
			await waitFor(() => count(kind === "admission" ? "child" : "parent") === 1);
			if (action === "remove") {
				expect((await removeQueuedSession(p.sessionId, "steering", 0)).removed?.text).toBe(
					"forward:admission",
				);
				expect(getSessionState(p.sessionId).settleBusy).toBe(true);
				rmSync(inputHold);
				await waitFor(() => count("ready") === 1 && !getSessionState(p.sessionId).settleBusy);
				expect(faux.state.callCount).toBe(calls + 1);
				return;
			}
			if (action === "Interrupt" || action === "Stop") {
				await abortSession(p.sessionId);
				if (action === "Interrupt") await promptSession(p.sessionId, "host", "REPLACEMENT");
			} else {
				deletion = deleteSession(p.sessionId, p.workspaceId, p.cwd);
				await trash.promise;
			}
			rmSync(inputHold);
			await waitFor(() => count(kind === "admission" ? "ready" : "dispatched") === 1);
			if (action === "Stop") {
				expect((await abortSession(p.sessionId, true))?.steering).toEqual([
					{ text: `forward:${kind}` },
				]);
				expect(faux.state.callCount).toBe(calls + 1);
				return;
			}
			if (deletion) {
				await Bun.sleep(40);
				expect(faux.state.callCount).toBe(calls + 1);
				finish.resolve();
				if (action === "delete") {
					await deletion;
					expect(hasSession(p.sessionId)).toBe(false);
					expect(faux.state.callCount).toBe(calls + 1);
					return;
				}
				await expect(deletion).rejects.toThrow("trash failed");
				if (kind === "transform") rmSync(startHold);
			}
			await waitFor(
				() => faux.state.callCount >= calls + 2 && !hasActivelyWorkingSession(p.workspaceId),
			);
			const { messages } = await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
			if (kind === "transform") expect(userTexts(messages)).toContain("TRANSFORMED");
			const order = JSON.stringify(messages).match(/FORWARDED|REPLACEMENT/g);
			expect(order).toEqual(action === "Interrupt" ? ["REPLACEMENT", "FORWARDED"] : ["FORWARDED"]);
			expect(count("parent")).toBe(1);
			expect(count("child")).toBe(kind === "custom" ? 0 : 1);
		} finally {
			finish.resolve();
			rmSync(startHold, { force: true });
			rmSync(inputHold, { force: true });
			await deletion?.catch(() => {});
			setTrashImplementationForTests(undefined);
			setSessionManagerFactory((cwd) => SessionManager.inMemory(cwd));
		}
	},
	12000,
);

test.each(["remove", "Stop", "command", "Interrupt"])(
	"%s during staged preflight respects admission order and the reload reservation",
	async (action) => {
		const p = await parent();
		const start = events().length;
		const count = (kind: string) =>
			events()
				.slice(start)
				.filter((e) => e.kind === kind).length;
		const before = reloads();
		const finish = Promise.withResolvers<void>();
		const streaming = action === "Interrupt" || action === "command";
		const published: ReturnType<typeof getSessionState>[] = [];
		setSessionProjectResolver(() => "p1");
		setSessionStatePublisher(({ sessionId, state }) => {
			if (sessionId === p.sessionId) published.push(state);
		});
		faux.setResponses([
			fauxAssistantMessage("First"),
			async () => {
				await finish.promise;
				return fauxAssistantMessage("Second");
			},
			fauxAssistantMessage("Third"),
			fauxAssistantMessage("Fourth"),
		]);
		writeFileSync(settlementHold, "");
		writeFileSync(inputHold, "");
		rmSync(latch, { force: true });
		const turn = promptSession(p.sessionId, "host", "Start");
		try {
			await waitFor(() => count("settling") === 1);
			if (streaming) await followUpSession(p.sessionId, "host", "next turn");
			await steerSession(p.sessionId, "host", action === "command" ? "/gate-wait" : "slow:next");
			rmSync(settlementHold);
			await waitFor(() => count("next") === 1);
			if (action === "Interrupt") {
				const aborting = abortSession(p.sessionId);
				finish.resolve();
				await aborting;
				await promptSession(p.sessionId, "host", "replacement");
				rmSync(inputHold);
				await waitFor(() => !hasActivelyWorkingSession(p.workspaceId));
				const { messages } = await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
				expect(userTexts(messages).slice(-2)).toEqual(["replacement", "slow:next"]);
				expect(count("next")).toBe(1);
				return;
			}
			expect(await requestSessionReload(p.sessionId)).toBe("deferred");
			if (action === "remove") {
				expect((await removeQueuedSession(p.sessionId, "steering", 0)).removed).toEqual({
					text: "slow:next",
				});
			} else {
				const stopping = abortSession(p.sessionId, true);
				finish.resolve();
				expect((await stopping)?.steering).toEqual(
					action === "command" ? [] : [{ text: "slow:next" }],
				);
			}
			expect(getSessionState(p.sessionId).queuedCount).toBe(0);
			expect(hasActivelyWorkingSession(p.workspaceId)).toBe(true);
			if (!streaming)
				expect(published.at(-1)).toMatchObject({ execution: "idle", settleBusy: true });
			expect(reloads()).toBe(before);
		} finally {
			finish.resolve();
			rmSync(inputHold, { force: true });
			rmSync(settlementHold, { force: true });
			writeFileSync(latch, "");
			try {
				await turn;
				await waitFor(() => !hasActivelyWorkingSession(p.workspaceId));
				await waitFor(() => published.at(-1)?.settleBusy === undefined);
				if (action !== "Interrupt") await waitFor(() => reloads() > before);
			} finally {
				setSessionStatePublisher(() => {});
				setSessionProjectResolver(() => null);
			}
		}
		const sequence = events()
			.slice(start)
			.map((e) => e.kind);
		expect(sequence).toContain(action === "command" ? "command" : "prepared");
		expect(sequence.at(-1)).toBe("shutdown");
	},
);

test.each(["slow:next", "/gate-wait"])(
	"a reload cannot overtake deferred %s during settlement",
	async (text) => {
		const p = await parent();
		const before = reloads();
		faux.setResponses([
			fauxAssistantMessage("First"),
			fauxAssistantMessage("Second"),
			fauxAssistantMessage("Third"),
		]);
		const start = events().length;
		writeFileSync(settlementHold, "");
		writeFileSync(inputHold, "");
		rmSync(latch, { force: true });
		const turn = promptSession(p.sessionId, "host", "Work");
		try {
			await waitFor(() =>
				events()
					.slice(start)
					.some((e) => e.kind === "settling"),
			);
			await steerSession(p.sessionId, "host", "before the held preflight");
			await steerSession(p.sessionId, "host", text);
			rmSync(settlementHold);
			await waitFor(() =>
				events()
					.slice(start)
					.some((e) => e.kind === "next"),
			);
			expect(hasActivelyWorkingSession(p.workspaceId)).toBe(true);
			expect(await requestSessionReload(p.sessionId)).toBe("deferred");
			expect(reloads()).toBe(before);
		} finally {
			rmSync(settlementHold, { force: true });
			rmSync(inputHold, { force: true });
			writeFileSync(latch, "");
			await turn;
		}
		await waitFor(() => reloads() === before + 1);
	},
);

test("a prompt held in preflight (a slash command) defers the reload until it is released", async () => {
	const p = await parent();
	const before = reloads();
	rmSync(latch, { force: true });
	const command = promptSession(p.sessionId, "host", "/gate-wait");
	await Bun.sleep(50);
	expect(getSessionState(p.sessionId).execution).not.toBe("running");
	expect(await requestSessionReload(p.sessionId)).toBe("deferred");
	expect(reloads()).toBe(before);
	writeFileSync(latch, "");
	await command;
	await waitFor(() => reloads() === before + 1);
	expect(events().some((e) => e.kind === "command")).toBe(true);
});

function userTexts(messages: Awaited<ReturnType<typeof getSessionMessages>>["messages"]): string[] {
	return messages.flatMap((message) =>
		message.role === "user"
			? [
					typeof message.content === "string"
						? message.content
						: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
				]
			: [],
	);
}

test("removing a queued message keeps the others when the run settles with a reload pending meanwhile", async () => {
	const p = await parent();
	const before = reloads();
	faux.setResponses([
		fauxAssistantMessage("word ".repeat(60)),
		fauxAssistantMessage("kept two"),
		fauxAssistantMessage("kept one"),
	]);
	const turn = promptSession(p.sessionId, "host", "Say many words.");
	await waitFor(() => getSessionState(p.sessionId).execution === "running");
	await followUpSession(p.sessionId, "host", "keep one");
	await followUpSession(p.sessionId, "host", "drop me");
	await followUpSession(p.sessionId, "host", "keep two");
	expect(await requestSessionReload(p.sessionId)).toBe("deferred");
	const release = Promise.withResolvers<void>();
	const original = AgentSession.prototype.prompt;
	const keeper = spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
		this: AgentSession,
		text,
		options,
	) {
		if (text === "keep two") await release.promise;
		return original.call(this, text, options);
	});
	writeFileSync(reloadHold, "");
	try {
		const removal = removeQueuedSession(p.sessionId, "followUp", 1);
		await turn;
		expect(keeper).toHaveBeenCalledTimes(2);
		expect(hasActivelyWorkingSession(p.workspaceId)).toBe(true);
		release.resolve();
		expect((await removal).removed).toEqual({ text: "drop me" });
		expect(reloads()).toBe(before);
	} finally {
		release.resolve();
		keeper.mockRestore();
		rmSync(reloadHold, { force: true });
	}
	await waitFor(() => reloads() === before + 1);
	const { messages } = await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
	const texts = userTexts(messages);
	expect(texts.slice(-2)).toEqual(["keep one", "keep two"]);
	expect(texts).not.toContain("drop me");
});

test("editing native steers across idle never replays a rejected staged send", async () => {
	const p = await parent();
	const start = events().length;
	const observed = (kind: string) =>
		events()
			.slice(start)
			.some((e) => e.kind === kind);
	const releaseKeeper = Promise.withResolvers<void>();
	const original = AgentSession.prototype.prompt;
	const prompt = spyOn(AgentSession.prototype, "prompt").mockImplementation(async function (
		this: AgentSession,
		text,
		options,
	) {
		if (text === "rejected" && options?.claimInput) throw new Error("preflight denied");
		if (text === "keeper" && options?.preparedInput) await releaseKeeper.promise;
		return original.call(this, text, options);
	});
	const finish = Promise.withResolvers<void>();
	const running = Promise.withResolvers<void>();
	faux.setResponses([
		fauxAssistantMessage("First"),
		async () => {
			running.resolve();
			await finish.promise;
			return fauxAssistantMessage("unrelated");
		},
		fauxAssistantMessage("kept"),
		fauxAssistantMessage("unexpected replay"),
	]);
	writeFileSync(settlementHold, "");
	const first = promptSession(p.sessionId, "host", "Start");
	try {
		await waitFor(() => observed("settling"));
		await followUpSession(p.sessionId, "host", "rejected");
		rmSync(settlementHold);
		await first;
		await waitFor(() => !hasActivelyWorkingSession(p.workspaceId));
		const turn = promptSession(p.sessionId, "host", "unrelated");
		await running.promise;
		await steerSession(p.sessionId, "host", "keeper");
		await steerSession(p.sessionId, "host", "remove");
		const removal = removeQueuedSession(p.sessionId, "steering", 1);
		finish.resolve();
		await turn;
		releaseKeeper.resolve();
		expect((await removal).queue.followUp).toEqual(["rejected"]);
		const { messages } = await getSessionMessages(p.sessionId, p.workspaceId, p.cwd);
		expect(userTexts(messages)).toEqual(["Start", "unrelated", "keeper"]);
		expect((await removeQueuedSession(p.sessionId, "followUp", 0)).removed).toEqual({
			text: "rejected",
		});
	} finally {
		releaseKeeper.resolve();
		prompt.mockRestore();
		finish.resolve();
		rmSync(settlementHold, { force: true });
		await first;
		await abortSession(p.sessionId, true);
	}
});

test("nothing is admitted while a reload runs", async () => {
	const p = await parent();
	const reload = requestSessionReload(p.sessionId);
	await expect(promptSession(p.sessionId, "host", "hello")).rejects.toThrow(/reloading/);
	await reload;
	faux.setResponses([fauxAssistantMessage("ok")]);
	await promptSession(p.sessionId, "host", "hello");
});
