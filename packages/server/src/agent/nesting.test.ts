import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { SubagentResourceSummary } from "@thinkrail/contracts";
import { createBackgroundCommands } from "pi-background-commands";
import { finishedResources, recordResource } from "../resourceHistory";
import {
	createSession,
	disposeAllSessions,
	promptSession,
	removeSession,
	setSessionManagerFactory,
	setSkillAdmissionResolver,
	settleSessionsForShutdown,
} from "./agentSessionManager";
import {
	getSessionResources,
	interruptedSessionResources,
	readBackgroundCommandOutput,
	stopBackgroundCommand,
	stopSubagent,
} from "./chatResources";
import {
	delegationServiceFor,
	PLAN_DIR,
	readChildTranscript,
	reconcileSessionSubagentUsage,
	setPlanWriteObserver,
	setSubagentChecksResolver,
	setSubagentHostMaxConcurrent,
} from "./delegation";
import { configurePiRuntime } from "./piRuntime";
import { admissionContextFor } from "./skillAdmission";
import { childFileUsage } from "./subagentUsage";

const model = {
	id: "nesting",
	name: "nesting",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "nesting",
	api: "nesting",
	models: [model],
	tokensPerSecond: 10000,
});
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "server-nesting-"));
const managers = new Map<string, SessionManager>();
let sequence = 0;

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_OFFLINE = "1";
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("nesting", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => {
		const manager = SessionManager.inMemory(cwd);
		managers.set(manager.getSessionId(), manager);
		return manager;
	});
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
});

afterAll(async () => {
	setSubagentHostMaxConcurrent(null);
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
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

async function chat() {
	const workspaceId = `nesting-${++sequence}`;
	const cwd = mkdtempSync(join(root, "cwd-"));
	const { sessionId } = await createSession({ workspaceId, cwd });
	return { workspaceId, cwd, sessionId };
}

async function waitFor(read: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!(await read())) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

function gate() {
	let open = () => {};
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
}

function heldUntil(released: Promise<void>, text: string): FauxResponseFactory {
	return async (_context, options) => {
		await Promise.race([
			released,
			new Promise<void>((resolve) =>
				options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
			),
		]);
		return fauxAssistantMessage(text);
	};
}

type Step = Parameters<typeof faux.setResponses>[0][number];
type Role = "chat" | "worker" | "scout" | "planner" | "reviewer";

const ROLE_PROMPTS: [Role, string][] = [
	["worker", "You are a worker"],
	["scout", "You are a scout"],
	["planner", "You are a planner"],
	["reviewer", "You are a reviewer"],
];

function script(roles: Partial<Record<Role, Step[]>>): void {
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const prompt = JSON.stringify(
			context.messages.flatMap((message) =>
				message.role === "system" ? [message.content, message.sections] : [],
			),
		);
		const role: Role = ROLE_PROMPTS.find(([, marker]) => prompt.includes(marker))?.[0] ?? "chat";
		const next = roles[role]?.shift();
		if (!next) throw new Error(`no scripted response left for the ${role}`);
		return typeof next === "function" ? next(context, options, state, requestModel) : next;
	};
	faux.setResponses(Array.from({ length: 40 }, () => route));
}

function toolsOf(context: Parameters<FauxResponseFactory>[0]): string[] {
	return context.messages.flatMap((message) =>
		message.role === "system" ? (message.toolsAdded ?? []).map((tool) => tool.name) : [],
	);
}

function subagent(
	subagents: SubagentResourceSummary[],
	roleName: string,
): SubagentResourceSummary | undefined {
	return subagents.find((summary) => summary.roleName === roleName);
}

test("a worker's scout and background command land in the chat's resources, usage and transcripts", async () => {
	const p = await chat();
	const listener = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data() {} },
	});
	const scoutRunning = gate();
	const releaseScout = gate();
	let workerTools: string[] = [];
	let workerPrompt = "";
	script({
		chat: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "worker", task: "Work." })),
			fauxAssistantMessage("CHAT_DONE"),
		],
		worker: [
			(context) => {
				workerTools = toolsOf(context);
				workerPrompt = JSON.stringify(context.messages.filter((m) => m.role === "system"));
				return fauxAssistantMessage(
					fauxToolCall("background_command", {
						action: "start",
						command: `printf 'serving http://localhost:${listener.port}/\\n'; sleep 30`,
						name: "dev",
					}),
				);
			},
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
			fauxAssistantMessage("WORKER_DONE"),
		],
		scout: [
			async (context, options, state, requestModel) => {
				scoutRunning.open();
				return heldUntil(releaseScout.opened, "SCOUT_DONE")(context, options, state, requestModel);
			},
		],
	});
	const prompt = promptSession(p.sessionId, "Delegate.");
	try {
		await scoutRunning.opened;
		expect(workerTools).toEqual(
			expect.arrayContaining(["Agent", "get_subagent_result", "background_command"]),
		);
		expect(workerPrompt).toContain("Commands still running when you finish are stopped");
		const service = delegationServiceFor(p.workspaceId);
		const worker = service.childrenOf(p.sessionId)[0];
		const scout = worker && service.childrenOf(worker.sessionId)[0];
		if (!worker || !scout) throw new Error("expected a worker and its scout");
		expect(scout.record).toMatchObject({ depth: 2, rootSessionId: p.sessionId });

		let resources = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
		expect(subagent(resources.subagents, "worker")).toMatchObject({
			parentSessionId: p.sessionId,
			status: "running",
		});
		expect(subagent(resources.subagents, "worker")).not.toHaveProperty("spawnedBy");
		expect(subagent(resources.subagents, "scout")).toMatchObject({
			parentSessionId: p.sessionId,
			spawnedBy: worker.sessionId,
			depth: 2,
			status: "running",
		});
		await waitFor(async () => {
			resources = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
			return resources.commands[0]?.ports?.[0]?.listening === true;
		});
		const command = resources.commands[0];
		if (!command) throw new Error("expected the worker's command");
		expect(command).toMatchObject({
			sessionId: p.sessionId,
			ownerSessionId: worker.sessionId,
			status: "running",
			ports: [{ port: listener.port, listening: true }],
		});
		const output = await readBackgroundCommandOutput(p.workspaceId, p.sessionId, command.id, p.cwd);
		expect(output.available && output.output.text).toContain("serving");
		expect(readChildTranscript(p.workspaceId, p.sessionId, scout.sessionId).status).toBe("running");

		releaseScout.open();
		await prompt;
		await waitFor(async () => {
			const after = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
			return after.commands[0]?.status === "stopped";
		});
		const after = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
		expect(after.commands[0]).not.toHaveProperty("interrupted");
		expect(after.commands[0]).not.toHaveProperty("ports");

		const manager = managers.get(p.sessionId);
		const usage = () =>
			manager
				?.getEntries()
				.flatMap((entry) =>
					entry.type === "usage" && entry.kind === "subagent"
						? [{ note: entry.note, input: entry.usage.input }]
						: [],
				) ?? [];
		const byNode = (note: string) =>
			usage()
				.filter((entry) => entry.note === note)
				.reduce((sum, entry) => sum + entry.input, 0);
		for (const node of [worker, scout]) {
			const total = childFileUsage(node.sessionId, readFileSync(node.record.sessionFile, "utf8"));
			expect(byNode(node.sessionId)).toBe(total?.usage.input ?? -1);
		}
		const workerFile = SessionManager.open(worker.record.sessionFile).getEntries();
		expect(workerFile.some((entry) => entry.type === "usage")).toBe(false);
		const recorded = usage().length;
		await reconcileSessionSubagentUsage(p.workspaceId, p.sessionId, () => manager?.getEntries());
		expect(usage()).toHaveLength(recorded);

		expect(
			readChildTranscript(p.workspaceId, p.sessionId, scout.sessionId).messages.some((message) =>
				JSON.stringify(message).includes("SCOUT_DONE"),
			),
		).toBe(true);
	} finally {
		releaseScout.open();
		await prompt.catch(() => {});
		listener.stop(true);
		await removeSession(p.sessionId);
	}
});

test("stopping a nested node stops only its subtree; stopping the worker stops its scout too", async () => {
	const p = await chat();
	const scoutRunning = gate();
	script({
		chat: [
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "worker", task: "Work.", run_in_background: true }),
			),
			fauxAssistantMessage("CHAT_WAITING"),
			fauxAssistantMessage("CHAT_SAW_RESULT"),
		],
		worker: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look again." })),
		],
		scout: [
			async (context, options, state, requestModel) => {
				scoutRunning.open();
				return heldUntil(new Promise(() => {}), "NEVER")(context, options, state, requestModel);
			},
			heldUntil(new Promise(() => {}), "NEVER"),
		],
	});
	await promptSession(p.sessionId, "Delegate.");
	try {
		await scoutRunning.opened;
		const service = delegationServiceFor(p.workspaceId);
		const worker = service.childrenOf(p.sessionId)[0];
		const firstScout = worker && service.childrenOf(worker.sessionId)[0];
		if (!worker || !firstScout) throw new Error("expected a worker and its scout");
		await stopSubagent(p.workspaceId, p.sessionId, firstScout.sessionId, p.cwd);
		await waitFor(() => firstScout.snapshot?.status === "aborted");
		expect(firstScout.snapshot?.details.abortReason).toBe("user");
		await waitFor(() => service.childrenOf(worker.sessionId).length === 2);
		const secondScout = service.childrenOf(worker.sessionId)[1];
		await waitFor(() => secondScout?.snapshot?.status === "running");
		expect(worker.snapshot?.status).toBe("running");
		await stopSubagent(p.workspaceId, p.sessionId, worker.sessionId, p.cwd);
		await waitFor(
			() => worker.snapshot?.status === "aborted" && secondScout?.snapshot?.status === "aborted",
		);
		expect(worker.snapshot?.details.abortReason).toBe("user");
		expect(secondScout?.snapshot?.details.abortReason).toBe("user");
		const resources = await getSessionResources(p.workspaceId, p.sessionId, p.cwd);
		expect(resources.subagents.filter((s) => s.spawnedBy === worker.sessionId)).toHaveLength(2);
		await expect(
			stopSubagent(p.workspaceId, "00000000-0000-7000-8000-000000000000", worker.sessionId, p.cwd),
		).rejects.toThrow();
	} finally {
		await removeSession(p.sessionId);
	}
});

test("closing a chat archives its nested runs as interrupted; restart notices skip nested rows", async () => {
	const p = await chat();
	const scoutRunning = gate();
	script({
		chat: [
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "worker", task: "Work.", run_in_background: true }),
			),
			fauxAssistantMessage("CHAT_WAITING"),
		],
		worker: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
		],
		scout: [
			async (context, options, state, requestModel) => {
				scoutRunning.open();
				return heldUntil(new Promise(() => {}), "NEVER")(context, options, state, requestModel);
			},
		],
	});
	await promptSession(p.sessionId, "Delegate.");
	await scoutRunning.opened;
	const service = delegationServiceFor(p.workspaceId);
	const worker = service.childrenOf(p.sessionId)[0];
	const scout = worker && service.childrenOf(worker.sessionId)[0];
	if (!worker || !scout) throw new Error("expected a worker and its scout");
	await removeSession(p.sessionId);
	const finished = finishedResources(p, "subagent", new Set());
	expect(finished).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				summary: expect.objectContaining({ childSessionId: worker.sessionId, interrupted: true }),
			}),
			expect.objectContaining({
				summary: expect.objectContaining({
					childSessionId: scout.sessionId,
					spawnedBy: worker.sessionId,
					interrupted: true,
				}),
			}),
		]),
	);

	recordResource(p, {
		kind: "command",
		summary: {
			id: "c0ffee00-0000-4000-8000-0000000000aa",
			sessionId: p.sessionId,
			ownerSessionId: worker.sessionId,
			name: "dev",
			command: "bun dev",
			status: "running",
			startedAt: 1,
		},
	});
	const commands = createBackgroundCommands({
		sessionId: p.sessionId,
		getContext: () => ({ cwd: p.cwd }),
	});
	const reported = interruptedSessionResources(p.workspaceId, p.sessionId, commands).map(
		(record) => (record.kind === "subagent" ? record.summary.childSessionId : record.summary.id),
	);
	expect(reported).toEqual([worker.sessionId]);
	await commands.dispose();
});

test("a grandchild's transcript is found through the on-disk lineage once the registry is gone", async () => {
	const p = await chat();
	script({
		chat: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "worker", task: "Work." })),
			fauxAssistantMessage("CHAT_DONE"),
		],
		worker: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
			fauxAssistantMessage("WORKER_DONE"),
		],
		scout: [fauxAssistantMessage("SCOUT_FROM_DISK")],
	});
	await promptSession(p.sessionId, "Delegate.");
	const service = delegationServiceFor(p.workspaceId);
	const worker = service.childrenOf(p.sessionId)[0];
	const scout = worker && service.childrenOf(worker.sessionId)[0];
	if (!worker || !scout) throw new Error("expected a worker and its scout");
	await service.disposeChildrenOf(p.sessionId);
	expect(service.findChild(scout.sessionId)).toBeUndefined();
	const transcript = readChildTranscript(p.workspaceId, p.sessionId, scout.sessionId);
	expect(JSON.stringify(transcript.messages)).toContain("SCOUT_FROM_DISK");
	expect(transcript.status).toBeUndefined();
	expect(() => readChildTranscript(p.workspaceId, worker.sessionId, scout.sessionId)).not.toThrow();
	await removeSession(p.sessionId);
});

test("with the host cap full a depth-2 spawn fails fast and the child does the step itself", async () => {
	setSubagentHostMaxConcurrent(1);
	const p = await chat();
	let workerSawRefusal = "";
	script({
		chat: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "worker", task: "Work." })),
			fauxAssistantMessage("CHAT_DONE"),
		],
		worker: [
			fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "scout", task: "Look." })),
			(context) => {
				workerSawRefusal = JSON.stringify(context.messages.at(-1));
				return fauxAssistantMessage("WORKER_DID_IT");
			},
		],
	});
	try {
		await promptSession(p.sessionId, "Delegate.");
		expect(workerSawRefusal).toContain(
			"Host subagent limit reached (1 running). Do this step yourself; do not retry.",
		);
		const command = await stopBackgroundCommand(p.workspaceId, p.sessionId, "missing", p.cwd).catch(
			(error: unknown) => error,
		);
		expect(command).toBeInstanceOf(Error);
	} finally {
		setSubagentHostMaxConcurrent(null);
		await removeSession(p.sessionId);
	}
});

test("a planner's one plan file lands in the worktree's plans folder, credited to the chat; a reviewer runs the checks", async () => {
	const p = await chat();
	writeFileSync(join(p.cwd, "check.sh"), "echo CHECKED_BY_REVIEWER\n");
	const credited: string[][] = [];
	setPlanWriteObserver((workspaceId, rootSessionId, path) =>
		credited.push([workspaceId, rootSessionId, path]),
	);
	setSubagentChecksResolver((workspaceId) =>
		workspaceId === p.workspaceId ? ["sh check.sh"] : [],
	);
	let plannerTools: string[] = [];
	let reviewerPrompt = "";
	try {
		script({
			chat: [
				fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "planner", task: "Plan." })),
				fauxAssistantMessage(fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review." })),
				fauxAssistantMessage("CHAT_DONE"),
			],
			planner: [
				(context) => {
					plannerTools = toolsOf(context);
					return fauxAssistantMessage(fauxToolCall("write_plan", { content: "# The plan" }));
				},
				fauxAssistantMessage("PLAN_WRITTEN"),
			],
			reviewer: [
				(context) => {
					reviewerPrompt = JSON.stringify(context.messages.filter((m) => m.role === "system"));
					return fauxAssistantMessage(fauxToolCall("bash", { command: "sh check.sh" }));
				},
				fauxAssistantMessage(fauxToolCall("bash", { command: "touch nope.txt" })),
				fauxAssistantMessage("REVIEWED"),
			],
		});
		await promptSession(p.sessionId, "Plan and review.");
		const children = delegationServiceFor(p.workspaceId).childrenOf(p.sessionId);
		const planner = children.find((child) => child.record.info.roleName === "planner");
		const reviewer = children.find((child) => child.record.info.roleName === "reviewer");
		if (!planner || !reviewer) throw new Error("expected a planner and a reviewer");
		const planFile = join(p.cwd, PLAN_DIR, `${planner.sessionId}.md`);
		expect(readFileSync(planFile, "utf8")).toBe("# The plan\n");
		expect(credited).toEqual([[p.workspaceId, p.sessionId, planFile]]);
		expect(plannerTools).toContain("write_plan");
		expect(plannerTools).not.toContain("clone_repo");
		expect(planner.record.info.profile).toMatchObject({ relation: "fork" });
		expect(reviewer.record.info.profile).toMatchObject({
			access: "verify",
			checks: ["sh check.sh"],
		});
		expect(reviewerPrompt).toContain("## Checks you may run");
		const transcript = JSON.stringify(
			readChildTranscript(p.workspaceId, p.sessionId, reviewer.sessionId).messages,
		);
		expect(transcript).toContain("CHECKED_BY_REVIEWER");
		expect(transcript).toContain("may only read and run the project's checks");
		expect(existsSync(join(p.cwd, "nope.txt"))).toBe(false);
	} finally {
		setPlanWriteObserver(null);
		setSubagentChecksResolver(null);
		await removeSession(p.sessionId);
	}
});
