import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { TODO_NUDGE_PREFIX } from "@thinkrail/contracts";
import { TodoStore } from "pi-todos/core";
import {
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	getSessionState,
	hasActivelyWorkingSession,
	promptSession,
	sendHostMessageToSession,
	setSessionCreatedPublisher,
	setSessionManagerFactory,
	setSessionPublisher,
	toWireModel,
} from "../agent";
import {
	initializeAnalytics,
	resetAnalyticsForTests,
	setAdditionalAnalyticsEnabled,
	shutdownAnalytics,
} from "../analytics";
import { saveWorkspaces } from "../persistence";
import { resetConfigCache } from "../settings";
import { todoReviewRecord } from "../todos";
import { handleRequest } from "./handlers";
import { runObservation } from "./runAnalytics";

const TEST_KEY = "phc_test";

let directory: string;
const saved = {
	THINKRAIL_DATA_DIR: process.env.THINKRAIL_DATA_DIR,
	PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
	PI_OFFLINE: process.env.PI_OFFLINE,
};

beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "thinkrail-queue-analytics-"));
	process.env.THINKRAIL_DATA_DIR = directory;
	process.env.PI_CODING_AGENT_DIR = join(directory, "pi");
	process.env.PI_OFFLINE = "1";
	resetConfigCache();
	runObservation.reset();
	setSessionManagerFactory(() => SessionManager.inMemory());
	setSessionCreatedPublisher(() => {});
	setSessionPublisher(({ sessionId, event }) => runObservation.observe(sessionId, event));
});

afterEach(async () => {
	disposeAllSessions();
	await shutdownAnalytics();
	resetAnalyticsForTests();
	runObservation.reset();
	configurePiRuntime(null);
	setSessionPublisher(() => {});
	resetConfigCache();
	rmSync(directory, { recursive: true, force: true });
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

async function setupQueue(additionalEnabled = false) {
	const model = {
		id: "queue-analytics",
		name: "Queue analytics",
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4096,
	};
	const provider = createFauxCore({
		provider: "queue-analytics",
		api: "queue-analytics",
		models: [model],
		tokensPerSecond: 2000,
	});
	provider.setResponses([fauxAssistantMessage("Complete")]);
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("queue-analytics", {
		api: provider.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: provider.streamSimple,
		models: [{ ...model, api: provider.api }],
	});
	configurePiRuntime(runtime);
	saveWorkspaces([
		{
			id: "workspace",
			projectId: "project",
			kind: "default",
			name: "Test",
			branch: "main",
			baseBranch: "main",
			worktreePath: directory,
		},
	]);
	const events: { event: string; properties: Record<string, unknown> }[] = [];
	initializeAnalytics({
		posthogApiKey: TEST_KEY,
		additionalEnabled,
		env: {},
		fetchImpl: (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
			events.push(...JSON.parse(String(init?.body)).batch);
			return new Response("{}");
		}) as typeof fetch,
	});
	const session = await createSession({
		cwd: directory,
		workspaceId: "workspace",
		model: toWireModel(provider.getModel()),
	});
	return { sessionId: session.sessionId, context: { clientKey: "client" }, events, provider };
}

async function requestFix(sessionId: string, context: { clientKey: string }) {
	const todo = new TodoStore(directory, sessionId).add({
		title: "review",
		artifacts: [{ kind: "commit", sha: "sha1", label: "a" }],
	});
	await handleRequest(
		"todo.requestFix",
		{ workspaceId: "workspace", sessionId, id: todo.id, feedback: "please fix" },
		context,
	);
	return todo.id;
}

test.each([
	"stable",
	"pre-grant",
	"regrant",
	"withdrawn",
	"custom pre-grant",
	"fix pre-grant",
	"forward steer",
	"forward followUp",
	"forward custom",
	"forward stable",
	"forward regrant",
	"forward remove",
	"forward keep",
	"forward clear custom",
	"forward custom remove last",
	"fix remove last",
	"fix clear last",
])("staged input keeps its original grant and receiving cycle: %s", async (scenario) => {
	const extensions = join(directory, "pi", "extensions");
	const hold = join(directory, "hold");
	const started = join(directory, "started");
	const forward = scenario.startsWith("forward ");
	const editFix = scenario.startsWith("fix ") && scenario.endsWith("last");
	const custom = scenario === "custom pre-grant" || forward || editFix;
	const preparing = join(directory, "preparing");
	const admitted = join(directory, "admitted");
	mkdirSync(extensions, { recursive: true });
	writeFileSync(hold, "");
	writeFileSync(
		join(extensions, "hold.ts"),
		`import {existsSync,writeFileSync} from "node:fs";
		export default function(pi) {
			pi.registerCommand("forward", {handler: async args => {
				if (args.includes("custom")) pi.sendMessage({customType:"note",content:"private input",display:true}, {triggerTurn:true,deliverAs:"followUp"});
				else pi.sendUserMessage("private input",{deliverAs:args === "steer" ? "steer" : "followUp"});
				writeFileSync(${JSON.stringify(admitted)}, "");
			}});
			pi.on("before_agent_start", async () => {
				if (${editFix} && existsSync(${JSON.stringify(started)})) writeFileSync(${JSON.stringify(admitted)}, "");
				while (existsSync(${JSON.stringify(preparing)})) await new Promise(resolve=>setTimeout(resolve,5));
				if (${custom} && existsSync(${JSON.stringify(started)})) await new Promise(resolve=>setTimeout(resolve,50));
			});
			pi.on("agent_settled", async () => {
				writeFileSync(${JSON.stringify(started)}, "");
				while(existsSync(${JSON.stringify(hold)})) await new Promise(resolve=>setTimeout(resolve,5));
			});
		}`,
	);
	const stable = scenario.endsWith("stable");
	const { sessionId, context, events, provider } = await setupQueue(
		stable || scenario.endsWith("regrant"),
	);
	provider.appendResponses([fauxAssistantMessage("answer"), fauxAssistantMessage("follow-up")]);
	const first = runObservation.send(sessionId, "internal", () =>
		promptSession(sessionId, "host", "first"),
	);
	try {
		while (!existsSync(started)) await Bun.sleep(5);
		if (custom) await sendHostMessageToSession(sessionId, "host", "test-host", "host", {});
		if (forward || editFix) writeFileSync(preparing, "");
		if (forward) {
			await handleRequest("session.steer", { sessionId, text: `/${scenario}` }, context);
		} else if (scenario === "fix pre-grant" || editFix) await requestFix(sessionId, context);
		else await handleRequest("session.steer", { sessionId, text: "private input" }, context);
		if (scenario === "withdrawn") await handleRequest("session.clearQueue", { sessionId }, context);
		if (scenario.endsWith("regrant")) setAdditionalAnalyticsEnabled(false);
		if (!stable) setAdditionalAnalyticsEnabled(true);
		if (forward || editFix) {
			rmSync(hold);
			while (
				!existsSync(admitted) ||
				(!editFix && !scenario.includes("custom") && !getSessionState(sessionId).queuedCount)
			)
				await Bun.sleep(5);
			if (scenario === "forward clear custom")
				await handleRequest("session.clearQueue", { sessionId }, context);
			if (
				scenario === "forward remove" ||
				scenario === "forward keep" ||
				scenario.endsWith("last")
			) {
				await handleRequest("session.followUp", { sessionId, text: "private input" }, context);
				if (scenario === "fix clear last")
					await handleRequest("session.clearQueue", { sessionId }, context);
				else
					await handleRequest(
						"session.removeQueued",
						{ sessionId, kind: "followUp", index: scenario === "forward keep" ? 1 : 0 },
						context,
					);
			}
		}
	} finally {
		rmSync(preparing, { force: true });
		rmSync(hold, { force: true });
		await first;
	}
	if (scenario === "withdrawn")
		await handleRequest("session.prompt", { sessionId, text: "fresh" }, context);
	while (hasActivelyWorkingSession("workspace")) await Bun.sleep(5);
	expect(provider.state.callCount).toBe(
		(forward || editFix) && scenario !== "forward steer" && scenario !== "forward clear custom"
			? 3
			: 2,
	);
	await shutdownAnalytics();
	const runs = events.filter((event) => event.event.startsWith("agent_run_"));
	if (stable)
		expect(runs.map((e) => e.properties.origin)).toEqual(["internal", "internal", "user", "user"]);
	else if (scenario.endsWith("last")) expect(runs).toEqual([]);
	else if (scenario === "forward clear custom")
		expect(runs.map((e) => e.properties.origin)).toEqual(["unknown", "unknown"]);
	else if (scenario === "withdrawn" || scenario === "forward remove")
		expect(runs.map((e) => e.properties.origin)).toEqual(["user", "user"]);
	else expect(runs.filter((e) => e.properties.origin !== "internal")).toEqual([]);
	expect(JSON.stringify(events)).not.toContain("private input");
});

test.each([
	["user", "pre-grant", "direct"],
	["custom", "pre-grant", "direct"],
	["user", "stable", "direct"],
	["custom", "stable", "direct"],
	["user", "regrant", "direct"],
	["custom", "regrant", "direct"],
	["user", "pre-grant", "deferred"],
	["custom", "pre-grant", "deferred"],
	["user", "stable", "deferred"],
	["custom", "stable", "deferred"],
	["user", "regrant", "deferred"],
	["custom", "regrant", "deferred"],
] as const)(
	"a staged command that waits for a different run to finish keeps its grant: %s %s %s",
	async (kind, consent, timing) => {
		const extensions = join(directory, "pi", "extensions");
		const hold = join(directory, "hold");
		const settling = join(directory, "settling");
		const running = join(directory, "running");
		const dispatched = join(directory, "dispatched");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(hold, "");
		writeFileSync(
			join(extensions, "later.ts"),
			`import {existsSync, writeFileSync} from "node:fs";
		export default function(pi) {
			const tick = () => new Promise(resolve=>setTimeout(resolve,5));
			let sent = false;
			pi.on("agent_settled", async () => {
				if (${timing === "deferred"} && existsSync(${JSON.stringify(dispatched)})) while (!sent) await tick();
				writeFileSync(${JSON.stringify(settling)}, "");
				while(existsSync(${JSON.stringify(hold)})) await tick();
			});
			pi.on("input", async e => {
				if(e.text !== "wait") return;
				while(!existsSync(${JSON.stringify(running)})) await tick();
				return {action:"handled"};
			});
			pi.registerCommand("later", {handler: async (args,ctx) => {
				writeFileSync(${JSON.stringify(dispatched)}, "");
				while(!ctx.isIdle()) await tick();
				if(args === "user") pi.sendUserMessage("later");
				else pi.sendMessage({customType:"note",content:"later",display:true},{triggerTurn:true});
				sent = true;
			}});
		}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(consent !== "pre-grant");
		provider.appendResponses([
			async () => {
				writeFileSync(running, "");
				while (!existsSync(dispatched)) await Bun.sleep(5);
				return fauxAssistantMessage("second");
			},
			fauxAssistantMessage("third"),
		]);
		const first = runObservation.send(sessionId, "internal", () =>
			promptSession(sessionId, "host", "first"),
		);
		try {
			while (!existsSync(settling)) await Bun.sleep(5);
			await handleRequest("session.followUp", { sessionId, text: "second" }, context);
			await handleRequest("session.steer", { sessionId, text: "wait" }, context);
			await handleRequest("session.steer", { sessionId, text: `/later ${kind}` }, context);
			if (consent === "regrant") setAdditionalAnalyticsEnabled(false);
			setAdditionalAnalyticsEnabled(true);
		} finally {
			rmSync(hold, { force: true });
			await first;
		}
		while (provider.state.callCount < 3 || hasActivelyWorkingSession("workspace"))
			await Bun.sleep(5);
		await shutdownAnalytics();
		const origins = events
			.filter((e) => e.event.startsWith("agent_run_"))
			.map((e) => e.properties.origin);
		if (consent === "stable")
			expect(origins).toEqual(["internal", "internal", "user", "user", "user", "user"]);
		else expect(origins).toEqual(consent === "regrant" ? ["internal"] : []);
	},
);

test.each([
	"custom",
	"user",
	"stable",
	"no turn",
	"failed admission",
	"timer stable",
	"timer regrant",
	"handled timer",
	"slow input",
	"nested",
	"nested stable",
	"handled custom",
	"handled custom stable",
	"nested forward",
	"nested forward stable",
	"hook user",
	"hook custom",
	"hook user stable",
	"hook custom stable",
	"hook timer",
])("a staged input scopes its grant to the turn it triggers: %s", async (scenario) => {
	const extensions = join(directory, "pi", "extensions");
	const hold = join(directory, "hold");
	const started = join(directory, "started");
	const handled = join(directory, "handled");
	mkdirSync(extensions, { recursive: true });
	writeFileSync(hold, "");
	writeFileSync(
		join(extensions, "command.ts"),
		`import {existsSync,writeFileSync} from "node:fs";
		export default function(pi) {
			pi.on("agent_settled", async () => {
				writeFileSync(${JSON.stringify(started)}, "");
				while(existsSync(${JSON.stringify(hold)})) await new Promise(resolve=>setTimeout(resolve,5));
			});
			pi.on("before_agent_start", async () => {
				if (existsSync(${JSON.stringify(started)})) await new Promise(resolve=>setTimeout(resolve,30));
			});
			pi.on("input", async e => {
				if (e.text === "ignore") return { action: "handled" };
				if (e.text.startsWith("hook ")) {
					if (e.text === "hook timer") setTimeout(() => pi.sendUserMessage("wake"), 25);
					else if (e.text.startsWith("hook user")) pi.sendUserMessage("slow");
					else pi.sendMessage({customType:"note",content:"auto",display:true}, {triggerTurn:true});
					writeFileSync(${JSON.stringify(handled)}, "");
					return {action:"handled"};
				}
				if (e.text === "forward") {
					await new Promise(resolve=>setTimeout(resolve,10));
					pi.sendMessage({customType:"note",content:"auto",display:true}, {triggerTurn:true});
					return {action:"handled"};
				}
				if (e.text === "slow") await new Promise(resolve=>setTimeout(resolve,40));
			});
			pi.registerCommand("nested", {handler: async args => {
				pi.sendUserMessage(args === "forward" ? "forward" : "slow");
			}});
			pi.registerCommand("automatic", {handler: async args => {
				if (args.includes("timer")) {
					if (args === "handled timer") pi.sendUserMessage("ignore");
					setTimeout(() => pi.sendUserMessage("wake"), 25);
				} else if (args.startsWith("nested")) {
					pi.sendUserMessage(args.includes("forward") ? "/nested forward" : "/nested", {expandPromptTemplates:true});
				} else if (args.startsWith("handled custom")) pi.sendUserMessage("forward");
				else if (args === "slow input") pi.sendUserMessage("slow");
				else if (args === "custom") pi.sendMessage({customType:"note",content:"auto",display:true}, {triggerTurn:true});
				else if (args === "failed admission") pi.sendUserMessage("ignore");
				else if (args !== "no turn") pi.sendUserMessage("auto");
				writeFileSync(${JSON.stringify(handled)}, "");
			}});
		}`,
	);
	const timer = scenario.includes("timer");
	const stable = !timer && scenario.endsWith("stable");
	const { sessionId, context, events, provider } = await setupQueue(stable || timer);
	provider.appendResponses([fauxAssistantMessage("answer")]);
	const first = runObservation.send(sessionId, "internal", () =>
		promptSession(sessionId, "host", "first"),
	);
	try {
		while (!existsSync(started)) await Bun.sleep(5);
		const text = scenario.startsWith("hook ") ? scenario : `/automatic ${scenario}`;
		await handleRequest("session.steer", { sessionId, text }, context);
		if (timer && scenario !== "timer stable") setAdditionalAnalyticsEnabled(false);
		if (!stable) setAdditionalAnalyticsEnabled(true);
	} finally {
		rmSync(hold, { force: true });
		await first;
	}
	while (!existsSync(handled)) await Bun.sleep(5);
	const fresh = scenario === "no turn" || scenario === "failed admission";
	if (fresh) await handleRequest("session.prompt", { sessionId, text: "fresh" }, context);
	while (provider.state.callCount < 2 || hasActivelyWorkingSession("workspace")) await Bun.sleep(5);
	await shutdownAnalytics();
	const origins = events
		.filter((e) => e.event.startsWith("agent_run_"))
		.map((e) => e.properties.origin);
	if (timer)
		expect(origins.filter((origin) => origin !== "internal")).toEqual(["unknown", "unknown"]);
	else
		expect(origins).toEqual(
			stable ? ["internal", "internal", "user", "user"] : fresh ? ["user", "user"] : [],
		);
});

test.each([
	["message_start", "steer"],
	["message_start", "followUp"],
	["message_start", "review fix"],
	["turn_start", "steer"],
	["turn_start", "followUp"],
	["turn_start", "review fix"],
	["turn_start", "user"],
] as const)("a held %s cannot replay or drop a consumed message: %s", async (gate, kind) => {
	const extensions = join(directory, "pi", "extensions");
	const started = join(directory, "started");
	const hold = join(directory, "hold");
	mkdirSync(extensions, { recursive: true });
	writeFileSync(hold, "");
	writeFileSync(
		join(extensions, "hold.ts"),
		`import {existsSync,writeFileSync} from "node:fs";
	export default function(pi){
		pi.on("input",e=>{
			if(e.text!=="forward") return;
			pi.sendMessage({customType:"note",content:"queued",display:true},{triggerTurn:true,deliverAs:"${kind === "steer" ? "steer" : "followUp"}"});
			return {action:"handled"};
		});
		let turns=0;
		pi.on("${gate}",async e=>{
			if(e.type === "turn_start" ? ++turns !== 2 : e.message.role !== "custom") return;
			writeFileSync(${JSON.stringify(started)},"");
			while(existsSync(${JSON.stringify(hold)})) await new Promise(resolve=>setTimeout(resolve,5));
		});
	}`,
	);
	const { sessionId, context, provider } = await setupQueue();
	const received: string[] = [];
	setSessionPublisher(({ sessionId, event }) => {
		runObservation.observe(sessionId, event);
		if (event.type !== "message_start") return;
		if (event.message.role === "custom") received.push(event.message.customType);
		if (
			event.message.role === "user" &&
			JSON.stringify(event.message.content).includes("USER_QUEUED")
		)
			received.push("user");
	});
	const running = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			running.resolve();
			await finish.promise;
			return fauxAssistantMessage("first");
		},
		fauxAssistantMessage("second"),
		fauxAssistantMessage("third"),
	]);
	const turn = promptSession(sessionId, "host", "start");
	let stop: Promise<unknown> | undefined;
	let fixId: string | undefined;
	try {
		await running.promise;
		if (kind === "review fix") fixId = await requestFix(sessionId, context);
		else
			await handleRequest(
				"session.steer",
				{ sessionId, text: kind === "user" ? "USER_QUEUED" : "forward" },
				context,
			);
		await handleRequest("session.followUp", { sessionId, text: "unrelated" }, context);
		finish.resolve();
		while (!existsSync(started)) await Bun.sleep(5);
		expect(received).toEqual([]);
		if (fixId) stop = handleRequest("session.abort", { sessionId, restoreQueue: true }, context);
		else
			await handleRequest(
				"session.removeQueued",
				{ sessionId, kind: "followUp", index: 0 },
				context,
			);
	} finally {
		finish.resolve();
		rmSync(hold, { force: true });
		await Promise.all([turn, stop]);
	}
	expect(received).toEqual([fixId ? "todo-review-fix" : kind === "user" ? "user" : "note"]);
	if (fixId)
		expect(todoReviewRecord({ workspaceId: "workspace", sessionId, id: fixId })?.state).toBe(
			"changes_requested",
		);
});

test.each([
	["steering", "fallback"],
	["followUp", "fallback"],
	["steering", "edit"],
	["followUp", "edit"],
	["steering", "stop"],
	["followUp", "stop"],
	["steering", "first"],
	["followUp", "first"],
	["followUp", "stable"],
] as const)("forwarded custom %s survives internal queue rebuilds: %s", async (kind, scenario) => {
	const extensions = join(directory, "pi", "extensions");
	mkdirSync(extensions, { recursive: true });
	writeFileSync(
		join(extensions, "forward.ts"),
		`export default function(pi) {
		pi.on("input", e => {
			if(e.text === "ignore") return {action:"handled"};
			if(e.text !== "forward") return;
			pi.sendMessage({customType:"note",content:"CUSTOM",display:false,details:{key:"detail"}}, {triggerTurn:true,deliverAs:"${kind === "steering" ? "steer" : "followUp"}"});
			return {action:"handled"};
		});
	}`,
	);
	const stable = scenario === "stable";
	const { sessionId, context, events, provider } = await setupQueue(stable);
	const received: string[] = [];
	setSessionPublisher(({ sessionId, event }) => {
		runObservation.observe(sessionId, event);
		if (event.type !== "message_start") return;
		const m = event.message;
		if (m.role === "custom" && m.customType === "note")
			received.push(JSON.stringify([m.content, m.display, m.details]));
		if (m.role === "user")
			received.push(...(JSON.stringify(m.content).match(/FIRST|LAST|FRESH/g) ?? []));
	});
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	provider.setResponses([
		async () => {
			started.resolve();
			await finish.promise;
			return fauxAssistantMessage("first");
		},
		...Array.from({ length: 5 }, () => fauxAssistantMessage("answer")),
	]);
	const turn = runObservation.send(sessionId, "internal", () =>
		promptSession(sessionId, "host", "start"),
	);
	const method = kind === "steering" ? "session.steer" : "session.followUp";
	const send = (text: string) => handleRequest(method, { sessionId, text }, context);
	try {
		await started.promise;
		if (scenario === "edit") await send("remove");
		const leading = scenario === "first" || stable;
		if (!leading) await send("FIRST");
		await send("forward");
		if (!stable) setAdditionalAnalyticsEnabled(true);
		if (leading) await send("FIRST");
		if (scenario === "edit")
			await handleRequest("session.removeQueued", { sessionId, kind, index: 0 }, context);
		const abort = handleRequest("session.abort", { sessionId }, context);
		await send("LAST");
		finish.resolve();
		await Promise.all([turn, abort]);
		if (scenario === "stop")
			await handleRequest("session.abort", { sessionId, restoreQueue: true }, context);
		await handleRequest(
			"session.prompt",
			{ sessionId, text: scenario === "stop" ? "FRESH" : "ignore" },
			context,
		);
		while (provider.state.callCount < 2 || hasActivelyWorkingSession("workspace"))
			await Bun.sleep(5);
		await handleRequest("session.removeQueued", { sessionId, kind, index: 0 }, context);
		while (hasActivelyWorkingSession("workspace")) await Bun.sleep(5);
		const custom = JSON.stringify(["CUSTOM", false, { key: "detail" }]);
		expect(received).toEqual(
			scenario === "stop"
				? ["FRESH"]
				: leading
					? [custom, "FIRST", "LAST"]
					: ["FIRST", custom, "LAST"],
		);
		await shutdownAnalytics();
		const origins = events
			.filter((e) => e.event.startsWith("agent_run_"))
			.map((e) => e.properties.origin);
		if (leading) expect(origins).toEqual(stable ? ["internal", "mixed", "user", "user"] : []);
	} finally {
		finish.resolve();
		await turn.catch(() => {});
	}
});

test.each([
	["steering", "remove"],
	["followUp", "remove"],
	["steering", "clear"],
	["followUp", "clear"],
	["steering", "keep"],
	["followUp", "keep"],
] as const)(
	"handled streaming %s leaves only the forwarded input's intent: %s",
	async (kind, action) => {
		const extensions = join(directory, "pi", "extensions");
		const hold = join(directory, "hold");
		const preparing = join(directory, "preparing");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(hold, "");
		writeFileSync(
			join(extensions, "forward.ts"),
			`import {existsSync,writeFileSync} from "node:fs";
	export default function(pi) {
		pi.on("before_agent_start",async()=>{
			writeFileSync(${JSON.stringify(preparing)}, "");
			while(existsSync(${JSON.stringify(hold)})) await new Promise(resolve=>setTimeout(resolve,5));
		});
		pi.on("input", e=>{
			if(e.text!=="forward") return;
			pi.sendUserMessage("child",{deliverAs:"${kind === "steering" ? "steer" : "followUp"}"});
			return {action:"handled"};
		});
	}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(true);
		provider.appendResponses([fauxAssistantMessage("follow-up")]);
		const nudge = handleRequest(
			"session.nudge",
			{ workspaceId: "workspace", sessionId, text: `${TODO_NUDGE_PREFIX}start` },
			context,
		);
		try {
			while (!existsSync(preparing)) await Bun.sleep(5);
			await handleRequest(
				kind === "steering" ? "session.steer" : "session.followUp",
				{ sessionId, text: "forward" },
				context,
			);
			while (!getSessionState(sessionId).queuedCount) await Bun.sleep(5);
			if (action === "remove")
				await handleRequest("session.removeQueued", { sessionId, kind, index: 0 }, context);
			if (action === "clear") await handleRequest("session.clearQueue", { sessionId }, context);
			expect(getSessionState(sessionId).queuedCount).toBe(action === "keep" ? 1 : 0);
		} finally {
			rmSync(hold, { force: true });
			await nudge;
		}
		await shutdownAnalytics();
		const origins = events
			.filter((e) => e.event.startsWith("agent_run_"))
			.map((e) => e.properties.origin);
		expect(origins).toEqual(action === "keep" ? ["mixed", "mixed"] : ["internal", "internal"]);
	},
);

test.each(["session.prompt", "session.followUp"] as const)(
	"idle %s does not attribute an unrelated wake to a handled command",
	async (method) => {
		const extensions = join(directory, "pi", "extensions");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(
			join(extensions, "idle.ts"),
			`export default function(pi){
			pi.registerCommand("later",{handler:async()=>{setTimeout(()=>pi.sendUserMessage("unrelated"),20);}});
		}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(true);
		await handleRequest(method, { sessionId, text: "/later" }, context);
		while (!provider.state.callCount || hasActivelyWorkingSession("workspace")) await Bun.sleep(5);
		await shutdownAnalytics();
		expect(
			events.filter((e) => e.event.startsWith("agent_run_")).map((e) => e.properties.origin),
		).toEqual(["unknown", "unknown"]);
	},
);

test.each([
	["user", "steer", "pre-grant"],
	["user", "followUp", "pre-grant"],
	["custom", "steer", "pre-grant"],
	["custom", "followUp", "pre-grant"],
	["user", "steer", "regrant"],
	["custom", "followUp", "regrant"],
	["user", "followUp", "stable"],
	["custom", "steer", "stable"],
] as const)(
	"idle command keeps its forwarded %s %s grant through Interrupt edits: %s",
	async (kind, lane, consent) => {
		const extensions = join(directory, "pi", "extensions");
		const running = join(directory, "running");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(
			join(extensions, "idle.ts"),
			`import {existsSync} from "node:fs";
	export default function(pi){
		pi.registerCommand("enqueue", {handler:async()=>{
			pi.sendUserMessage("first");
			while(!existsSync(${JSON.stringify(running)})) await new Promise(resolve=>setTimeout(resolve,5));
			const deliverAs="${lane}";
			if(${kind === "custom"}) pi.sendMessage({customType:"note",content:"retained",display:true},{triggerTurn:true,deliverAs});
			else pi.sendUserMessage("retained",{deliverAs});
		}});
	}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(consent !== "pre-grant");
		const finish = Promise.withResolvers<void>();
		const received: string[] = [];
		setSessionPublisher(({ sessionId, event }) => {
			runObservation.observe(sessionId, event);
			if (
				event.type === "message_start" &&
				(event.message.role === "user" || event.message.role === "custom")
			)
				received.push(
					...(JSON.stringify(event.message.content).match(/first|retained|remove/g) ?? []),
				);
		});
		provider.setResponses([
			async () => {
				writeFileSync(running, "");
				await finish.promise;
				return fauxAssistantMessage("answer");
			},
			fauxAssistantMessage("done"),
		]);
		try {
			await handleRequest("session.prompt", { sessionId, text: "/enqueue" }, context);
			if (kind === "user") while (!getSessionState(sessionId).queuedCount) await Bun.sleep(5);
			await handleRequest("session.followUp", { sessionId, text: "remove" }, context);
			const abort = handleRequest("session.abort", { sessionId }, context);
			await handleRequest(
				"session.removeQueued",
				{ sessionId, kind: "followUp", index: kind === "user" && lane === "followUp" ? 1 : 0 },
				context,
			);
			if (consent === "regrant") setAdditionalAnalyticsEnabled(false);
			setAdditionalAnalyticsEnabled(true);
			finish.resolve();
			await abort;
			while (provider.state.callCount < 2 || hasActivelyWorkingSession("workspace"))
				await Bun.sleep(5);
			expect(received).toEqual(["first", "retained"]);
			await shutdownAnalytics();
			const origins = events
				.filter((e) => e.event.startsWith("agent_run_"))
				.map((e) => e.properties.origin);
			expect(origins).toEqual(
				consent === "stable"
					? ["user", "user", "user", "user"]
					: consent === "regrant"
						? ["user"]
						: [],
			);
		} finally {
			finish.resolve();
		}
	},
	10000,
);

test.each([
	["steering", "handled"],
	["followUp", "handled"],
	["steering", "missing"],
	["followUp", "missing"],
	["followUp", "stable"],
	["steering", "removed"],
	["followUp", "requeued"],
] as const)(
	"edited native %s keeps only the retained intent on Interrupt fallback: %s",
	async (kind, scenario) => {
		const extensions = join(directory, "pi", "extensions");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(
			join(extensions, "ignore.ts"),
			`export default function(pi) {
		pi.on("input", e => e.text === "ignore" ? {action:"handled"} : undefined);
	}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(scenario === "stable");
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		provider.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const turn = runObservation.send(sessionId, "internal", () =>
			promptSession(sessionId, "host", "start"),
		);
		try {
			await started.promise;
			const method = kind === "steering" ? "session.steer" : "session.followUp";
			await handleRequest(method, { sessionId, text: "remove" }, context);
			if (scenario === "removed") setAdditionalAnalyticsEnabled(true);
			await handleRequest(method, { sessionId, text: "keep" }, context);
			if (scenario === "requeued") {
				await handleRequest(method, { sessionId, text: "keep" }, context);
				await handleRequest("session.removeQueued", { sessionId, kind, index: 1 }, context);
			}
			const abort = handleRequest("session.abort", { sessionId }, context);
			await handleRequest("session.removeQueued", { sessionId, kind, index: 0 }, context);
			finish.resolve();
			await abort;
			await turn;
			setAdditionalAnalyticsEnabled(true);
			if (scenario !== "missing")
				await handleRequest("session.prompt", { sessionId, text: "ignore" }, context);
			while (provider.state.callCount < 2 || hasActivelyWorkingSession("workspace"))
				await Bun.sleep(5);
			await shutdownAnalytics();
			const origins = events
				.filter((e) => e.event.startsWith("agent_run_"))
				.map((e) => e.properties.origin);
			if (scenario === "stable") expect(origins).toEqual(["internal", "mixed", "user", "user"]);
			else expect(origins).toEqual(scenario === "removed" ? ["user", "user"] : []);
		} finally {
			finish.resolve();
			await turn.catch(() => {});
		}
	},
);

test.each(["stop", "pre-grant", "stable", "regrant"])(
	"composer drain keeps a review fix cancellable during Interrupt settlement: %s",
	async (scenario) => {
		const extensions = join(directory, "pi", "extensions");
		const hold = join(directory, "hold");
		const settling = join(directory, "settling");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(hold, "");
		writeFileSync(
			join(extensions, "hold.ts"),
			`import {existsSync,writeFileSync} from "node:fs";
		export default function(pi) {
			pi.on("agent_settled", async () => {
				writeFileSync(${JSON.stringify(settling)}, "");
				while (existsSync(${JSON.stringify(hold)})) await new Promise(resolve=>setTimeout(resolve,5));
			});
		}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(
			scenario === "stable" || scenario === "regrant",
		);
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		provider.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const turn = runObservation.send(sessionId, "user", () =>
			promptSession(sessionId, "host", "start"),
		);
		await started.promise;
		const abort = handleRequest("session.abort", { sessionId }, context);
		let stop: Promise<unknown> | undefined;
		try {
			await requestFix(sessionId, context);
			await handleRequest("session.followUp", { sessionId, text: "restore me" }, context);
			finish.resolve();
			while (!existsSync(settling)) await Bun.sleep(5);
			expect(
				await handleRequest("session.clearQueue", { sessionId, requireTextOnly: true }, context),
			).toEqual({ steering: [], followUp: [{ text: "restore me" }] });
			if (scenario === "stop")
				stop = handleRequest("session.abort", { sessionId, restoreQueue: true }, context);
			if (scenario === "regrant") setAdditionalAnalyticsEnabled(false);
			setAdditionalAnalyticsEnabled(true);
		} finally {
			finish.resolve();
			rmSync(hold, { force: true });
			await Promise.all([turn, abort, stop]);
		}
		while (hasActivelyWorkingSession("workspace")) await Bun.sleep(5);
		expect(provider.state.callCount).toBe(scenario === "stop" ? 1 : 2);
		await shutdownAnalytics();
		const origins = events
			.filter((e) => e.event.startsWith("agent_run_"))
			.map((e) => e.properties.origin);
		expect(origins).toEqual(
			scenario === "stable"
				? ["user", "user", "internal", "internal"]
				: scenario === "regrant"
					? ["user"]
					: [],
		);
	},
);

test.each(["pre-grant", "stable", "regrant", "stop"])(
	"a review fix during Interrupt keeps its own grant: %s",
	async (scenario) => {
		const extensions = join(directory, "pi", "extensions");
		mkdirSync(extensions, { recursive: true });
		writeFileSync(
			join(extensions, "ignore.ts"),
			`export default function(pi) {
		pi.on("input", e => e.text === "ignore" ? {action:"handled"} : undefined);
	}`,
		);
		const { sessionId, context, events, provider } = await setupQueue(
			scenario === "stable" || scenario === "regrant",
		);
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		provider.setResponses([
			async () => {
				started.resolve();
				await finish.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const turn = runObservation.send(sessionId, "user", () =>
			promptSession(sessionId, "host", "start"),
		);
		try {
			await started.promise;
			const abort = handleRequest("session.abort", { sessionId }, context);
			await requestFix(sessionId, context);
			finish.resolve();
			await abort;
			await turn;
			if (scenario === "regrant") setAdditionalAnalyticsEnabled(false);
			setAdditionalAnalyticsEnabled(true);
			if (scenario === "stop")
				await handleRequest("session.abort", { sessionId, restoreQueue: true }, context);
			await handleRequest(
				"session.prompt",
				{ sessionId, text: scenario === "stop" ? "fresh" : "ignore" },
				context,
			);
			while (provider.state.callCount < 2 || hasActivelyWorkingSession("workspace"))
				await Bun.sleep(5);
			await shutdownAnalytics();
			const origins = events
				.filter((e) => e.event.startsWith("agent_run_"))
				.map((e) => e.properties.origin);
			if (scenario === "stable") expect(origins).toEqual(["user", "user", "internal", "internal"]);
			else if (scenario === "stop") expect(origins).toEqual(["user", "user"]);
			else expect(origins).toEqual(scenario === "regrant" ? ["user"] : []);
		} finally {
			finish.resolve();
			await turn.catch(() => {});
		}
	},
);

test.each(["clear", "remove", "restore-on-abort"] as const)(
	"%s removes a parked pre-consent intent before a fresh consented run",
	async (method) => {
		const { sessionId, context, events } = await setupQueue();
		await handleRequest(
			"session.steer",
			{ sessionId, text: "discard this private input" },
			context,
		);
		if (method === "clear") await handleRequest("session.clearQueue", { sessionId }, context);
		else if (method === "remove") {
			await handleRequest(
				"session.removeQueued",
				{ sessionId, kind: "steering", index: 0 },
				context,
			);
		} else {
			await handleRequest("session.abort", { sessionId, restoreQueue: true }, context);
		}
		setAdditionalAnalyticsEnabled(true);
		await handleRequest("session.prompt", { sessionId, text: "fresh private input" }, context);
		await shutdownAnalytics();
		const runs = events.filter((event) => event.event.startsWith("agent_run_"));
		expect(runs.map((event) => event.event)).toEqual(["agent_run_started", "agent_run_settled"]);
		for (const event of runs) expect(event.properties.origin).toBe("user");
		expect(JSON.stringify(events)).not.toContain("private input");
	},
);
