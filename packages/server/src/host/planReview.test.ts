import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
	type ExtensionToolContext,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { ReviewFailedPayload, Workspace } from "@thinkrail/contracts";
import { isPlanReviewResult } from "@thinkrail/contracts";
import { type TodoPatch, type TodoStatus, TodoStore } from "pi-todos/core";
import {
	abortSession,
	clearQueueSession,
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	followUpSession,
	hasSession,
	promptSession,
	removeQueuedSession,
	removeSession,
	setRequestReviewHandler,
	setSessionManagerFactory,
	setSessionPublisher,
	toWireModel,
} from "../agent";
import { createRequestReviewTool } from "../agent/requestReviewTool";
import {
	initializeAnalytics,
	resetAnalyticsForTests,
	setAdditionalAnalyticsEnabled,
	shutdownAnalytics,
} from "../analytics";
import * as git from "../git";
import { saveWorkspaces } from "../persistence";
import * as reviews from "../reviews";
import { getReviewSnapshot } from "../reviews";
import { resetConfigCache, updateConfig } from "../settings";
import * as todos from "../todos";
import { AUTO_CYCLES_TERMINAL, todoReviewAutoCycles, todoReviewRecord } from "../todos";
import { getWorkspace } from "../workspaces";
import * as acknowledgements from "./ackSend";
import { handleRequest } from "./handlers";
import { recordHostSend } from "./hostSendAnalytics.fixture";
import { itemReviewActive } from "./planReviewQueue";
import {
	installRequestReviewSeam,
	itemTitleOf,
	maybeAutoReReview,
	type ReviewRunner,
	setReviewFailedPublisher,
	startPlanReview,
} from "./requestReview";
import * as reviewLock from "./reviewLock";
import { withReviewLock } from "./reviewLock";
import { runObservation } from "./runAnalytics";
import { claimItemFix, isItemUnderActiveReview, releaseItemFix } from "./todoReview";

const TEST_KEY = "phc_test";

let dataDir: string;
let worktree: string;
const WS = "ws-planreview";
const original = "const a = 1;\nconst b = 2;\n";
const writeLive = (text: string) => writeFileSync(join(worktree, "a.ts"), text);

function modelDef(id: string) {
	return {
		id,
		name: id,
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4096,
	};
}

const faux = createFauxCore({
	provider: "faux-worker",
	api: "faux-worker",
	models: [modelDef("faux-worker-model")],
	tokensPerSecond: 2000,
});

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "trpi-planreview-agentdir-"));
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("faux-worker", {
		api: faux.api,
		baseUrl: "http://faux-worker.local",
		apiKey: "faux",
		streamSimple: faux.streamSimple,
		models: [{ ...modelDef("faux-worker-model"), api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory(() => SessionManager.inMemory());
	setSessionPublisher(() => {});
});

afterAll(() => {
	disposeAllSessions();
	setRequestReviewHandler(null);
	setSessionPublisher(() => {});
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	configurePiRuntime(null);
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
});

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "planreview-data-"));
	worktree = mkdtempSync(join(tmpdir(), "planreview-wt-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	resetConfigCache();
	// Auto-fix is off by default; these tests exercise the auto-fix-on delivery path unless a case
	// overrides it back to false explicitly.
	updateConfig({ reviewAutoFix: true });
	writeLive(original);
	saveWorkspaces([
		{
			id: WS,
			projectId: "p1",
			name: "w",
			branch: "main",
			baseBranch: "main",
			worktreePath: worktree,
			createdAt: 0,
		} as Workspace,
	]);
});

afterEach(() => {
	setSessionPublisher(() => {});
	setReviewFailedPublisher(() => {});
	delete process.env.THINKRAIL_DATA_DIR;
	resetConfigCache();
	rmSync(dataDir, { recursive: true, force: true });
	rmSync(worktree, { recursive: true, force: true });
});

function sh(cwd: string, ...args: string[]): void {
	const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" });
	if (!r.success) throw new Error(`git ${args.join(" ")} failed`);
}

const verdictRunner =
	(finalText: string, onRun?: () => void): ReviewRunner =>
	async () => {
		onRun?.();
		return { childSessionId: "child", status: "completed" as const, finalText };
	};

const approve = '```json\n{ "verdict": "approve", "findings": [] }\n```';
const requestChanges = [
	"```json",
	'{ "verdict": "request_changes", "summary": "off-by-one",',
	'  "findings": [ { "id": "f1", "path": "a.ts", "startLine": 1, "body": "loop bound is wrong" } ] }',
	"```",
].join("\n");

/** A real (faux-model) worker chat: the fix message can only land on a session that actually exists. */
async function workerSession(): Promise<string> {
	const created = await createSession({
		cwd: worktree,
		workspaceId: WS,
		model: toWireModel(faux.getModel()),
		modelOptional: true,
	});
	return created.sessionId;
}

function committedItem(sessionId: string, title = "step"): string {
	return new TodoStore(worktree, sessionId).add({
		title,
		artifacts: [{ kind: "commit", sha: "sha1", label: "a" }],
	}).id;
}

async function settle(sessionId: string, itemId: string): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (itemReviewActive(sessionId, itemId)) {
		if (Date.now() > deadline) throw new Error("plan review never settled");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test("an approve verdict settles the step as reviewed by the agent", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);

	expect(getWorkspace(WS).lastActiveAt).toBeUndefined();
	expect(startPlanReview(WS, sessionId, id, verdictRunner(approve))).toBe(true);
	expect(getWorkspace(WS).lastActiveAt ?? 0).toBeGreaterThan(0);
	await settle(sessionId, id);

	const record = todoReviewRecord({ workspaceId: WS, sessionId, id });
	expect(record?.state).toBe("reviewed");
	expect(record?.reviewedBy).toBe("agent");
});

test("request_changes with auto-fix on files the findings AND delivers the fix to the worker chat", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);

	const ref = { workspaceId: WS, sessionId, id };
	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	// One cycle spent, not two: the worker was actually asked to fix, so the item is mid-auto-cycle.
	expect(todoReviewAutoCycles(ref)).toBe(1);
	const comments = (await getReviewSnapshot(WS)).comments.filter(
		(c) => c.origin?.todoId === id && c.author === "agent",
	);
	expect(comments).toHaveLength(1);
	// `sent` is the delivery proof: a rejected send rolls the finding back to `draft`.
	expect(comments[0]?.status).toBe("sent");
	expect(comments[0]?.body).toContain("loop bound is wrong");
});

test.each(["manual", "automatic"])(
	"a queued %s fix counts each finding once across drain and message_start",
	async (sender) => {
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const ref = { workspaceId: WS, sessionId, id };
		if (sender === "manual") {
			updateConfig({ reviewAutoFix: false });
			startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
			await settle(sessionId, id);
			todos.dropTodoReviewVerdict(ref);
		}
		const finish = recordHostSend(true);
		const running = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		faux.setResponses([
			async () => {
				running.resolve();
				await release.promise;
				return fauxAssistantMessage("first");
			},
			fauxAssistantMessage("second"),
		]);
		const turn = promptSession(sessionId, "start");
		try {
			await running.promise;
			if (sender === "manual")
				await handleRequest(
					"todo.requestFix",
					{ ...ref, feedback: "please fix" },
					{ clientKey: "test" },
				);
			else startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
			await settle(sessionId, id);
			while (isItemUnderActiveReview(sessionId, id)) await Bun.sleep(2);
			expect((await getReviewSnapshot(WS)).comments[0]?.status).toBe("sent");
		} finally {
			release.resolve();
			await turn;
			expect((await finish()).sent).toBe(1);
		}
	},
);

test.each(["clear", "clear during grace", "remove", "staged", "approved"])(
	"idle %s unwinds two queued fixes without resurrecting superseded feedback",
	async (scenario) => {
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const ref = { workspaceId: WS, sessionId, id };
		const running = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		faux.setResponses([
			async () => {
				running.resolve();
				await release.promise;
				return fauxAssistantMessage("first");
			},
		]);
		const turn = promptSession(sessionId, "start");
		try {
			await running.promise;
			for (const feedback of ["first fix", "second fix"]) {
				await handleRequest("todo.requestFix", { ...ref, feedback }, { clientKey: "test" });
				while (isItemUnderActiveReview(sessionId, id)) await Bun.sleep(2);
			}
			await followUpSession(sessionId, "unrelated");
			const interrupted = abortSession(sessionId);
			release.resolve();
			await Promise.all([turn, interrupted]);
			expect(todoReviewRecord(ref)?.feedback).toBe("second fix");
			if (scenario === "approved") todos.approveTodoReview(ref, "agent");
			const duringGrace = scenario === "staged" || scenario === "clear during grace";
			if (!duringGrace) await Bun.sleep(2100);
			if (scenario === "clear" || scenario === "clear during grace" || scenario === "approved")
				expect(clearQueueSession(sessionId).followUp).toEqual([{ text: "unrelated" }]);
			else
				expect((await removeQueuedSession(sessionId, "followUp", 0)).removed?.text).toBe(
					"unrelated",
				);
			if (duringGrace) {
				expect(todoReviewRecord(ref)?.feedback).toBe("second fix");
				const deadline = Date.now() + 3500;
				while (todoReviewRecord(ref)?.feedback === "second fix" && Date.now() < deadline)
					await Bun.sleep(10);
			}
			if (scenario === "approved") expect(todoReviewRecord(ref)?.state).toBe("reviewed");
			else expect(todoReviewRecord(ref)).toBeUndefined();
		} finally {
			release.resolve();
			await turn;
			await abortSession(sessionId, true);
		}
	},
	10000,
);

test.each(["stable", "pre-grant", "regrant"])(
	"automatic fix retains submission consent through Interrupt: %s",
	async (scenario) => {
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const finish = recordHostSend(scenario !== "pre-grant");
		setSessionPublisher(({ sessionId, event }) => runObservation.observe(sessionId, event));
		const parked = Promise.withResolvers<void>();
		const ack = acknowledgements.ackSend;
		const spy = spyOn(acknowledgements, "ackSend").mockImplementation((run) => {
			parked.resolve();
			return ack(run);
		});
		try {
			await abortSession(sessionId);
			startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
			await parked.promise;
			if (scenario === "regrant") setAdditionalAnalyticsEnabled(false);
			setAdditionalAnalyticsEnabled(true);
			await settle(sessionId, id);
			expect((await getReviewSnapshot(WS)).comments[0]?.status).toBe("sent");
		} finally {
			spy.mockRestore();
			setSessionPublisher(() => {});
			const { origins, sent } = await finish();
			expect(origins).toEqual(scenario === "stable" ? ["internal", "internal"] : []);
			expect(sent).toBe(scenario === "stable" ? 1 : 0);
		}
	},
	15000,
);

test.each([
	["manual", "early"],
	["manual", "late"],
	["manual", "two requests"],
	["manual", "two requests then approval"],
	["automatic", "early"],
	["automatic", "late"],
	["automatic", "approved"],
	["automatic", "path delta"],
	["automatic", "new round"],
] as const)("Stop compensates a parked %s review fix: %s", async (sender, timing) => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	if (sender === "manual") {
		updateConfig({ reviewAutoFix: false });
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
		todos.dropTodoReviewVerdict(ref);
	}
	await abortSession(sessionId);
	const finish = recordHostSend(true);
	const ack = acknowledgements.ackSend;
	const sending = Promise.withResolvers<void>();
	const spy = spyOn(acknowledgements, "ackSend").mockImplementation((run) => {
		sending.resolve();
		return ack(run, timing === "early" ? 1000 : 1);
	});
	try {
		if (sender === "manual")
			await handleRequest(
				"todo.requestFix",
				{ ...ref, feedback: "please fix" },
				{ clientKey: "test" },
			);
		else startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await sending.promise;
		if (timing !== "early") while (isItemUnderActiveReview(sessionId, id)) await Bun.sleep(2);
		expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
		expect((await getReviewSnapshot(WS)).comments[0]?.status).toBe("sent");
		if (timing === "two requests" || timing === "two requests then approval") {
			await handleRequest(
				"todo.requestFix",
				{ ...ref, feedback: "second request" },
				{ clientKey: "test" },
			);
			while (isItemUnderActiveReview(sessionId, id)) await Bun.sleep(2);
			expect(todoReviewRecord(ref)?.feedback).toBe("second request");
		}
		const approved = timing === "approved" || timing === "two requests then approval";
		if (approved) todos.approveTodoReview(ref, "agent");
		if (timing === "path delta") todos.dropTodoReviewVerdict(ref);
		if (timing === "new round")
			todos.recordAgentChangesRequested({ ...ref, autoCycles: 1, note: "replacement" });
		await abortSession(sessionId, true);
		while (isItemUnderActiveReview(sessionId, id)) await Bun.sleep(2);
		if (approved) {
			expect(todoReviewRecord(ref)?.state).toBe("reviewed");
			expect(todoReviewAutoCycles(ref)).toBeUndefined();
		} else if (sender === "manual") expect(todoReviewRecord(ref)).toBeUndefined();
		else if (timing === "new round") {
			expect(todoReviewRecord(ref)?.feedback).toBe("replacement");
			expect(todoReviewAutoCycles(ref)).toBe(1);
		} else {
			if (timing === "path delta") expect(todoReviewRecord(ref)).toBeUndefined();
			else expect(todoReviewRecord(ref)?.feedback).toBe("off-by-one");
			expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
		}
		expect((await getReviewSnapshot(WS)).comments[0]?.status).toBe("draft");
	} finally {
		spy.mockRestore();
		await abortSession(sessionId, true);
		expect((await finish()).sent).toBe(0);
	}
});

test("a verdict's summary and reading order land on the workspace review as its guide", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const guided = [
		"```json",
		'{ "verdict": "approve", "summary": "Small and coherent.",',
		'  "readingOrder": [ { "path": "a.ts", "why": "the only change" } ], "findings": [] }',
		"```",
	].join("\n");

	startPlanReview(WS, sessionId, id, verdictRunner(guided));
	await settle(sessionId, id);

	const guide = (await getReviewSnapshot(WS)).review.guide;
	expect(guide).toMatchObject({
		summary: "Small and coherent.",
		readingOrder: [{ path: "a.ts", why: "the only change" }],
		verdict: "approve",
		todoId: id,
		sessionId,
	});
	expect(typeof guide?.reviewedSha).toBe("string");

	// the next verdict replaces the guide even when it carries no narrative of its own
	const second = committedItem(sessionId, "second step");
	startPlanReview(WS, sessionId, second, verdictRunner(requestChanges));
	await settle(sessionId, second);
	expect((await getReviewSnapshot(WS)).review.guide).toMatchObject({
		summary: "off-by-one",
		readingOrder: [],
		verdict: "request_changes",
		todoId: second,
	});
	const third = committedItem(sessionId, "third step");
	startPlanReview(WS, sessionId, third, verdictRunner(approve));
	await settle(sessionId, third);
	expect((await getReviewSnapshot(WS)).review.guide).toMatchObject({
		summary: "",
		readingOrder: [],
		verdict: "approve",
		todoId: third,
	});

	// a reading order past the cap, or with a malformed step, is not a verdict at all
	const tooLong = `{ "verdict": "approve", "findings": [], "readingOrder": ${JSON.stringify(
		Array.from({ length: 13 }, (_, index) => ({ path: `f${index}.ts`, why: "x" })),
	)} }`;
	expect(isPlanReviewResult({ ...JSON.parse(tooLong), itemId: id, itemTitle: "step" })).toBe(false);
	expect(
		isPlanReviewResult({
			itemId: id,
			itemTitle: "step",
			verdict: "approve",
			findings: [],
			readingOrder: [{ path: "a.ts" }],
		}),
	).toBe(false);
});

function observeLockQueue(realLock: typeof withReviewLock, queued: () => void) {
	return spyOn(reviewLock, "withReviewLock").mockImplementation(
		<T>(key: string, operation: () => Promise<T>): Promise<T> => {
			const result = realLock(key, operation);
			queued();
			return result;
		},
	);
}

test.each(["button", "tool", "auto-fix-off"] as const)(
	"%s verdict keeps its guide and findings together across queued Clears",
	async (path) => {
		if (path === "auto-fix-off") updateConfig({ reviewAutoFix: false });
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const gate = Promise.withResolvers<void>();
		const queued = Promise.withResolvers<void>();
		const realLock = withReviewLock;
		const held = realLock(WS, () => gate.promise);
		const firstClear = realLock(WS, () => reviews.clearReview(WS));
		const lockSpy = observeLockQueue(realLock, queued.resolve);
		let reviewed: Promise<unknown> = Promise.resolve();
		try {
			if (path === "tool") {
				installRequestReviewSeam(verdictRunner(requestChanges));
				reviewed = requestAsWorker(sessionId, id);
			} else {
				startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
			}
			await queued.promise;
			const lastClear = realLock(WS, async () => {
				const snapshot = await getReviewSnapshot(WS);
				await reviews.clearReview(WS);
				return snapshot;
			});
			gate.resolve();
			await Promise.all([held, firstClear, reviewed]);
			const cleared = await lastClear;
			await settle(sessionId, id);

			expect(cleared.comments).toHaveLength(1);
			expect(cleared.review.guide).toMatchObject({
				verdict: "request_changes",
				summary: "off-by-one",
				todoId: id,
			});
			const current = await getReviewSnapshot(WS);
			expect(current.comments).toEqual([]);
			expect(current.review.guide).toBeUndefined();
		} finally {
			gate.resolve();
			lockSpy.mockRestore();
			await Promise.all([held, firstClear, reviewed]);
			await settle(sessionId, id);
		}
	},
);

test("an approve whose record fails does not publish a successful guide", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const spy = spyOn(todos, "approveTodoReview").mockImplementation(() => {
		throw new Error("sidecar rename failed");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(approve));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}
	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })).toBeUndefined();
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("request_changes with auto-fix OFF files the findings but sends nothing — the user decides", async () => {
	updateConfig({ reviewAutoFix: false });
	const sessionId = await workerSession();
	const id = committedItem(sessionId);

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);

	const ref = { workspaceId: WS, sessionId, id };
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
	const comments = (await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id);
	expect(comments[0]?.status).toBe("draft");
});

test("request_changes past the configured rounds is terminal — the round cap stops the fix loop", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	for (const round of [1, 2, 3]) {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
		expect(todoReviewAutoCycles(ref)).toBe(round);
	}

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);

	// Terminal stays terminal even when the limit is raised later: the human owns the step now.
	updateConfig({ reviewAutoFixRounds: 10 });
	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
});

test("a one-round limit makes the first re-review's request_changes terminal", async () => {
	updateConfig({ reviewAutoFixRounds: 1 });
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(1);

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
});

function requestAsWorker(sessionId: string, itemId: string, signal?: AbortSignal) {
	const ctx = {
		sessionManager: { getSessionId: () => sessionId, getLeafEntry: () => undefined },
	} as unknown as ExtensionToolContext;
	return createRequestReviewTool().execute("tc", { itemId }, signal, undefined, ctx);
}

const livePath = { kind: "change" as const, path: "a.ts" };
const commits = (...shas: string[]) => shas.map((sha) => ({ kind: "commit" as const, sha }));
const client = { clientKey: "test" };
const comments = async () => (await getReviewSnapshot(WS)).comments;
const respond = (text = approve) => faux.setResponses([fauxAssistantMessage(text)]);

function reviewer(answer: string | ((attempt: number) => string | Promise<string>) = approve) {
	const prompts: string[] = [];
	const run: ReviewRunner = async (_, __, prompt) => {
		prompts.push(prompt);
		const finalText = typeof answer === "string" ? answer : await answer(prompts.length);
		return { childSessionId: "child", status: "completed", finalText };
	};
	return Object.assign(run, { prompts });
}

function heldReviewer(onRun?: (attempt: number) => string) {
	const gate = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const runner = reviewer(async (attempt) => {
		started.resolve();
		await gate.promise;
		return onRun?.(attempt) ?? approve;
	});
	return { runner, started: started.promise, release: gate.resolve };
}

function approving(onFirst: () => unknown) {
	return reviewer(async (attempt) => {
		if (attempt === 1) await onFirst();
		return approve;
	});
}

type Step = Awaited<ReturnType<typeof step>>;

async function step(artifacts: TodoPatch["artifacts"] = commits("sha1")) {
	const sessionId = await workerSession();
	const store = new TodoStore(worktree, sessionId);
	const { id } = store.add({ title: "step", artifacts });
	const ref = { workspaceId: WS, sessionId, id };
	const update = (patch: TodoPatch) => store.update(id, patch);
	const reconcile = () => todos.maybeAttachChangeArtifacts(WS, sessionId);
	const transition = (status: TodoStatus, target = id) => {
		store.update(target, { status });
		return reconcile();
	};
	const request = (signal?: AbortSignal) => requestAsWorker(sessionId, id, signal);
	const schedule = (runner: ReviewRunner, ids?: string[]) =>
		maybeAutoReReview(WS, sessionId, runner, ids);
	const wait = () => settle(sessionId, id);
	return {
		id,
		sessionId,
		store,
		ref,
		update,
		reconcile,
		transition,
		request,
		schedule,
		wait,
		async edit(text: string) {
			await transition("in_progress");
			writeLive(text);
		},
		done(verification?: string) {
			update({ status: "done", ...(verification && { verification }) });
			return reconcile();
		},
		wire: (status: TodoStatus) => handleRequest("todo.update", { ...ref, status }, client),
		start: (runner: ReviewRunner, automatic = false) =>
			startPlanReview(WS, sessionId, id, runner, automatic),
		async auto(runner: ReviewRunner, ids?: string[]) {
			await schedule(runner, ids);
			await wait();
		},
		async finding() {
			installRequestReviewSeam(verdictRunner(requestChanges));
			const { details } = await request();
			if (!isPlanReviewResult(details) || !details.findings[0]) throw new Error("missing finding");
			return details.findings[0].id;
		},
		resolve: (finding: string) => reviews.resolveCommentFromAgent(sessionId, finding),
		record: () => todoReviewRecord(ref),
		cycles: () => todoReviewAutoCycles(ref),
		meta: () => todos.readReviewMeta(worktree, sessionId),
		active: () => itemReviewActive(sessionId, id),
		alreadyReviewed: () => todos.alreadyAutoReReviewed(ref),
	};
}

type ReviewEntry = "button" | "automatic" | "tool" | "host-flagged";

async function runReview(s: Step, kind: ReviewEntry, runner: ReviewRunner) {
	if (kind === "automatic") await s.schedule(runner);
	else if (kind === "tool") {
		installRequestReviewSeam(runner);
		expect((await s.request()).details).toEqual({ reviewStatus: "pending" });
	} else s.start(runner, kind === "host-flagged");
	await s.wait();
}

async function liveStep(previousRound = false) {
	sh(worktree, "init", "-b", "main");
	const s = await step([livePath]);
	s.update({ status: "done" });
	if (previousRound)
		todos.recordAgentChangesRequested({ ...s.ref, autoCycles: 1, autoReReviewed: true });
	return s;
}

test.each(["host", "tool"])("one follow-up after a tool fix, %s claims first", async (first) => {
	const s = await step();
	s.update({ status: "done" });
	const finding = await s.finding();
	s.update({ status: "in_progress" });
	writeLive("const a = 2;\nconst b = 2;\n");
	s.update({ artifacts: commits("sha1", "sha2") });
	s.resolve(finding);
	const { runner, started, release } = heldReviewer();
	installRequestReviewSeam(runner);
	await s.schedule(runner);
	expect(s.active()).toBe(false);
	s.update({ status: "done" });
	const owner = first === "tool" ? s.request() : undefined;
	await s.schedule(runner);
	try {
		await started;
		for (let i = 0; i < 2; i++) {
			const redundant = await s.request();
			expect(redundant.details).toEqual({ reviewStatus: "pending" });
			expect(redundant.content[0]).toMatchObject({
				text: expect.stringMatching(/wait.*do not retry.*not approval/i),
			});
			expect(s.active()).toBe(true);
			expect(s.cycles()).toBe(1);
		}
		expect(runner.prompts[0]).toContain("sha2");
		expect(runner.prompts[0]).toContain("loop bound is wrong");
	} finally {
		release();
		await owner;
		await s.wait();
	}
	expect(s.record()?.state).toBe("reviewed");
	using publish = spyOn(reviews, "publishReview");
	expect((await s.request()).details).toEqual({ reviewStatus: "completed" });
	expect(publish).not.toHaveBeenCalled();
	expect(runner.prompts).toHaveLength(1);
	expect(await comments()).toHaveLength(1);
	s.update({ artifacts: commits("sha1", "sha2", "sha3") });
	await s.request();
	expect(publish).toHaveBeenCalled();
	expect(runner.prompts).toHaveLength(2);
});

test.each(["done", "reopened for verification", "paused", "paused and reverted"])(
	"a fix before delivery acknowledgement gets one follow-up (%s)",
	async (state) => {
		sh(worktree, "init", "-b", "main");
		const s = await step();
		const paused = state.startsWith("paused");
		const gate = Promise.withResolvers<void>();
		const sending = Promise.withResolvers<void>();
		const spy = spyOn(acknowledgements, "ackSend").mockImplementation(async (run) => {
			await run;
			sending.resolve();
			await gate.promise;
		});
		const followUp = reviewer();
		try {
			s.start(verdictRunner(requestChanges));
			await sending.promise;
			s.update({ status: "done", artifacts: commits("sha1", "sha2") });
			await s.schedule(followUp);
			await s.schedule(followUp);
			if (state !== "done") await s.transition(paused ? "pending" : "in_progress");
			expect(followUp.prompts).toHaveLength(0);
		} finally {
			gate.resolve();
			spy.mockRestore();
			await s.wait();
		}
		if (state !== "done") {
			expect(followUp.prompts).toHaveLength(0);
			if (paused) {
				expect(s.meta().replacements).toEqual([]);
				s.update({ summary: "still paused" });
				expect(await s.reconcile()).toEqual([]);
			}
			if (state === "paused and reverted") s.update({ artifacts: commits("sha1") });
			const ids = await s.done();
			expect(ids).toEqual([s.id]);
			await s.auto(followUp, ids);
			expect(await s.reconcile()).toEqual([]);
		}
		expect(followUp.prompts).toHaveLength(state === "paused and reverted" ? 0 : 1);
		expect(s.record()?.state).toBe("changes_requested");
	},
);

test("Clear preserves delivered findings for re-review without blocking approval", async () => {
	const s = await step();
	await s.finding();
	await reviews.clearReview(WS);
	const runner = reviewer();
	installRequestReviewSeam(runner);
	await s.request();
	expect(runner.prompts[0]).toContain("loop bound is wrong");
	expect(s.record()?.state).toBe("reviewed");
	expect(await comments()).toHaveLength(0);
});

test("reconciliation detects a fix to the same dirty path but not an unchanged reopen", async () => {
	const s = await liveStep();
	await runReview(s, "host-flagged", reviewer(requestChanges));
	await s.transition("in_progress");
	await s.done();
	expect(s.alreadyReviewed()).toBe(true);
	await s.edit("const a = 2;\nconst b = 2;\n");
	await s.done();
	expect(s.alreadyReviewed()).toBe(false);
	const runner = reviewer();
	await s.auto(runner);
	expect(runner.prompts).toHaveLength(1);
});

test("a blocked path-only re-review can be retried after resolving the finding", async () => {
	const s = await step();
	const finding = await s.finding();
	s.update({ status: "done", artifacts: [livePath] });
	todos.dropTodoReviewVerdict(s.ref);
	const runner = reviewer();
	await s.auto(runner);
	expect(runner.prompts).toHaveLength(1);
	expect(s.record()).toBeUndefined();
	s.resolve(finding);
	installRequestReviewSeam(runner);
	expect((await s.request()).details).toMatchObject({ verdict: "approve" });
	expect(runner.prompts).toHaveLength(2);
});

test("auto re-review follows a later round's fix but never a terminal step", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	const fixLands = (sha: string) =>
		new TodoStore(worktree, sessionId).update(id, {
			status: "done",
			artifacts: [
				{ kind: "commit", sha: "sha1", label: "a" },
				{ kind: "commit", sha, label: "fix" },
			],
		});

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	fixLands("sha2");
	await maybeAutoReReview(WS, sessionId, verdictRunner(requestChanges));
	await settle(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(2);
	installRequestReviewSeam(verdictRunner(requestChanges));
	expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "completed" });
	expect(todoReviewAutoCycles(ref)).toBe(2);
	expect((await getReviewSnapshot(WS)).comments).toHaveLength(2);

	fixLands("sha3");
	let reReviewed = false;
	updateConfig({ reviewAutoFix: false });
	await maybeAutoReReview(
		WS,
		sessionId,
		verdictRunner(requestChanges, () => {
			reReviewed = true;
		}),
	);
	await settle(sessionId, id);
	expect(reReviewed).toBe(true);
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);

	fixLands("sha4");
	reReviewed = false;
	await maybeAutoReReview(
		WS,
		sessionId,
		verdictRunner(approve, () => {
			reReviewed = true;
		}),
	);
	await settle(sessionId, id);
	expect(reReviewed).toBe(false);
});

test("reviews of one plan run one at a time, and a step already under review is rejected", async () => {
	const sessionId = await workerSession();
	const first = committedItem(sessionId, "one");
	const second = committedItem(sessionId, "two");

	let running = 0;
	let overlapped = false;
	const serialRunner: ReviewRunner = async () => {
		running += 1;
		if (running > 1) overlapped = true;
		await new Promise((resolve) => setTimeout(resolve, 30));
		running -= 1;
		return { childSessionId: "child", status: "completed" as const, finalText: approve };
	};

	expect(startPlanReview(WS, sessionId, first, serialRunner)).toBe(true);
	expect(startPlanReview(WS, sessionId, second, serialRunner)).toBe(true);
	expect(startPlanReview(WS, sessionId, first, serialRunner)).toBe(false);

	await settle(sessionId, first);
	await settle(sessionId, second);
	expect(overlapped).toBe(false);
});

test("a subagent that returns no parsable verdict clears the reviewing mark instead of stranding it", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);

	startPlanReview(WS, sessionId, id, verdictRunner("I could not decide."));
	await settle(sessionId, id);

	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
});

test("a fix the worker never accepted ends the automatic rounds instead of stranding the step", async () => {
	// No session exists for this id, so the structured fix send rejects before the worker's turn.
	const sessionId = "sess-detached";
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);

	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	// Terminal, not mid-cycle: nothing asked the worker to change anything, so no fresh delta will ever
	// reach maybeAutoReReview — recording cycle 1 here would strand the step forever.
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
	// The findings are back to draft, so a later manual Ask-to-fix still carries them.
	const comments = (await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id);
	expect(comments).toHaveLength(1);
	expect(comments[0]?.status).toBe("draft");
	expect(isItemUnderActiveReview(sessionId, id)).toBe(false);
});

test("a fix landing during another step's review is re-reviewed, not dropped", async () => {
	const sessionId = await workerSession();
	const a = committedItem(sessionId, "A");
	const b = committedItem(sessionId, "B");
	const refA = { workspaceId: WS, sessionId, id: a };

	// Round 1 on A: request_changes with auto-fix on → changes_requested, autoCycles 1, finding sent.
	startPlanReview(WS, sessionId, a, verdictRunner(requestChanges));
	await settle(sessionId, a);
	expect(todoReviewAutoCycles(refA)).toBe(1);

	// The worker "fixes" A: a fresh commit lands (unreviewed delta) and A is marked done.
	new TodoStore(worktree, sessionId).update(a, {
		status: "done",
		artifacts: [
			{ kind: "commit", sha: "sha1", label: "a" },
			{ kind: "commit", sha: "sha2", label: "fix" },
		],
	});

	// A slow review of B occupies the plan's serial chain.
	let releaseB!: () => void;
	const bGate = new Promise<void>((resolve) => {
		releaseB = resolve;
	});
	const slowRunner: ReviewRunner = async () => {
		await bGate;
		return { childSessionId: "child", status: "completed" as const, finalText: approve };
	};
	expect(startPlanReview(WS, sessionId, b, slowRunner)).toBe(true);

	// The fix's tool-end fires while B is mid-review — A must be enqueued onto the busy chain, not dropped.
	let reviewedA = false;
	const runner = verdictRunner(approve, () => {
		reviewedA = true;
	});
	installRequestReviewSeam(runner);
	await maybeAutoReReview(WS, sessionId, runner);
	try {
		expect((await requestAsWorker(sessionId, a)).details).toEqual({ reviewStatus: "pending" });
		expect(itemReviewActive(sessionId, a)).toBe(true);
		expect(reviewedA).toBe(false);
	} finally {
		releaseB();
	}
	await settle(sessionId, b);
	await settle(sessionId, a);
	expect(reviewedA).toBe(true);
});

test("a tool request_review queues behind a button review of another step on the same plan", async () => {
	const sessionId = await workerSession();
	const first = committedItem(sessionId, "one");
	const second = committedItem(sessionId, "two");

	let running = 0;
	let overlapped = false;
	const serialRunner: ReviewRunner = async () => {
		running += 1;
		if (running > 1) overlapped = true;
		await new Promise((resolve) => setTimeout(resolve, 30));
		running -= 1;
		return { childSessionId: "child", status: "completed" as const, finalText: approve };
	};

	installRequestReviewSeam(serialRunner);

	// Button review on `first` and the worker's request_review tool on `second`, kicked off together:
	// without the shared plan chain both hidden children would stream at once.
	expect(startPlanReview(WS, sessionId, first, serialRunner)).toBe(true);
	await requestAsWorker(sessionId, second);
	await settle(sessionId, first);
	await settle(sessionId, second);

	expect(overlapped).toBe(false);
});

test("a fix whose preparation fails ends the automatic rounds instead of stranding the step", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// The reviewer requests changes and the fix reaches delivery, but building the send package throws
	// (a disk/render fault) BEFORE the send — the failure must not escape as a throw and strand cycle 1.
	const spy = spyOn(reviews, "buildSendPackage").mockImplementation(async () => {
		throw new Error("package render failed");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}

	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	// Terminal, not mid-cycle: no fix reached the worker, so nothing will ever produce the delta
	// maybeAutoReReview waits for — recording cycle 1 here would strand the step forever.
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
	// A marked finding was rolled back to draft (here none had been marked yet, but the invariant holds).
	const comments = (await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id);
	expect(comments).toHaveLength(1);
	expect(comments[0]?.status).toBe("draft");
	expect(isItemUnderActiveReview(sessionId, id)).toBe(false);
});

test("a finding whose store write fails cancels the review instead of spending the cycle", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// The reviewer requests changes, but persisting the finding throws (the review store is unwritable).
	// A persistence failure must not be swallowed as a bad anchor: no finding, no consumed cycle, no
	// stranded step — the review is cancelled so the reviewing mark clears.
	const spy = spyOn(reviews, "addComment").mockImplementation(async () => {
		throw new Error("review store unwritable");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}

	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBeUndefined();
	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
});

test("a re-review approve does NOT settle the step while an earlier finding is still open", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// Round 1: a finding is filed and delivered to the worker (status `sent`).
	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
	await settle(sessionId, id);
	const sent = (await getReviewSnapshot(WS)).comments.find((c) => c.origin?.todoId === id);
	expect(sent?.status).toBe("sent");

	// Round 2: the worker changed the code but never resolved the finding, and the reviewer approves.
	startPlanReview(WS, sessionId, id, verdictRunner(approve));
	await settle(sessionId, id);

	// The plan must not read ready-to-ship over a finding the Review panel still shows as open.
	expect(todoReviewRecord(ref)?.state).not.toBe("reviewed");
	expect((await getReviewSnapshot(WS)).review.guide?.verdict).toBe("request_changes");
	expect((await getReviewSnapshot(WS)).comments.find((c) => c.id === sent?.id)?.status).toBe(
		"sent",
	);
	// The spinner is cleared either way — an unsettled approve is not an in-flight review.
	expect(itemReviewActive(sessionId, id)).toBe(false);

	// Worker resolutions can land while the approval holds the lock and drains reconciliation.
	const queued = Promise.withResolvers<void>();
	const held = withReviewLock(WS, () => queued.promise);
	using lock = observeLockQueue(withReviewLock, queued.resolve);
	startPlanReview(WS, sessionId, id, verdictRunner(approve));
	await queued.promise;
	using drain = spyOn(todos, "settleChangeArtifacts").mockImplementationOnce(async () => {
		reviews.resolveCommentFromAgent(sessionId, sent?.id ?? "");
	});
	await held;
	await settle(sessionId, id);
	expect(lock.mock.invocationCallOrder[0]).toBeLessThan(drain.mock.invocationCallOrder[0] ?? 0);
	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
});

test("integration: a real reviewer child requests changes, the fix resolves, and re-review approves", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId, "real-child step");
	const ref = { workspaceId: WS, sessionId, id };
	// Round 1: the REAL delegated reviewer (default runner → runReviewSubagent, faux model) requests changes.
	faux.setResponses([fauxAssistantMessage(requestChanges)]);
	expect(startPlanReview(WS, sessionId, id)).toBe(true);
	await settle(sessionId, id);

	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	const finding = (await getReviewSnapshot(WS)).comments.find((c) => c.origin?.todoId === id);
	expect(finding?.status).toBe("sent");
	expect(finding?.sessionId).toBe(sessionId);
	expect(finding?.body).toContain("loop bound is wrong");

	// The worker resolves the delivered finding by its canonical id.
	reviews.resolveCommentFromAgent(sessionId, finding?.id ?? "");

	// Round 2: the real reviewer approves; with the finding resolved, the step settles reviewed.
	faux.setResponses([fauxAssistantMessage(approve)]);
	expect(startPlanReview(WS, sessionId, id)).toBe(true);
	await settle(sessionId, id);

	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	expect(todoReviewRecord(ref)?.reviewedBy).toBe("agent");
});

test("a post-ack review failure publishes an actionable UI error, not just a warning", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId, "flaky step");
	const failures: ReviewFailedPayload[] = [];
	setReviewFailedPublisher((p) => failures.push(p));
	try {
		startPlanReview(WS, sessionId, id, verdictRunner("no parsable verdict here"));
		await settle(sessionId, id);
	} finally {
		setReviewFailedPublisher(() => {});
	}
	expect(failures).toHaveLength(1);
	expect(failures[0]?.workspaceId).toBe(WS);
	expect(failures[0]?.sessionId).toBe(sessionId);
	expect(failures[0]?.itemId).toBe(id);
	expect(failures[0]?.itemTitle).toBe("flaky step");
	expect(failures[0]?.message).toMatch(/valid verdict/);
	// The spinner is cleared, not stranded on a failure with no toast.
	expect(itemReviewActive(sessionId, id)).toBe(false);
});

function failSidecarReads(count = 2, suffix = ".reviews.json") {
	const read = fs.readFileSync;
	let failures = 0;
	const fail = (...args: Parameters<typeof read>) => {
		if (String(args[0]).endsWith(suffix) && failures < count) {
			failures++;
			throw Object.assign(new Error("sidecar unavailable"), { code: "EIO" });
		}
		return read(...args);
	};
	const spy = spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
	return () => {
		spy.mockRestore();
		expect(failures).toBe(count === Infinity ? 2 : count);
	};
}

function captureFailures() {
	const failures: ReviewFailedPayload[] = [];
	setReviewFailedPublisher((p) => failures.push(p));
	return failures;
}

test.each(["detached", "pending", "transferred"])(
	"sidecar outage: defer only %s cancellation",
	async (kind) => {
		const s = kind === "detached" ? await step() : await liveStep();
		const sibling = committedItem(s.sessionId, "other");
		todos.startTodoReview({ ...s.ref, id: sibling });
		if (kind === "detached") {
			const failures = captureFailures();
			const runner = reviewer();
			s.start(runner);
			// Both the pre-dispatch pending check and cancellation exhaust their retry.
			const restore = failSidecarReads(4);
			await s.wait().finally(restore);
			expect(failures).toMatchObject([
				{ itemId: s.id, itemTitle: "step", message: "sidecar unavailable" },
			]);
			expect(runner.prompts).toHaveLength(0);
			expect(s.record()).toBeUndefined();
		} else {
			todos.recordAgentChangesRequested({ ...s.ref, autoCycles: 1 });
			let restore: (() => void) | undefined;
			installRequestReviewSeam(async () => {
				if (kind === "transferred") {
					await s.transition("pending");
					expect(s.meta().replacements).toEqual([s.id]);
				}
				restore = failSidecarReads(Infinity);
				throw new DOMException("review aborted", "AbortError");
			});
			await expect(s.request().finally(() => restore?.())).rejects.toThrow("review aborted");
		}
		expect(s.active()).toBe(false);
		expect(Object.keys(s.meta().pending)).toEqual([sibling]);
		expect(s.meta().replacements).toEqual([]);
		if (kind !== "detached") {
			expect(await s.done()).toEqual([]);
			expect(s.meta().replacements).toEqual([]);
		}
		todos.startTodoReview(s.ref);
		expect(todos.pendingReviewCurrent(s.ref)).toBe(true);
	},
);

test("an unset reviewer model resolves the host's new-chat default, not the worker's inherited model", async () => {
	updateConfig({ defaultModel: toWireModel(faux.getModel()) });
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	let captured: { provider: string; id: string } | undefined;
	const capturingRunner: ReviewRunner = async (_ws, _sess, _task, role) => {
		captured = role.model;
		return { childSessionId: "child", status: "completed" as const, finalText: approve };
	};
	startPlanReview(WS, sessionId, id, capturingRunner);
	await settle(sessionId, id);
	expect(captured).toEqual({ provider: "faux-worker", id: "faux-worker-model" });
});

test("an unset reviewer effort resolves the host's new-chat default, not the worker's inherited effort", async () => {
	updateConfig({ defaultEffort: "off" });
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	let captured: string | undefined;
	const capturingRunner: ReviewRunner = async (_ws, _sess, _task, role) => {
		captured = role.thinkingLevel;
		return { childSessionId: "child", status: "completed" as const, finalText: approve };
	};
	startPlanReview(WS, sessionId, id, capturingRunner);
	await settle(sessionId, id);
	expect(captured).toBe("off");
});

test("the tool path awaits artifact reconciliation before it snapshots the change set", async () => {
	installRequestReviewSeam(verdictRunner(approve));
	const sessionId = await workerSession();
	const id = committedItem(sessionId);

	// The reviewing snapshot must be taken only after the reconciliation barrier settles — request_review
	// fires right after todo_update, so a snapshot before the barrier can miss the just-committed change set.
	using barrier = spyOn(todos, "settleChangeArtifacts");
	using start = spyOn(todos, "startTodoReview");
	await requestAsWorker(sessionId, id);
	expect(barrier).toHaveBeenCalled();
	expect(start).toHaveBeenCalled();
	expect(barrier.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0] ?? 0);
	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })?.state).toBe("reviewed");
});

test("the tool path marks findings sent to the worker so resolve_comment can close them", async () => {
	installRequestReviewSeam(verdictRunner(requestChanges));
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const out = await requestAsWorker(sessionId, id);

	const comment = (await getReviewSnapshot(WS)).comments.find((c) => c.origin?.todoId === id);
	expect(comment?.status).toBe("sent");
	expect(comment?.sessionId).toBe(sessionId);
	const cid = comment?.id ?? "";
	expect(cid).toMatch(/^rc_/);
	// The worker-facing text names the canonical id, not the model's transient f1.
	const text = String((out.content?.[0] as { text?: string } | undefined)?.text ?? "");
	expect(text).toContain(cid);
	expect(text).not.toContain("[f1]");
	// resolve_comment closes it by canonical id — the re-review approve gate is now satisfiable.
	expect(() => reviews.resolveCommentFromAgent(sessionId, cid)).not.toThrow();
	expect((await getReviewSnapshot(WS)).comments.find((c) => c.id === cid)?.status).toBe("resolved");
});

test("the tool path deletes the just-filed drafts when the mark-sent transaction fails", async () => {
	installRequestReviewSeam(verdictRunner(requestChanges));
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// Filing succeeds but the mark-sent step throws (a concurrent clear / non-draft collision). The
	// compensation must remove the just-filed drafts so no open finding is stranded whose canonical id
	// the worker never received, and the request must reject rather than spend the cycle.
	const spy = spyOn(reviews, "markCommentsSent").mockImplementation(async () => {
		throw new Error("review store unwritable");
	});
	try {
		await expect(requestAsWorker(sessionId, id)).rejects.toThrow(/review store unwritable/);
	} finally {
		spy.mockRestore();
	}

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

const requestChangesTwo = [
	"```json",
	'{ "verdict": "request_changes", "summary": "two problems",',
	'  "findings": [ { "id": "f1", "path": "a.ts", "startLine": 1, "body": "first" },',
	'               { "id": "f2", "path": "a.ts", "startLine": 2, "body": "second" } ] }',
	"```",
].join("\n");

test("the tool path deletes the first filed draft when a later finding fails to persist", async () => {
	installRequestReviewSeam(verdictRunner(requestChangesTwo));
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// The first finding persists; the second addComment throws (a mid-loop store fault). fileFindings
	// must compensate its own partial success so the first draft is deleted, leaving no stranded open
	// finding whose canonical id the worker never received, and the request must reject.
	const real = reviews.addComment;
	let calls = 0;
	const spy = spyOn(reviews, "addComment").mockImplementation(async (arg) => {
		calls += 1;
		if (calls === 2) throw new Error("review store unwritable");
		return real(arg);
	});
	try {
		await expect(requestAsWorker(sessionId, id)).rejects.toThrow(/review store unwritable/);
	} finally {
		spy.mockRestore();
	}

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("the button path files under the review lock, so an interleaved send cannot strand a finding", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// Button path (deliverFix), two findings. The first persists; a concurrent Review "Send" then races
	// in to mark it `sent`, and the second write fails. With filing under withReviewLock the send is
	// serialized AFTER filing + compensation, so cleanup deletes the still-draft first finding and the
	// send finds nothing to mark — no open finding survives with an id the worker never received.
	const real = reviews.addComment;
	let firstId = "";
	let sendDone: Promise<unknown> = Promise.resolve();
	let calls = 0;
	const spy = spyOn(reviews, "addComment").mockImplementation(async (arg) => {
		calls += 1;
		if (calls === 1) {
			const c = await real(arg);
			firstId = c.id;
			return c;
		}
		sendDone = withReviewLock(WS, () => reviews.markCommentsSent(WS, [firstId], sessionId)).catch(
			() => {},
		);
		throw new Error("review store unwritable");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChangesTwo));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}
	await sendDone;

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("the button path delivers canonical ids even when a Review send races before worker delivery", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// `sent` captures the comments each worker package was built from — canonical rc_ ids. It stays empty
	// if a racing send marked the drafts `sent` first, since delivery would then find no drafts to package.
	const sent: { id: string }[] = [];
	const realBuild = reviews.buildSendPackage;
	const buildSpy = spyOn(reviews, "buildSendPackage").mockImplementation(async (ws, comments) => {
		sent.push(...comments);
		return realBuild(ws, comments);
	});
	// The instant the finding is filed, a concurrent Review "Send" races to mark it `sent`. Filing +
	// selection + mark-sent now share one review lock, so this send is serialized AFTER delivery selects
	// the still-draft finding — the worker receives the canonical id, not a generic request.
	const realAdd = reviews.addComment;
	let raced: Promise<unknown> = Promise.resolve();
	let racedOnce = false;
	const addSpy = spyOn(reviews, "addComment").mockImplementation(async (arg) => {
		const c = await realAdd(arg);
		if (!racedOnce) {
			racedOnce = true;
			raced = withReviewLock(WS, () => reviews.markCommentsSent(WS, [c.id], "sess-other")).catch(
				() => {},
			);
		}
		return c;
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
	} finally {
		addSpy.mockRestore();
		buildSpy.mockRestore();
	}
	await raced;

	expect(sent).toHaveLength(1);
	expect(sent[0]?.id).toMatch(/^rc_/);
	// Delivery landed on its first cycle; the finding was reserved to the worker, not the racer.
	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	expect(todoReviewAutoCycles(ref)).toBe(1);
	expect((await getReviewSnapshot(WS)).comments.find((c) => c.origin?.todoId === id)?.status).toBe(
		"sent",
	);
});

test("the tool path rolls back and deletes the findings when the cycle record fails", async () => {
	installRequestReviewSeam(verdictRunner(requestChanges));
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// Findings file and mark `sent`, then the todo-review sidecar write throws. The transaction must roll
	// the sent findings back to draft and delete them so the cancelled review leaves nothing open whose
	// canonical id the worker never received, and the request must reject without spending the cycle.
	const spy = spyOn(todos, "recordAgentChangesRequested").mockImplementation(() => {
		throw new Error("sidecar rename failed");
	});
	try {
		await expect(requestAsWorker(sessionId, id)).rejects.toThrow(/sidecar rename failed/);
	} finally {
		spy.mockRestore();
	}

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("the button path deletes the filed drafts when the cycle record fails", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	// Filing succeeds, then record(1) throws before any mark. The just-filed drafts must be deleted so the
	// cancelled review leaves nothing open, and no cycle is recorded.
	const spy = spyOn(todos, "recordAgentChangesRequested").mockImplementation(() => {
		throw new Error("sidecar rename failed");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todoReviewAutoCycles(ref)).toBeUndefined();
	expect(isItemUnderActiveReview(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("the auto-fix-off path deletes the filed drafts when the cycle record fails", async () => {
	updateConfig({ reviewAutoFix: false });
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };

	const spy = spyOn(todos, "recordAgentChangesRequested").mockImplementation(() => {
		throw new Error("sidecar rename failed");
	});
	try {
		startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
	}

	expect(
		(await getReviewSnapshot(WS)).comments.filter((c) => c.origin?.todoId === id),
	).toHaveLength(0);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(itemReviewActive(sessionId, id)).toBe(false);
	expect((await getReviewSnapshot(WS)).review.guide).toBeUndefined();
});

test("a request_review that fails before the review starts releases its claim, so the retry runs", async () => {
	installRequestReviewSeam(verdictRunner(approve));
	const sessionId = await workerSession();
	// No change set yet: startTodoReview throws, and the claim must not outlive the failed call.
	const id = new TodoStore(worktree, sessionId).add({ title: "not yet committed" }).id;
	const run = () => requestAsWorker(sessionId, id);

	await expect(run()).rejects.toThrow(/no change set/);
	expect(itemReviewActive(sessionId, id)).toBe(false);

	// The step becomes reviewable; the retry must reach the reviewer, not "already being reviewed".
	new TodoStore(worktree, sessionId).update(id, {
		artifacts: [{ kind: "commit", sha: "sha1", label: "a" }],
	});
	await expect(run()).resolves.toBeDefined();
	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })?.state).toBe("reviewed");
});

test("itemTitleOf labels a Review-All adopted commit with its subject, not the commit:<sha> id", async () => {
	// A commit no plan item owns is surfaced only as a wire-only adoptedCommits entry; the review result
	// card / detached-failure toast must name its subject, so itemTitleOf has to look there too.
	const wt = mkdtempSync(join(tmpdir(), "planreview-adopt-"));
	const ws = "ws-adopt";
	sh(wt, "init", "-b", "main");
	sh(wt, "config", "user.email", "t@thinkrail.test");
	sh(wt, "config", "user.name", "test");
	sh(wt, "config", "commit.gpgsign", "false");
	writeFileSync(join(wt, "README.md"), "# repo\n");
	sh(wt, "add", "-A");
	sh(wt, "commit", "-m", "init");
	sh(wt, "checkout", "-b", "feature");
	writeFileSync(join(wt, "loose.ts"), "export const a = 1;\n");
	sh(wt, "add", "-A");
	sh(wt, "commit", "-m", "feat: loose work");
	const sha = Bun.spawnSync(["git", "-C", wt, "rev-parse", "HEAD"]).stdout.toString().trim();
	saveWorkspaces([
		{
			id: ws,
			projectId: "p1",
			name: "w",
			branch: "feature",
			baseBranch: "main",
			worktreePath: wt,
			createdAt: 0,
		} as Workspace,
	]);
	try {
		expect(await itemTitleOf(ws, "sess-adopt", `commit:${sha}`)).toBe("feat: loose work");
		expect(await itemTitleOf(ws, "sess-adopt", "commit:deadbeef")).toBe("commit:deadbeef");
	} finally {
		rmSync(wt, { recursive: true, force: true });
	}
});

test("only actual agent verdicts emit review decisions and agent-authored findings, and never leak plan content", async () => {
	const events: { event: string; properties: Record<string, unknown> }[] = [];
	initializeAnalytics({
		posthogApiKey: TEST_KEY,
		additionalEnabled: true,
		env: {},
		fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
			events.push(...JSON.parse(String(init?.body)).batch);
			return new Response("{}", { status: 200 });
		}) as typeof fetch,
	});
	try {
		updateConfig({ reviewAutoFix: false });
		const s = await liveStep();
		const { sessionId } = s;
		const gate = Promise.withResolvers<void>();
		const queued = Promise.withResolvers<void>();
		const realLock = withReviewLock;
		const held = realLock(WS, () => gate.promise);
		const lockSpy = observeLockQueue(realLock, queued.resolve);
		const runner = reviewer((attempt) => (attempt === 1 ? requestChanges : approve));
		try {
			s.start(runner);
			await queued.promise;
			await s.edit("private task changed before acceptance");
			await s.done();
		} finally {
			lockSpy.mockRestore();
			gate.resolve();
			await held;
			await s.wait();
		}
		expect(runner.prompts).toHaveLength(2);
		expect(s.record()?.state).toBe("reviewed");
		expect(await comments()).toHaveLength(0);
		for (const finalText of [requestChanges, "no verdict here"]) {
			const id = committedItem(sessionId, "private task");
			startPlanReview(WS, sessionId, id, verdictRunner(finalText));
			await settle(sessionId, id);
		}
		await shutdownAnalytics();
		expect(
			events
				.filter((event) => event.event === "review_decided")
				.map((event) => [event.properties.actor, event.properties.verdict]),
		).toEqual([
			["agent", "approved"],
			["agent", "changes_requested"],
		]);
		expect(
			events
				.filter((event) => event.event === "review_comment_added")
				.map((event) => [event.properties.author, event.properties.kind]),
		).toEqual([["agent", "inline"]]);
		expect(JSON.stringify(events)).not.toContain("private");
	} finally {
		await shutdownAnalytics();
		resetAnalyticsForTests();
	}
});

test("agent-delivered findings emit review_comment_sent on the button, tool and Request-fix paths", async () => {
	const events: { event: string; properties: Record<string, unknown> }[] = [];
	initializeAnalytics({
		posthogApiKey: TEST_KEY,
		additionalEnabled: true,
		env: {},
		fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
			events.push(...JSON.parse(String(init?.body)).batch);
			return new Response("{}", { status: 200 });
		}) as typeof fetch,
	});
	const sentCount = () => events.filter((event) => event.event === "review_comment_sent").length;
	try {
		const sessionId = await workerSession();
		const button = committedItem(sessionId, "button");
		startPlanReview(WS, sessionId, button, verdictRunner(requestChanges));
		await settle(sessionId, button);

		installRequestReviewSeam(verdictRunner(requestChanges));
		const tool = committedItem(sessionId, "tool");
		await requestAsWorker(sessionId, tool);

		updateConfig({ reviewAutoFix: false });
		const manual = committedItem(sessionId, "manual");
		startPlanReview(WS, sessionId, manual, verdictRunner(requestChanges));
		await settle(sessionId, manual);
		await shutdownAnalytics();
		expect(sentCount()).toBe(2);

		initializeAnalytics({
			posthogApiKey: TEST_KEY,
			additionalEnabled: true,
			env: {},
			fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
				events.push(...JSON.parse(String(init?.body)).batch);
				return new Response("{}", { status: 200 });
			}) as typeof fetch,
		});
		await handleRequest(
			"todo.requestFix",
			{ workspaceId: WS, sessionId, id: manual, feedback: "please fix" },
			{ clientKey: "test" },
		);
		const deadline = Date.now() + 10_000;
		while (!claimItemFix(sessionId, manual)) {
			if (Date.now() > deadline) throw new Error("fix request never settled");
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		releaseItemFix(sessionId, manual);
		await shutdownAnalytics();
		expect(sentCount()).toBe(3);
		expect(
			events
				.filter((event) => event.event === "review_comment_sent")
				.map((event) => event.properties.outdated),
		).toEqual(["no", "no", "no"]);
	} finally {
		await shutdownAnalytics();
		resetAnalyticsForTests();
	}
});

async function revisedStep(previousRound = true) {
	const s = await liveStep(previousRound);
	await s.edit("revision A");
	await s.done();
	return s;
}

test.each(["approve", "request_changes", "failure"])(
	"replace superseded %s once after reconciliation",
	async (stale) => {
		const s = await revisedStep();
		expect(s.record()).toBeUndefined();
		const { runner, started, release } = heldReviewer((attempt) => {
			if (attempt > 1) {
				expect(s.record()).toBeUndefined();
				expect(s.cycles()).toBe(1);
				return approve;
			}
			if (stale === "failure") throw new Error("superseded");
			return stale === "approve" ? approve : requestChanges;
		});
		await s.schedule(runner);
		try {
			await started;
			await s.edit("revision B is newer");
			const reconciling = s.done();
			release();
			await reconciling;
			await s.schedule(runner);
		} finally {
			release();
			await s.wait();
		}
		expect(runner.prompts).toHaveLength(2);
		expect(s.record()?.state).toBe("reviewed");
		expect(s.alreadyReviewed()).toBe(true);
		expect(await comments()).toHaveLength(0);
	},
);

function blockPlan(s: Step) {
	const blocker = committedItem(s.sessionId, "blocker");
	const held = heldReviewer();
	startPlanReview(WS, s.sessionId, blocker, held.runner);
	return async () => {
		held.release();
		await settle(s.sessionId, blocker);
		await s.wait();
	};
}

test.each(["initial", "automatic"])(
	"superseded queued %s starts only its replacement",
	async (kind) => {
		const s = await revisedStep(kind === "automatic");
		const unblock = blockPlan(s);
		const runner = approving(() => expect(s.cycles()).toBe(kind === "automatic" ? 1 : undefined));
		installRequestReviewSeam(runner);
		try {
			if (kind === "automatic") await s.schedule(runner);
			else s.start(runner);
			expect(s.active()).toBe(true);
			await s.edit("revision B is newer");
			const reconciling = s.done();
			expect((await s.request()).details).toEqual({ reviewStatus: "pending" });
			await reconciling;
			expect(s.meta().pending[s.id]).toBeUndefined();
			await s.schedule(runner);
		} finally {
			await unblock();
		}
		expect(runner.prompts).toHaveLength(1);
		expect((await s.request()).details).toEqual({ reviewStatus: "completed" });
		expect(s.record()?.state).toBe("reviewed");
	},
);

test.each([
	["button", "reopen"],
	["automatic", "reopen"],
	["button", "pending"],
	["tool", "pending"],
] as const)("superseded %s waits through %s for the next completion", async (kind, status) => {
	const pending = status === "pending";
	const s = pending ? await liveStep() : await revisedStep(kind === "automatic");
	let observed: string[] | undefined;
	const runner = approving(async () => {
		if (pending) {
			s.update({ status: "pending" });
			if (kind === "tool") return;
			await s.reconcile();
			observed = s.meta().replacements;
		} else {
			await s.edit("revision B");
			if (kind === "automatic") return;
			await s.done();
			await s.schedule(runner, [s.id]);
			await s.transition("in_progress");
		}
	});
	await runReview(s, kind, runner);
	if (pending && kind === "button") expect(observed).toEqual([s.id]);
	expect(runner.prompts).toHaveLength(1);
	expect(s.record()).toBeUndefined();
	expect(s.cycles()).toBe(kind === "automatic" ? 1 : undefined);
	expect(s.meta().replacements).toEqual([s.id]);
	if (pending) await s.transition("in_progress");
	await s.done();
	await s.auto(runner, [s.id]);
	expect(runner.prompts).toHaveLength(2);
	expect(s.record()?.state).toBe("reviewed");
	expect(s.meta().replacements).toEqual([]);
});

const reviewAll = (sessionId: string) =>
	handleRequest("todo.reviewAll", { workspaceId: WS, sessionId }, client);

async function commitFix(previousRound = true) {
	const s = await step();
	if (previousRound) todos.recordAgentChangesRequested({ ...s.ref, autoCycles: 1 });
	s.update({ status: "done", artifacts: commits("sha1", "sha2"), verification: "original check" });
	return s;
}

test.each(["before listing", "during Git decoration", "before its new commit attaches"])(
	"Review All preserves a deferred replacement reopened %s and reviews only completed steps",
	async (timing) => {
		const commit = timing === "before its new commit attaches";
		if (commit) sh(worktree, "init", "-b", "main");
		const s = commit ? await commitFix() : await liveStep();
		let completed = s.id;
		if (!commit) {
			completed = committedItem(s.sessionId, "completed");
			s.store.update(completed, { status: "done" });
			const reopen = approving(() => s.edit("revision B"));
			await runReview(s, "button", reopen);
			expect(() => todos.startTodoReview(s.ref)).toThrow("Finish the reopened step first");
			respond();
		} else await s.auto(verdictRunner(approve, () => s.update({ status: "in_progress" })));
		expect(s.meta().replacements).toEqual([s.id]);
		if (timing === "during Git decoration") s.update({ status: "done" });
		const realStatus = git.gitStatus;
		const status = spyOn(git, "gitStatus").mockImplementation(async (workspaceId, scope) => {
			const result = await realStatus(workspaceId, scope);
			if (timing !== "before listing" && scope?.kind === "uncommitted")
				s.update({ status: commit ? "done" : "in_progress" });
			return result;
		});
		const batch = await reviewAll(s.sessionId).finally(() => status.mockRestore());
		await settle(s.sessionId, completed);
		expect(batch).toEqual({ ok: true, total: commit ? 0 : 1 });
		expect(s.meta().replacements).toEqual([s.id]);
		if (commit) {
			expect(s.store.get(s.id)?.status).toBe("done");
			s.update({ status: "done", artifacts: commits("sha1", "sha2", "sha3") });
		} else {
			expect(todoReviewRecord({ ...s.ref, id: completed })?.state).toBe("reviewed");
			await s.done();
		}
		await s.auto(reviewer(), [s.id]);
		expect(s.record()?.state).toBe("reviewed");
		if (commit) expect(s.record()?.reviewedShas).toEqual(["sha1", "sha2", "sha3"]);
		expect(s.meta().replacements).toEqual([]);
	},
);

async function directUpdate(s: Step, kind: string, status: "pending" | "done") {
	if (kind === "wire") {
		if (status === "done") respond();
		expect(await s.wire(status)).toEqual(s.store.get(s.id));
	} else {
		const ids = await s.transition(status);
		expect(ids).toEqual(status === "done" ? [s.id] : []);
		if (ids.length) await s.schedule(reviewer(), ids);
	}
}

test.each(["tool", "wire"])("%s pending → done replaces only the reopened step", async (kind) => {
	const s = await liveStep();
	const sibling = committedItem(s.sessionId, "unrelated");
	s.store.update(sibling, { status: "done" });
	const other = { ...s.ref, id: sibling };
	todos.startTodoReview({ ...other, autoReReviewed: true });
	s.store.update(sibling, { artifacts: commits("new") });
	expect(todos.pendingReviewCurrent(other)).toBe(false);
	const runner = reviewer(async () => {
		await directUpdate(s, kind, "pending");
		expect(s.meta().replacements).toContain(s.id);
		return requestChanges;
	});
	await runReview(s, "tool", runner);
	expect(s.record()).toBeUndefined();
	expect(await comments()).toHaveLength(0);
	const restore = failSidecarReads();
	await directUpdate(s, kind, "done").finally(restore);
	await s.wait();
	expect(s.record()).toMatchObject({ state: "reviewed", autoReReviewed: true });
	expect(s.meta().replacements).toEqual([sibling]);
	expect(todoReviewRecord(other)).toBeUndefined();
	expect(await s.reconcile()).toEqual([]);
});

test.each(["tool", "wire", "reverted"])(
	"paused %s fix: recheck once on direct done",
	async (kind) => {
		const s = await liveStep();
		const finding = await s.finding();
		const fix = s.record()?.fix;
		expect(fix?.findingIds.length).toBe(1);
		await s.edit("new implementation");
		s.resolve(finding);
		await directUpdate(s, kind, "pending");
		expect(s.meta().replacements).toEqual([]);
		if (kind === "reverted") writeLive(original);
		await directUpdate(s, kind, "done");
		await s.wait();
		if (kind === "reverted") {
			expect(s.record()?.fix).toEqual(fix);
			expect(s.record()?.state).toBe("changes_requested");
		} else expect(s.record()).toMatchObject({ state: "reviewed", autoReReviewed: true });
		expect(await s.reconcile()).toEqual([]);
	},
);

function currentHead() {
	const head = git.gitHeadSha(WS);
	if (!head) throw new Error("missing HEAD");
	return head;
}

async function gitStep() {
	sh(worktree, "init", "-b", "main");
	sh(worktree, "config", "user.email", "t@thinkrail.test");
	sh(worktree, "config", "user.name", "test");
	sh(worktree, "config", "commit.gpgsign", "false");
	const first = git.gitCommitPaths(WS, "step", ["a.ts"]);
	if (!first) throw new Error("commit failed");
	const s = await step(commits(first.sha));
	s.update({ status: "done" });
	return { ...s, sha: first.sha };
}

for (const path of ["tool", "wire"]) {
	test.each(["pause", "demotion", "reverted", "read failure"])(
		`a committed fix interrupted by ${path} %s tracks only its live delta through review`,
		async (kind) => {
			const s = await gitStep();
			await runReview(s, "host-flagged", reviewer(requestChanges));
			const finding = s.record()?.fix?.findingIds[0];
			if (!finding) throw new Error("missing delivered finding");
			writeFileSync(join(worktree, "before.ts"), "foreign");
			await s.edit("fix");
			const resume = kind === "demotion";
			const id = resume ? s.store.add({ title: "other" }).id : s.id;
			const status = resume ? "in_progress" : "pending";
			const restore = kind === "read failure" ? failSidecarReads() : undefined;
			const pause =
				path === "wire" ? todos.updateTodo({ ...s.ref, id, status }) : s.transition(status, id);
			await pause.finally(restore);
			expect(s.store.get(s.id)?.artifacts).toEqual(commits(s.sha));
			const reverted = kind === "reverted";
			if (reverted) writeLive(original);
			writeFileSync(join(worktree, "later.ts"), "unrelated");
			if (resume) await s.transition("in_progress");
			s.resolve(finding);
			let completed: string[] = [];
			if (path === "wire")
				await todos.updateTodo({ ...s.ref, status: "done" }, (ids) => {
					completed = ids;
				});
			else completed = await s.done();
			expect(completed).toEqual([s.id]);
			expect(git.gitHeadSha(WS)).toBe(s.sha);
			expect(s.store.get(s.id)?.artifacts).toEqual([
				...commits(s.sha),
				...(reverted ? [] : [livePath]),
			]);
			if (!resume) expect(s.record()?.fix?.completedAt).toBeUndefined();
			expect(s.alreadyReviewed()).toBe(reverted);
			const runner = approving(() => writeLive("newer fix"));
			await s.auto(runner, completed);
			expect(runner.prompts).toHaveLength(reverted ? 0 : 2);
			for (const prompt of runner.prompts) expect(prompt).toContain("uncommitted paths: a.ts");
			expect(s.record()?.state).toBe(reverted ? "changes_requested" : "reviewed");
			if (reverted) expect(s.cycles()).toBe(1);
		},
	);
}

const expectUnreviewed = async (s: Step) => {
	expect((await todos.listTodos(s.ref)).todos[0]?.review?.state).toBe("unreviewed");
};

test("pause capture survives a review read outage and filters only provisional paths", async () => {
	const s = await gitStep();
	s.update({ artifacts: [livePath] });
	todos.approveTodoReview({ ...s.ref, autoReReviewed: true }, "agent");
	await s.edit("temporary");
	writeFileSync(join(worktree, "new.ts"), "new work");
	s.update({ status: "pending" });
	const restore = failSidecarReads();
	await s.reconcile().finally(restore);
	writeLive(original);
	expect(await s.done()).toEqual([]);
	expect(s.store.get(s.id)?.artifacts).toEqual([livePath, { kind: "change", path: "new.ts" }]);
	expect(s.alreadyReviewed()).toBe(false);
	await expectUnreviewed(s);
});

test.each(["committed", "dirty"])("wire done retries baseline read: %s delta", async (kind) => {
	const s = await gitStep();
	todos.startTodoReview({ ...s.ref, autoReReviewed: true });
	await s.transition("in_progress");
	writeFileSync(join(worktree, "fix.ts"), "fixed");
	if (kind === "committed") expect(git.gitCommitPaths(WS, "fix", ["fix.ts"])).not.toBeNull();
	respond();
	const restore = failSidecarReads(1, ".baselines.json");
	const result = await s.wire("done").finally(restore);
	await s.wait();
	const head = currentHead();
	expect(head).not.toBe(s.sha);
	expect(result).toMatchObject({ artifacts: [{ sha: s.sha }, { sha: head }] });
	expect(s.record()?.reviewedShas).toEqual([s.sha, head]);
	expect(await s.reconcile()).toEqual([]);
});

test.each(["disk", "missing"])("wire done reattaches after disposal: %s chat", async (kind) => {
	const disk = kind === "disk";
	if (disk) setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	try {
		const s = await liveStep();
		respond("ok");
		await promptSession(s.sessionId, "seed chat");
		todos.startTodoReview(s.ref);
		await s.wire("pending");
		await removeSession(s.sessionId);
		expect(hasSession(s.sessionId)).toBe(false);
		if (disk) respond();
		await s.wire("done");
		await s.wait();
		expect(hasSession(s.sessionId)).toBe(disk);
		expect(s.meta().replacements).toEqual(disk ? [] : [s.id]);
		expect(s.record()?.state).toBe(disk ? "reviewed" : undefined);
	} finally {
		setSessionManagerFactory(() => SessionManager.inMemory());
	}
});

test("a wire reopen and unchanged done during automatic commit review discard the original verdict", async () => {
	const s = await step();
	s.update({ status: "done", verification: "stale claim" });
	const runner = reviewer(async (attempt) => {
		if (attempt > 1) return approve;
		await s.wire("in_progress");
		await s.wire("done");
		return requestChanges;
	});
	await runReview(s, "host-flagged", runner);
	expect(runner.prompts).toHaveLength(2);
	expect(runner.prompts[0]).toContain("stale claim");
	expect(runner.prompts[1]).not.toContain("stale claim");
	expect(s.record()?.state).toBe("reviewed");
	expect(await comments()).toHaveLength(0);
});

test.each([
	["automatic", "verification"],
	["manual", "verification"],
	["tool", "verification"],
	["host-flagged", "verification"],
	["automatic", "commit"],
	["manual", "commit"],
] as const)("%s review respects the pending watermark after new %s", async (kind, change) => {
	const commit = change === "commit";
	if (!commit) sh(worktree, "init", "-b", "main");
	const s = await commitFix(kind !== "host-flagged");
	const runner = approving(async () => {
		if (commit) {
			s.update({ status: "done", artifacts: commits("sha1", "sha2", "sha3") });
			await s.schedule(runner, [s.id]);
		} else {
			await s.transition(kind === "tool" ? "pending" : "in_progress");
			await s.schedule(runner, await s.done("corrected check"));
		}
	});
	await runReview(s, kind === "manual" ? "button" : kind, runner);
	const replace = kind !== "manual";
	expect(runner.prompts[0]).toContain("original check");
	expect(runner.prompts).toHaveLength(replace ? 2 : 1);
	if (replace) expect(runner.prompts[1]).toContain(commit ? "sha3" : "corrected check");
	const reviewedShas = commit && replace ? ["sha1", "sha2", "sha3"] : ["sha1", "sha2"];
	expect(s.record()?.state).toBe("reviewed");
	expect(s.record()?.reviewedShas).toEqual(reviewedShas);
	expect(s.meta().replacements).toEqual([]);
});

test("a reopened commit step demoted to pending rejects stale automatic approval", async () => {
	const s = await commitFix();
	const runner = verdictRunner(approve, () => {
		s.update({ status: "in_progress" });
		s.store.update(s.store.add({ title: "another step" }).id, { status: "in_progress" });
	});
	await s.auto(runner);
	expect(s.store.get(s.id)?.status).toBe("pending");
	expect(s.record()?.state).toBe("changes_requested");
	expect(s.cycles()).toBe(1);
	expect(s.meta().replacements).toEqual([s.id]);
});

test.each(["failed review", "blocked approval"])("no retry of %s on tool release", async (kind) => {
	const failed = kind === "failed review";
	const s = await liveStep(failed);
	const finding = failed ? undefined : await s.finding();
	await s.edit("fix");
	const reconciliation = s.done();
	const runner = reviewer(failed ? "invalid" : approve);
	installRequestReviewSeam(runner);
	const automatic = s.schedule(runner);
	const tool = s.request();
	expect(s.active()).toBe(true);
	if (failed) expect(s.record()?.autoReReviewed).toBe(true);
	await reconciliation;
	await automatic;
	if (failed) await expect(tool).rejects.toThrow("valid verdict");
	else expect((await tool).details).toMatchObject({ verdict: "approve", blockedByOpenFindings: 1 });
	await s.wait();
	expect(runner.prompts).toHaveLength(1);
	if (finding !== undefined) {
		expect(s.cycles()).toBe(1);
		s.resolve(finding);
		expect((await s.request()).details).toMatchObject({ verdict: "approve" });
		expect(runner.prompts).toHaveLength(2);
		expect(s.record()?.state).toBe("reviewed");
	}
});

async function finishAndReview(s: Step, runner: ReviewRunner, summary = false) {
	installRequestReviewSeam(runner);
	const request = () => fauxToolCall("request_review", { itemId: s.id });
	const done = fauxToolCall("todo_update", { id: s.id, status: "done" });
	faux.setResponses([
		fauxAssistantMessage(summary ? [done, request()] : [done, request(), request()]),
		...(summary
			? [fauxAssistantMessage([fauxToolCall("todo_plan_summary", { summary: "Finished" })])]
			: []),
		fauxAssistantMessage("finished"),
	]);
	await promptSession(s.sessionId, "finish and review");
}

test.each(["initial", "follow-up"])("sequential pi calls: deliver %s only once", async (kind) => {
	const initial = kind === "initial";
	const s = await liveStep(!initial);
	await s.edit("revision B");
	const runner = reviewer(requestChanges);
	setSessionPublisher(({ event }) => {
		if (todos.isTodoToolEnd(event)) void s.reconcile();
	});
	await finishAndReview(s, runner);
	await s.wait();
	expect(runner.prompts).toHaveLength(1);
	expect(s.cycles()).toBe(initial ? 1 : 2);
	expect(s.record()?.autoReReviewed).toBe(initial ? undefined : true);
	expect(await comments()).toHaveLength(1);
	if (initial) {
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("request_review", { itemId: s.id })]),
			fauxAssistantMessage("finished"),
		]);
		await promptSession(s.sessionId, "review again");
		expect(runner.prompts).toHaveLength(2);
		expect(s.cycles()).toBe(2);
	} else {
		const receipt = await s.request();
		expect(receipt.details).toEqual({ reviewStatus: "completed" });
		expect(receipt.content[0]).toMatchObject({
			text: expect.stringMatching(/previous review instructions.*do not retry.*not approval/i),
		});
	}
});

test("pi plan summary does not retry a failed reviewer on an unchanged done revision", async () => {
	const s = await liveStep(true);
	await s.edit("revision B");
	const runner = reviewer("invalid");
	const hooks: Promise<void>[] = [];
	const revisions: string[][] = [];
	setSessionPublisher(({ event }) => {
		if (!todos.isTodoToolEnd(event)) return;
		hooks.push(
			s.reconcile().then((ids) => {
				revisions.push(ids);
				return s.schedule(runner, ids);
			}),
		);
	});
	await finishAndReview(s, runner, true);
	await Promise.all(hooks);
	await s.wait();
	expect(revisions).toEqual([[s.id], []]);
	await s.transition("pending");
	await s.schedule(runner, [committedItem(s.sessionId, "other step")]);
	expect(await s.done()).toEqual([]);
	expect(runner.prompts).toHaveLength(1);
	await expect(s.request()).rejects.toThrow("valid verdict");
	expect(runner.prompts).toHaveLength(2);
});

test.each(["failed", "blocked"])("%s initial pi call retries in same response", async (kind) => {
	const s = await liveStep();
	if (kind === "blocked") await s.finding();
	const runner = reviewer((attempt) => (kind === "failed" && attempt === 1 ? "invalid" : approve));
	await finishAndReview(s, runner);
	expect(runner.prompts).toHaveLength(2);
	expect(s.record()?.state).toBe(kind === "failed" ? "reviewed" : "changes_requested");
});

test.each([
	"approval",
	"outstanding round",
	"closure I/O",
	"eligibility I/O",
	"settlement I/O",
	"receipt I/O",
	"legacy",
])("identical dirty bytes retain the watermark even through a rewrite (%s)", async (kind) => {
	const s = await liveStep(true);
	if (kind === "approval") todos.approveTodoReview({ ...s.ref, autoReReviewed: true }, "agent");
	if (kind === "legacy") {
		const path = s.store.file.replace(/\.json$/, ".reviews.json");
		const file = JSON.parse(fs.readFileSync(path, "utf8"));
		delete file.items[s.id].liveFingerprint;
		writeFileSync(path, JSON.stringify(file));
	}
	const before = s.record();
	await s.edit(original);
	let failures = 0;
	const stat = fs.lstatSync;
	const probe = (...args: Parameters<typeof stat>) => {
		if (String(args[0]).endsWith("a.ts") && failures > 0) {
			failures--;
			throw new Error("cannot read live file");
		}
		return stat(...args);
	};
	const runner = reviewer(requestChanges);
	installRequestReviewSeam(runner);
	const spy = spyOn(fs, "lstatSync").mockImplementation(probe as typeof stat);
	try {
		if (kind === "closure I/O") failures = 2;
		await s.done();
		if (kind === "eligibility I/O") failures = 2;
		if (kind === "settlement I/O") {
			todos.startTodoReview(s.ref);
			failures = 2;
			expect(() => todos.pendingReviewCurrent(s.ref)).toThrow("Cannot snapshot");
			todos.cancelTodoReview(s.ref);
		}
		await s.auto(runner, [s.id]);
		if (kind === "receipt I/O") {
			failures = 2;
			await expect(s.request()).rejects.toThrow("Cannot snapshot");
		}
	} finally {
		spy.mockRestore();
	}
	expect(failures).toBe(0);
	if (kind === "legacy") expect(s.alreadyReviewed()).toBe(false);
	else expect((await s.request()).details).toEqual({ reviewStatus: "completed" });
	expect(runner.prompts).toHaveLength(0);
	expect(s.record()).toEqual(before);
	expect(s.cycles()).toBe(kind === "approval" ? undefined : 1);
	expect(s.meta().replacements).toEqual([]);
});

test("an edit before a pause invalidates a live approval independently of the resumed baseline", async () => {
	const s = await liveStep();
	todos.approveTodoReview({ ...s.ref, autoReReviewed: true }, "agent");
	await s.edit("new content");
	await s.transition("in_progress", s.store.add({ title: "pause" }).id);
	expect(s.store.get(s.id)?.status).toBe("pending");
	await expectUnreviewed(s);
	await s.transition("in_progress");
	await s.done();
	expect(s.store.get(s.id)?.artifacts).toEqual([livePath]);
	await expectUnreviewed(s);
	installRequestReviewSeam(verdictRunner(approve));
	expect((await s.request()).details).toMatchObject({ verdict: "approve" });
});

test.each(["initial", "automatic"])("external edit replaces %s approval once", async (kind) => {
	const s = await liveStep();
	const runner = approving(() => writeLive("external edit"));
	await runReview(s, kind === "automatic" ? "host-flagged" : "button", runner);
	expect(runner.prompts).toHaveLength(2);
	expect(s.record()?.state).toBe("reviewed");
	expect(s.alreadyReviewed()).toBe(true);
	writeLive("another external edit");
	expect(s.alreadyReviewed()).toBe(false);
	await expectUnreviewed(s);
});

const verification = "fresh check passed";

test.each(["automatic", "tool", "failure"])("verification-only second fix: %s", async (kind) => {
	const s = await liveStep();
	const first = await s.finding();
	await s.edit("revision B");
	s.resolve(first);
	await s.done();
	if (kind === "automatic") await s.auto(reviewer(requestChanges), [s.id]);
	else await s.request();
	const second = (await comments()).find((c) => c.status === "sent");
	if (!second) throw new Error("missing second verdict");
	expect(s.cycles()).toBe(2);
	expect(s.alreadyReviewed()).toBe(true);
	const runner = reviewer(kind === "failure" ? "invalid" : approve);
	installRequestReviewSeam(runner);
	const unchanged = async () => {
		await s.transition("in_progress");
		await s.done();
		await s.auto(runner, [s.id]);
	};
	await unchanged();
	expect(runner.prompts).toHaveLength(0);
	await s.transition("in_progress");
	if (kind === "automatic") await reviews.clearReview(WS);
	reviews.resolveCommentFromAgent(s.sessionId, second.id, "checked");
	const completed = await s.done(verification);
	expect(completed).toEqual([s.id]);
	const tool = kind === "tool" ? s.request() : undefined;
	await s.schedule(runner, completed);
	if (tool) expect((await tool).details).toMatchObject({ verdict: "approve" });
	await s.wait();
	await unchanged();
	expect(runner.prompts).toHaveLength(1);
	expect(runner.prompts[0]).toContain(verification);
	if (kind === "failure") {
		expect(s.cycles()).toBe(2);
		installRequestReviewSeam(verdictRunner(approve));
		expect((await s.request()).details).toMatchObject({ verdict: "approve" });
	} else expect((await s.request()).details).toEqual({ reviewStatus: "completed" });
	expect(s.record()?.state).toBe("reviewed");
});

const humanUpdate = (id: string, status: "resolved" | "dismissed") =>
	handleRequest("review.commentUpdate", { workspaceId: WS, id, status }, client);

test.each(["resolved", "dismissed"] as const)(
	"human-%s finding still requires a delta",
	async (status) => {
		const s = await liveStep();
		const live = status === "resolved";
		if (!live) s.update({ artifacts: commits("sha1") });
		await humanUpdate(await s.finding(), status);
		expect(s.record()).toBeUndefined();
		expect(s.cycles()).toBe(1);
		const runner = reviewer();
		for (const change of [false, true]) {
			await s.transition("in_progress");
			if (change && live) writeLive("real fix");
			if (change && !live) s.update({ artifacts: commits("sha1", "sha2") });
			const completed = await s.done();
			expect(completed).toEqual([s.id]);
			await s.auto(runner, completed);
			expect(runner.prompts).toHaveLength(change ? 1 : 0);
			if (change) expect(s.record()?.state).toBe("reviewed");
			else expect(s.record()).toBeUndefined();
		}
	},
);

test.each(["dismissed before", "dismissed after", "outdated"])(
	"worker verification of round B survives round A (%s)",
	async (order) => {
		const s = await liveStep();
		const outdated = order === "outdated";
		if (outdated) s.update({ artifacts: commits("sha1") });
		const first = await s.finding();
		if (outdated) {
			writeLive("replacement content\n");
			s.update({ artifacts: commits("sha1", "sha2") });
		}
		const second = await s.finding();
		expect(s.record()?.fix?.findingIds).toEqual([second]);
		if (outdated)
			expect((await comments())[0]).toMatchObject({ status: "sent", anchorState: "outdated" });
		await s.transition("in_progress");
		if (order === "dismissed before") await humanUpdate(first, "dismissed");
		s.resolve(second);
		if (order === "dismissed after") {
			await humanUpdate(first, "dismissed");
			expect(s.record()).toBeUndefined();
		}
		const completed = await s.done();
		const runner = approving(() => expect(s.meta().droppedWatermarks?.[s.id]?.fix).toBeUndefined());
		await s.auto(runner, outdated ? completed : [s.id]);
		expect(runner.prompts).toHaveLength(1);
		expect(s.record()?.state).toBe("reviewed");
	},
);

test("a transient sidecar read failure after verified completion still starts automatic review", async () => {
	const s = await liveStep();
	const finding = await s.finding();
	await s.transition("in_progress");
	s.resolve(finding);
	await s.done();
	expect(s.record()?.fix?.completedAt).toBeNumber();
	const restore = failSidecarReads(1);
	await s.schedule(reviewer(), [s.id]).finally(restore);
	await s.wait();
	expect(s.record()?.state).toBe("reviewed");
});

test.each(["committed", "verification-only"])(
	"%s fix survives sidecar rename failure",
	async (kind) => {
		const s = await gitStep();
		const finding = await s.finding();
		await s.transition("in_progress");
		const fix = s.record()?.fix;
		if (!fix) throw new Error("missing delivered round");
		expect(fix.findingIds).toEqual([finding]);
		if (kind === "committed") writeLive("fixed");
		s.resolve(finding);
		s.update({ status: "done", verification });
		const rename = fs.renameSync;
		let failed = false;
		const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (!failed && String(to).endsWith(".reviews.json")) {
				failed = true;
				throw new Error("failed review write");
			}
			rename(from, to);
		});
		const completed = await s.reconcile().finally(() => spy.mockRestore());
		expect(failed).toBe(true);
		expect(completed).toEqual([s.id]);
		expect(s.record()?.fix).toEqual({ ...fix, completedAt: expect.any(Number) });
		const head = currentHead();
		if (kind === "committed") expect(head).not.toBe(s.sha);
		else expect(head).toBe(s.sha);
		const runner = approving(() => expect(s.record()?.fix).toBeUndefined());
		await s.auto(runner, completed);
		expect(runner.prompts).toHaveLength(1);
		expect(runner.prompts[0]).toContain(verification);
		expect(s.record()?.reviewedShas).toEqual(kind === "committed" ? [s.sha, head] : [s.sha]);
		expect(s.alreadyReviewed()).toBe(true);
	},
);

test("a summary alone cannot verify a delivered round; terminal rounds do not restart", async () => {
	const s = await liveStep();
	s.resolve(await s.finding());
	s.update({ summary: "updated" });
	expect(await s.reconcile()).toEqual([]);
	const runner = reviewer();
	await s.auto(runner);
	expect(runner.prompts).toHaveLength(0);
	updateConfig({ reviewAutoFix: false });
	await s.request();
	expect(s.cycles()).toBe(AUTO_CYCLES_TERMINAL);
	await s.transition("in_progress");
	await s.auto(runner, await s.done());
	expect(runner.prompts).toHaveLength(0);
});

test.each(["caller", "child", "throw", "queued caller"])(
	"%s cancellation beats live supersession",
	async (kind) => {
		const s = await liveStep();
		const controller = new AbortController();
		let unblock: (() => Promise<void>) | undefined;
		let runs = 0;
		installRequestReviewSeam(async (...args) => {
			if (++runs > 1) return verdictRunner(approve)(...args);
			if (kind === "child") {
				await s.edit("reopened");
				await s.done();
				return { childSessionId: "child", status: "aborted" };
			}
			writeLive("external edit");
			if (kind === "throw") throw new DOMException("aborted", "AbortError");
			if (kind === "queued caller") unblock = blockPlan(s);
			else controller.abort(new Error("caller cancelled"));
			return verdictRunner(approve)(...args);
		});
		const request = s.request(controller.signal);
		if (kind === "queued caller") {
			try {
				await request;
				expect(s.active()).toBe(true);
				controller.abort();
			} finally {
				await unblock?.();
			}
		} else await expect(request).rejects.toThrow(/aborted|cancelled/);
		await s.wait();
		expect(runs).toBe(1);
		expect(s.record()).toBeUndefined();
		expect(s.meta()).toMatchObject({ pending: {}, replacements: [] });
	},
);

test.each(["button", "tool"] as const)("unstable file: one %s retry, keep demand", async (kind) => {
	const s = await liveStep();
	const failures = captureFailures();
	const runner = reviewer((attempt) => {
		if (attempt <= 3) writeLive(`generated ${attempt}`);
		return approve;
	});
	await runReview(s, kind, runner);
	expect(runner.prompts).toHaveLength(2);
	expect(failures).toMatchObject([
		{
			itemId: s.id,
			errorCode: "RESOURCE_UNAVAILABLE",
			errorDetail: { reason: "review-unstable" },
		},
	]);
	expect(s.record()).toBeUndefined();
	expect(s.cycles()).toBeUndefined();
	expect(s.meta()).toMatchObject({ pending: {}, replacements: [s.id] });
	if (kind === "tool") {
		await s.edit("new completion");
		await s.done();
		await s.schedule(runner, [s.id]);
	} else s.start(runner);
	await s.wait();
	expect(runner.prompts).toHaveLength(4);
	expect(s.record()?.state).toBe("reviewed");
	expect(s.meta().replacements).toEqual([]);
});

test.each(["automatic", "Review All"])("%s skips only refused snapshots", async (kind) => {
	const sessionId = await workerSession();
	const store = new TodoStore(worktree, sessionId);
	const plan = { workspaceId: WS, sessionId };
	const steps = ["too many paths", "too large", "valid"].map((title) => {
		const id = committedItem(sessionId, title);
		todos.recordAgentChangesRequested({ ...plan, id, autoCycles: 1 });
		store.update(id, {
			status: "done",
			artifacts: Array.from({ length: title === "too many paths" ? 513 : 1 }, (_, i) => ({
				kind: "change" as const,
				path: `${title}-${i}`,
			})),
		});
		return id;
	});
	const large = join(worktree, "too large-0");
	writeFileSync(large, "");
	truncateSync(large, 34 * 1024 * 1024);
	const valid = steps[2] ?? "";
	const failures = captureFailures();
	if (kind === "automatic") await maybeAutoReReview(WS, sessionId, reviewer(), steps);
	else {
		respond();
		expect(await reviewAll(sessionId)).toEqual({ ok: true, total: 1 });
	}
	await settle(sessionId, valid);
	expect(failures.map((p) => p.itemId)).toEqual(steps.slice(0, 2));
	expect(failures.map((p) => p.itemTitle)).toEqual(["too many paths", "too large"]);
	for (const failure of failures)
		expect(failure).toMatchObject({
			...plan,
			errorCode: "RESOURCE_UNAVAILABLE",
			errorDetail: { reason: "review-snapshot", params: { paths: 512, mib: 32 } },
		});
	expect(todos.readReviewMeta(worktree, sessionId).pending).toEqual({});
	expect(todoReviewRecord({ ...plan, id: valid })?.state).toBe("reviewed");
});

test("automatic review and Review All propagate non-snapshot start failures", async () => {
	const s = await revisedStep();
	using start = spyOn(todos, "startTodoReview").mockImplementation(() => {
		throw new Error("sidecar failed");
	});
	await expect(s.schedule(reviewer(), [s.id])).rejects.toThrow("sidecar failed");
	await expect(reviewAll(s.sessionId)).rejects.toThrow("sidecar failed");
	expect(start).toHaveBeenCalledTimes(2);
});
