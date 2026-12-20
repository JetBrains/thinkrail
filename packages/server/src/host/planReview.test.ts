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
import { TodoStore } from "pi-todos/core";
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
	writeFileSync(join(worktree, "a.ts"), "const a = 1;\nconst b = 2;\n");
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

test.each(["host", "tool"])("one follow-up after a tool fix, %s claims first", async (first) => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	const store = new TodoStore(worktree, sessionId);
	store.update(id, { status: "done" });
	const request = () => requestAsWorker(sessionId, id);
	installRequestReviewSeam(verdictRunner(requestChanges));
	const initial = await request();
	if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
	store.update(id, { status: "in_progress" });
	writeFileSync(join(worktree, "a.ts"), "const a = 2;\nconst b = 2;\n");
	const artifacts = [
		{ kind: "commit" as const, sha: "sha1", label: "a" },
		{ kind: "commit" as const, sha: "sha2", label: "fix" },
	];
	store.update(id, { artifacts });
	reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
	const gate = Promise.withResolvers<void>();
	const started = Promise.withResolvers<string>();
	let runs = 0;
	const runner: ReviewRunner = async (_ws, _session, prompt) => {
		runs++;
		started.resolve(prompt);
		await gate.promise;
		return { childSessionId: "child", status: "completed", finalText: approve };
	};
	installRequestReviewSeam(runner);
	await maybeAutoReReview(WS, sessionId, runner);
	expect(itemReviewActive(sessionId, id)).toBe(false);
	store.update(id, { status: "done" });
	const owner = first === "tool" ? request() : undefined;
	await maybeAutoReReview(WS, sessionId, runner);
	try {
		const prompt = await started.promise;
		for (let i = 0; i < 2; i++) {
			const redundant = await request();
			expect(redundant.details).toEqual({ reviewStatus: "pending" });
			expect(redundant.content[0]).toMatchObject({
				text: expect.stringMatching(/wait.*do not retry.*not approval/i),
			});
			expect(itemReviewActive(sessionId, id)).toBe(true);
			expect(todoReviewAutoCycles(ref)).toBe(1);
		}
		expect(prompt).toContain("sha2");
		expect(prompt).toContain("loop bound is wrong");
	} finally {
		gate.resolve();
		await owner;
		await settle(sessionId, id);
	}
	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	expect((await request()).details).toEqual({ reviewStatus: "completed" });
	expect(runs).toBe(1);
	expect((await getReviewSnapshot(WS)).comments).toHaveLength(1);
	store.update(id, { artifacts: [...artifacts, { kind: "commit", sha: "sha3", label: "new" }] });
	await request();
	expect(runs).toBe(2);
});

test.each(["done", "reopened for verification", "paused", "paused and reverted"])(
	"a fix before delivery acknowledgement gets one follow-up (%s)",
	async (state) => {
		const verify = state !== "done";
		const paused = state.startsWith("paused");
		sh(worktree, "init", "-b", "main");
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const gate = Promise.withResolvers<void>();
		const sending = Promise.withResolvers<void>();
		const spy = spyOn(acknowledgements, "ackSend").mockImplementation(async (run) => {
			await run;
			sending.resolve();
			await gate.promise;
		});
		let runs = 0;
		const followUp = verdictRunner(approve, () => runs++);
		try {
			startPlanReview(WS, sessionId, id, verdictRunner(requestChanges));
			await sending.promise;
			const store = new TodoStore(worktree, sessionId);
			store.update(id, {
				status: "done",
				artifacts: [
					{ kind: "commit", sha: "sha1", label: "a" },
					{ kind: "commit", sha: "sha2", label: "fix" },
				],
			});
			await maybeAutoReReview(WS, sessionId, followUp);
			await maybeAutoReReview(WS, sessionId, followUp);
			if (verify) {
				store.update(id, { status: paused ? "pending" : "in_progress" });
				await todos.maybeAttachChangeArtifacts(WS, sessionId);
			}
			expect(runs).toBe(0);
		} finally {
			gate.resolve();
			spy.mockRestore();
			await settle(sessionId, id);
		}
		if (verify) {
			expect(runs).toBe(0);
			const store = new TodoStore(worktree, sessionId);
			if (paused) {
				expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
				store.update(id, { summary: "still paused" });
				expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
			}
			if (state === "paused and reverted")
				store.update(id, { artifacts: [{ kind: "commit", sha: "sha1" }] });
			store.update(id, { status: "done" });
			const ids = await todos.maybeAttachChangeArtifacts(WS, sessionId);
			expect(ids).toEqual([id]);
			await maybeAutoReReview(WS, sessionId, followUp, ids);
			await settle(sessionId, id);
			expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
		}
		expect(runs).toBe(state === "paused and reverted" ? 0 : 1);
		expect(todoReviewRecord({ workspaceId: WS, sessionId, id })?.state).toBe("changes_requested");
	},
);

test("Clear preserves delivered findings for re-review without blocking approval", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	installRequestReviewSeam(verdictRunner(requestChanges));
	await requestAsWorker(sessionId, id);
	await reviews.clearReview(WS);
	let prompt = "";
	installRequestReviewSeam(async (...args) => {
		prompt = args[2];
		return verdictRunner(approve)(...args);
	});
	await requestAsWorker(sessionId, id);
	expect(prompt).toContain("loop bound is wrong");
	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })?.state).toBe("reviewed");
	expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
});

test("reconciliation detects a fix to the same dirty path but not an unchanged reopen", async () => {
	sh(worktree, "init", "-b", "main");
	const sessionId = await workerSession();
	const store = new TodoStore(worktree, sessionId);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "a.ts" }] });
	store.update(id, { status: "done" });
	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges), true);
	await settle(sessionId, id);
	const ref = { workspaceId: WS, sessionId, id };
	const transition = async (status: "done" | "in_progress") => {
		store.update(id, { status });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
	};
	await transition("in_progress");
	await transition("done");
	expect(todos.alreadyAutoReReviewed(ref)).toBe(true);
	await transition("in_progress");
	writeFileSync(join(worktree, "a.ts"), "const a = 2;\nconst b = 2;\n");
	await transition("done");
	expect(todos.alreadyAutoReReviewed(ref)).toBe(false);
	let runs = 0;
	await maybeAutoReReview(
		WS,
		sessionId,
		verdictRunner(approve, () => runs++),
	);
	await settle(sessionId, id);
	expect(runs).toBe(1);
});

test("a blocked path-only re-review can be retried after resolving the finding", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	installRequestReviewSeam(verdictRunner(requestChanges));
	const initial = await requestAsWorker(sessionId, id);
	if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
	new TodoStore(worktree, sessionId).update(id, {
		status: "done",
		artifacts: [{ kind: "change", path: "a.ts" }],
	});
	todos.dropTodoReviewVerdict(ref);
	let runs = 0;
	const runner = verdictRunner(approve, () => runs++);
	await maybeAutoReReview(WS, sessionId, runner);
	await settle(sessionId, id);
	expect(runs).toBe(1);
	expect(todoReviewRecord(ref)).toBeUndefined();
	reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
	installRequestReviewSeam(runner);
	expect((await requestAsWorker(sessionId, id)).details).toMatchObject({ verdict: "approve" });
	expect(runs).toBe(2);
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
	const lock = observeLockQueue(withReviewLock, queued.resolve);
	startPlanReview(WS, sessionId, id, verdictRunner(approve));
	await queued.promise;
	const drain = spyOn(todos, "settleChangeArtifacts").mockImplementationOnce(async () => {
		reviews.resolveCommentFromAgent(sessionId, sent?.id ?? "");
	});
	try {
		await held;
		await settle(sessionId, id);
	} finally {
		drain.mockRestore();
		lock.mockRestore();
	}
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

function failSidecarReads(count: number, suffix = ".reviews.json") {
	const read = fs.readFileSync;
	const fail = (...args: Parameters<typeof read>) => {
		if (String(args[0]).endsWith(suffix) && count-- > 0)
			throw Object.assign(new Error("sidecar unavailable"), { code: "EIO" });
		return read(...args);
	};
	return spyOn(fs, "readFileSync").mockImplementation(fail as typeof read);
}

test("a detached title and cancellation read failure publishes and clears only its own pending mark on recovery", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const sibling = committedItem(sessionId, "other");
	const ref = { workspaceId: WS, sessionId, id };
	todos.startTodoReview({ ...ref, id: sibling });
	const failures: ReviewFailedPayload[] = [];
	setReviewFailedPublisher((p) => failures.push(p));
	startPlanReview(WS, sessionId, id, verdictRunner(approve));
	const spy = failSidecarReads(4);
	try {
		await settle(sessionId, id);
	} finally {
		spy.mockRestore();
		setReviewFailedPublisher(() => {});
	}
	expect(failures).toMatchObject([{ itemId: id, message: "sidecar unavailable" }]);
	expect(Object.keys(todos.readReviewMeta(worktree, sessionId).pending)).toEqual([sibling]);
	expect(todoReviewRecord(ref)).toBeUndefined();
	todos.startTodoReview(ref);
	expect(todos.pendingReviewCurrent(ref)).toBe(true);
});

test.each(["pending", "transferred"])(
	"a failed tool defers cancellation of only its %s review while the sidecar is unreadable",
	async (kind) => {
		const { ref } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		const sibling = committedItem(sessionId, "other");
		todos.startTodoReview({ ...ref, id: sibling });
		todos.recordAgentChangesRequested({ ...ref, autoCycles: 1 });
		let spy: ReturnType<typeof failSidecarReads> | undefined;
		installRequestReviewSeam(async () => {
			if (kind === "transferred") {
				store.update(id, { status: "pending" });
				await todos.maybeAttachChangeArtifacts(WS, sessionId);
				expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);
			}
			spy = failSidecarReads(Infinity);
			throw new DOMException("review aborted", "AbortError");
		});
		try {
			await expect(requestAsWorker(sessionId, id)).rejects.toThrow("review aborted");
		} finally {
			spy?.mockRestore();
		}
		expect(itemReviewActive(sessionId, id)).toBe(false);
		const meta = todos.readReviewMeta(worktree, sessionId);
		expect(Object.keys(meta.pending)).toEqual([sibling]);
		expect(meta.replacements).toEqual([]);
		store.update(id, { status: "done" });
		expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
		todos.startTodoReview(ref);
		expect(todos.pendingReviewCurrent(ref)).toBe(true);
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
	const order: string[] = [];
	const realStart = todos.startTodoReview;
	const settleSpy = spyOn(todos, "settleChangeArtifacts").mockImplementation(async () => {
		order.push("settle");
	});
	const startSpy = spyOn(todos, "startTodoReview").mockImplementation((p) => {
		order.push("start");
		return realStart(p);
	});
	try {
		await requestAsWorker(sessionId, id);
	} finally {
		settleSpy.mockRestore();
		startSpy.mockRestore();
	}

	expect(order[0]).toBe("settle");
	expect(order.indexOf("settle")).toBeLessThan(order.indexOf("start"));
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
		const { ref, edit, done } = await liveStep(false);
		const { sessionId } = ref;
		const gate = Promise.withResolvers<void>();
		const queued = Promise.withResolvers<void>();
		const realLock = withReviewLock;
		const held = realLock(WS, () => gate.promise);
		const lockSpy = observeLockQueue(realLock, queued.resolve);
		let runs = 0;
		try {
			startPlanReview(WS, ref.sessionId, ref.id, async (...args) =>
				verdictRunner(++runs === 1 ? requestChanges : approve)(...args),
			);
			await queued.promise;
			await edit("private task changed before acceptance");
			await done();
		} finally {
			lockSpy.mockRestore();
			gate.resolve();
			await held;
			await settle(ref.sessionId, ref.id);
		}
		expect(runs).toBe(2);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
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

async function liveStep(initialReview = true) {
	sh(worktree, "init", "-b", "main");
	const sessionId = await workerSession();
	const store = new TodoStore(worktree, sessionId);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "change", path: "a.ts" }] });
	store.update(id, { status: "done" });
	const ref = { workspaceId: WS, sessionId, id };
	if (initialReview)
		todos.recordAgentChangesRequested({ ...ref, autoCycles: 1, autoReReviewed: true });
	const edit = async (text: string) => {
		store.update(id, { status: "in_progress" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		writeFileSync(join(worktree, "a.ts"), text);
	};
	const done = async () => {
		store.update(id, { status: "done" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
	};
	return { ref, edit, done };
}

test.each(["approve", "request_changes", "failure"])(
	"a superseded path review discards %s and reviews the new revision once",
	async (stale) => {
		const { ref, edit, done } = await liveStep();
		const { sessionId, id } = ref;
		await edit("revision A");
		await done();
		expect(todoReviewRecord(ref)).toBeUndefined();
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		let runs = 0;
		const runner: ReviewRunner = async (...args) => {
			if (++runs === 1) {
				started.resolve();
				await gate.promise;
				if (stale === "failure") throw new Error("superseded");
				return verdictRunner(stale === "approve" ? approve : requestChanges)(...args);
			}
			expect(todoReviewRecord(ref)).toBeUndefined();
			expect(todoReviewAutoCycles(ref)).toBe(1);
			return verdictRunner(approve)(...args);
		};
		await maybeAutoReReview(WS, sessionId, runner);
		try {
			await started.promise;
			await edit("revision B is newer");
			const reconciling = done();
			// The old child finishes before Git can invalidate its snapshot.
			gate.resolve();
			await reconciling;
			await maybeAutoReReview(WS, sessionId, runner);
		} finally {
			gate.resolve();
			await settle(sessionId, id);
		}
		expect(runs).toBe(2);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect(todos.alreadyAutoReReviewed(ref)).toBe(true);
		expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
	},
);

test.each(["initial", "automatic"])(
	"a superseded %s review waits through reopen for the next completion",
	async (kind) => {
		const automatic = kind === "automatic";
		const { ref, edit, done } = await liveStep(automatic);
		const { sessionId, id } = ref;
		await edit("revision A");
		await done();
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		let runs = 0;
		const runner: ReviewRunner = async (...args) => {
			runs++;
			started.resolve();
			await gate.promise;
			return verdictRunner(approve)(...args);
		};
		if (automatic) await maybeAutoReReview(WS, sessionId, runner);
		else startPlanReview(WS, sessionId, id, runner);
		try {
			await started.promise;
			await edit("revision B");
			if (!automatic) {
				await done();
				await maybeAutoReReview(WS, sessionId, runner, [id]);
				new TodoStore(worktree, sessionId).update(id, { status: "in_progress" });
				await todos.maybeAttachChangeArtifacts(WS, sessionId);
			}
		} finally {
			gate.resolve();
			await settle(sessionId, id);
		}
		expect(runs).toBe(1);
		expect(todoReviewRecord(ref)).toBeUndefined();
		expect(todoReviewAutoCycles(ref)).toBe(automatic ? 1 : undefined);
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);
		await done();
		await maybeAutoReReview(WS, sessionId, runner, [id]);
		await settle(sessionId, id);
		expect(runs).toBe(2);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
	},
);

test.each(["before listing", "during Git decoration"])(
	"Review All skips a deferred replacement reopened %s and reviews the next completed step",
	async (timing) => {
		const { ref, edit, done } = await liveStep(false);
		const { sessionId, id } = ref;
		const completed = committedItem(sessionId, "completed");
		new TodoStore(worktree, sessionId).update(completed, { status: "done" });
		startPlanReview(WS, sessionId, id, async (...args) => {
			await edit("revision B");
			return verdictRunner(approve)(...args);
		});
		await settle(sessionId, id);
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);
		expect(() => todos.startTodoReview(ref)).toThrow("Finish the reopened step first");

		const store = new TodoStore(worktree, sessionId);
		const duringGit = timing === "during Git decoration";
		if (duringGit) store.update(id, { status: "done" });
		const realStatus = git.gitStatus;
		const status = spyOn(git, "gitStatus").mockImplementation(async (workspaceId, scope) => {
			const result = await realStatus(workspaceId, scope);
			if (duringGit && scope?.kind === "uncommitted") store.update(id, { status: "in_progress" });
			return result;
		});
		faux.setResponses([fauxAssistantMessage(approve)]);
		const batch = await handleRequest(
			"todo.reviewAll",
			{ workspaceId: WS, sessionId },
			{ clientKey: "test" },
		).finally(() => status.mockRestore());
		await settle(sessionId, completed);
		expect(batch).toEqual({ ok: true, total: 1 });
		expect(todoReviewRecord({ ...ref, id: completed })?.state).toBe("reviewed");
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);

		await done();
		await maybeAutoReReview(WS, sessionId, verdictRunner(approve), [id]);
		await settle(sessionId, id);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
	},
);

test("Review All preserves a listed replacement that finishes before its new commit attaches", async () => {
	sh(worktree, "init", "-b", "main");
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	const store = new TodoStore(worktree, sessionId);
	todos.recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	const finish = (...shas: string[]) =>
		store.update(id, {
			status: "done",
			artifacts: shas.map((sha) => ({ kind: "commit", sha, label: sha })),
		});
	finish("sha1", "sha2");
	await maybeAutoReReview(
		WS,
		sessionId,
		verdictRunner(approve, () => {
			store.update(id, { status: "in_progress" });
		}),
	);
	await settle(sessionId, id);
	expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);

	const realStatus = git.gitStatus;
	const status = spyOn(git, "gitStatus").mockImplementation(async (workspaceId, scope) => {
		const result = await realStatus(workspaceId, scope);
		if (scope?.kind === "uncommitted") store.update(id, { status: "done" });
		return result;
	});
	const batch = await handleRequest(
		"todo.reviewAll",
		{ workspaceId: WS, sessionId },
		{ clientKey: "test" },
	).finally(() => status.mockRestore());
	await settle(sessionId, id);
	expect(store.get(id)?.status).toBe("done");
	expect(batch).toEqual({ ok: true, total: 0 });
	expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);

	finish("sha1", "sha2", "sha3");
	await maybeAutoReReview(WS, sessionId, verdictRunner(approve), [id]);
	await settle(sessionId, id);
	expect(todoReviewRecord(ref)?.reviewedShas).toEqual(["sha1", "sha2", "sha3"]);
	expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
});

test.each(["button", "tool"])(
	"an initial %s live review cannot approve unchanged bytes after done → pending",
	async (kind) => {
		const { ref, done } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		let observed: string[] | undefined;
		const runner: ReviewRunner = async (...args) => {
			store.update(id, { status: "pending" });
			// The tool end can be observed before settlement, or still be on its way.
			if (kind === "button") {
				await todos.maybeAttachChangeArtifacts(WS, sessionId);
				observed = todos.readReviewMeta(worktree, sessionId).replacements;
			}
			return verdictRunner(approve)(...args);
		};
		if (kind === "button") startPlanReview(WS, sessionId, id, runner);
		else {
			installRequestReviewSeam(runner);
			expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "pending" });
		}
		await settle(sessionId, id);
		if (kind === "button") expect(observed).toEqual([id]);
		expect(todoReviewRecord(ref)).toBeUndefined();
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);
		store.update(id, { status: "in_progress" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		await done();
		await maybeAutoReReview(WS, sessionId, verdictRunner(approve), [id]);
		await settle(sessionId, id);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	},
);

test.each(["tool", "wire"])(
	"%s pending → done after claim release schedules only the reopened replacement without a Git window",
	async (kind) => {
		const { ref } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		const sibling = committedItem(sessionId, "unrelated");
		store.update(sibling, { status: "done" });
		const other = { ...ref, id: sibling };
		todos.startTodoReview({ ...other, autoReReviewed: true });
		store.update(sibling, { artifacts: [{ kind: "commit", sha: "new" }] });
		expect(todos.pendingReviewCurrent(other)).toBe(false);
		const update = async (status: "pending" | "done") => {
			if (kind === "wire") {
				const response = await handleRequest(
					"todo.update",
					{ ...ref, status },
					{ clientKey: "test" },
				);
				expect(response).toEqual(store.get(id));
			} else {
				store.update(id, { status });
				const ids = await todos.maybeAttachChangeArtifacts(WS, sessionId);
				expect(ids).toEqual(status === "done" ? [id] : []);
				if (ids.length) await maybeAutoReReview(WS, sessionId, verdictRunner(approve), ids);
			}
		};
		installRequestReviewSeam(async (...args) => {
			await update("pending");
			expect(todos.readReviewMeta(worktree, sessionId).replacements).toContain(id);
			return verdictRunner(requestChanges)(...args);
		});
		expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "pending" });
		await settle(sessionId, id);
		expect(todoReviewRecord(ref)).toBeUndefined();
		expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
		if (kind === "wire") faux.setResponses([fauxAssistantMessage(approve)]);
		const spy = failSidecarReads(2);
		await update("done").finally(() => spy.mockRestore());
		await settle(sessionId, id);
		expect(todoReviewRecord(ref)).toMatchObject({ state: "reviewed", autoReReviewed: true });
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([sibling]);
		expect(todoReviewRecord(other)).toBeUndefined();
		expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
	},
);

test.each(["tool", "wire", "reverted"])(
	"a delivered live fix paused before completion gets one targeted check on direct done (%s)",
	async (kind) => {
		const { ref, edit } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		installRequestReviewSeam(verdictRunner(requestChanges));
		const initial = await requestAsWorker(sessionId, id);
		if (!isPlanReviewResult(initial.details)) throw new Error("missing initial verdict");
		const fix = todoReviewRecord(ref)?.fix;
		expect(fix?.findingIds.length).toBe(1);
		await edit("new implementation");
		reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
		const update = async (status: "pending" | "done") => {
			if (kind === "wire") {
				await handleRequest("todo.update", { ...ref, status }, { clientKey: "test" });
			} else {
				store.update(id, { status });
				const ids = await todos.maybeAttachChangeArtifacts(WS, sessionId);
				expect(ids).toEqual(status === "done" ? [id] : []);
				if (ids.length) await maybeAutoReReview(WS, sessionId, verdictRunner(approve), ids);
			}
		};
		await update("pending");
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
		if (kind === "reverted") writeFileSync(join(worktree, "a.ts"), "const a = 1;\nconst b = 2;\n");
		if (kind === "wire") faux.setResponses([fauxAssistantMessage(approve)]);
		await update("done");
		await settle(sessionId, id);
		if (kind === "reverted") {
			expect(todoReviewRecord(ref)?.fix).toEqual(fix);
			expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
		} else expect(todoReviewRecord(ref)).toMatchObject({ state: "reviewed", autoReReviewed: true });
		expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
	},
);

async function gitStep() {
	sh(worktree, "init", "-b", "main");
	sh(worktree, "config", "user.email", "t@thinkrail.test");
	sh(worktree, "config", "user.name", "test");
	sh(worktree, "config", "commit.gpgsign", "false");
	const first = git.gitCommitPaths(WS, "step", ["a.ts"]);
	if (!first) throw new Error("commit failed");
	const sessionId = await workerSession();
	const store = new TodoStore(worktree, sessionId);
	const { id } = store.add({ title: "step", artifacts: [{ kind: "commit", sha: first.sha }] });
	return { store, first, id, sessionId };
}

test.each([
	"tool",
	"wire",
	"tool demotion",
	"wire demotion",
	"tool reverted",
	"wire reverted",
	"tool read failure",
	"wire read failure",
])("a committed fix interrupted by %s tracks only its live delta through review", async (kind) => {
	const { store, first, id, sessionId } = await gitStep();
	const ref = { workspaceId: WS, sessionId, id };
	store.update(id, { status: "done" });
	startPlanReview(WS, sessionId, id, verdictRunner(requestChanges), true);
	await settle(sessionId, id);
	const finding = todoReviewRecord(ref)?.fix?.findingIds[0];
	if (!finding) throw new Error("missing delivered finding");
	const tool = async (status: "in_progress" | "done" | "pending", target = id) => {
		store.update(target, { status });
		return todos.maybeAttachChangeArtifacts(WS, sessionId);
	};
	writeFileSync(join(worktree, "before.ts"), "foreign");
	await tool("in_progress");
	writeFileSync(join(worktree, "a.ts"), "fix");
	const resume = kind.endsWith("demotion");
	const target = resume ? store.add({ title: "other" }).id : id;
	const status = resume ? "in_progress" : "pending";
	const wire = kind.startsWith("wire");
	const spy = kind.endsWith("read failure") ? failSidecarReads(2) : undefined;
	try {
		if (wire) await todos.updateTodo({ ...ref, id: target, status });
		else await tool(status, target);
	} finally {
		spy?.mockRestore();
	}
	expect(store.get(id)?.artifacts).toEqual([{ kind: "commit", sha: first.sha }]);
	const reverted = kind.endsWith("reverted");
	if (reverted) writeFileSync(join(worktree, "a.ts"), "const a = 1;\nconst b = 2;\n");
	writeFileSync(join(worktree, "later.ts"), "unrelated");
	if (resume) await tool("in_progress");
	reviews.resolveCommentFromAgent(sessionId, finding);
	let completed: string[] = [];
	if (wire)
		await todos.updateTodo({ ...ref, status: "done" }, (ids) => {
			completed = ids;
		});
	else completed = await tool("done");
	expect(completed).toEqual([id]);
	expect(git.gitHeadSha(WS)).toBe(first.sha);
	expect(store.get(id)?.artifacts).toEqual([
		{ kind: "commit", sha: first.sha },
		...(reverted ? [] : [{ kind: "change" as const, path: "a.ts" }]),
	]);
	if (!resume) expect(todoReviewRecord(ref)?.fix?.completedAt).toBeUndefined();
	expect(todos.alreadyAutoReReviewed(ref)).toBe(reverted);
	const prompts: string[] = [];
	await maybeAutoReReview(
		WS,
		sessionId,
		async (...args) => {
			prompts.push(args[2]);
			if (prompts.length === 1) writeFileSync(join(worktree, "a.ts"), "newer fix");
			return verdictRunner(approve)(...args);
		},
		completed,
	);
	await settle(sessionId, id);
	expect(prompts).toHaveLength(reverted ? 0 : 2);
	for (const prompt of prompts) expect(prompt).toContain("uncommitted paths: a.ts");
	expect(todoReviewRecord(ref)?.state).toBe(reverted ? "changes_requested" : "reviewed");
	if (reverted) expect(todoReviewAutoCycles(ref)).toBe(1);
});

test("pause capture survives a review read outage and filters only provisional paths", async () => {
	const { store, id, sessionId } = await gitStep();
	const ref = { workspaceId: WS, sessionId, id };
	const owned = { kind: "change" as const, path: "a.ts" };
	store.update(id, { status: "done", artifacts: [owned] });
	todos.approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	store.update(id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	writeFileSync(join(worktree, "a.ts"), "temporary");
	writeFileSync(join(worktree, "new.ts"), "new work");
	store.update(id, { status: "pending" });
	const spy = failSidecarReads(2);
	await todos.maybeAttachChangeArtifacts(WS, sessionId).finally(() => spy.mockRestore());
	writeFileSync(join(worktree, "a.ts"), "const a = 1;\nconst b = 2;\n");
	store.update(id, { status: "done" });
	expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
	expect(store.get(id)?.artifacts).toEqual([owned, { kind: "change", path: "new.ts" }]);
	expect(todos.alreadyAutoReReviewed(ref)).toBe(false);
	expect((await todos.listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
});

test.each(["committed", "dirty"])(
	"wire done retries a transient baseline read and reviews the reconciled %s delta",
	async (kind) => {
		const { store, first, id, sessionId } = await gitStep();
		const ref = { workspaceId: WS, sessionId, id };
		store.update(id, { status: "done" });
		todos.startTodoReview({ ...ref, autoReReviewed: true });
		store.update(id, { status: "in_progress" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		writeFileSync(join(worktree, "fix.ts"), "fixed");
		if (kind === "committed") expect(git.gitCommitPaths(WS, "fix", ["fix.ts"])).not.toBeNull();
		faux.setResponses([fauxAssistantMessage(approve)]);
		const spy = failSidecarReads(1, ".baselines.json");
		const result = await handleRequest(
			"todo.update",
			{ ...ref, status: "done" },
			{ clientKey: "test" },
		).finally(() => spy.mockRestore());
		await settle(sessionId, id);
		const head = git.gitHeadSha(WS);
		if (!head) throw new Error("missing HEAD");
		expect(head).not.toBe(first.sha);
		expect(result).toMatchObject({ artifacts: [{ sha: first.sha }, { sha: head }] });
		expect(todoReviewRecord(ref)?.reviewedShas).toEqual([first.sha, head]);
		expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
	},
);

test.each(["disk", "missing"])(
	"wire completion after disposal reattaches before spending replacement demand (%s)",
	async (kind) => {
		if (kind === "disk") setSessionManagerFactory((cwd) => SessionManager.create(cwd));
		try {
			const { ref } = await liveStep(false);
			const { sessionId, id } = ref;
			faux.setResponses([fauxAssistantMessage("ok")]);
			await promptSession(sessionId, "seed chat");
			todos.startTodoReview(ref);
			await handleRequest("todo.update", { ...ref, status: "pending" }, { clientKey: "test" });
			await removeSession(sessionId);
			expect(hasSession(sessionId)).toBe(false);
			if (kind === "disk") faux.setResponses([fauxAssistantMessage(approve)]);
			await handleRequest("todo.update", { ...ref, status: "done" }, { clientKey: "test" });
			await settle(sessionId, id);
			expect(hasSession(sessionId)).toBe(kind === "disk");
			expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual(
				kind === "disk" ? [] : [id],
			);
			expect(todoReviewRecord(ref)?.state).toBe(kind === "disk" ? "reviewed" : undefined);
		} finally {
			setSessionManagerFactory(() => SessionManager.inMemory());
		}
	},
);

test("a wire reopen and unchanged done during automatic commit review discard the original verdict", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	const store = new TodoStore(worktree, sessionId);
	store.update(id, { status: "done", verification: "stale claim" });
	const prompts: string[] = [];
	const runner: ReviewRunner = async (...args) => {
		prompts.push(args[2]);
		if (prompts.length === 1) {
			for (const status of ["in_progress", "done"] as const) {
				await handleRequest("todo.update", { ...ref, status }, { clientKey: "test" });
			}
			return verdictRunner(requestChanges)(...args);
		}
		return verdictRunner(approve)(...args);
	};
	startPlanReview(WS, sessionId, id, runner, true);
	await settle(sessionId, id);
	expect(prompts).toHaveLength(2);
	expect(prompts[0]).toContain("stale claim");
	expect(prompts[1]).not.toContain("stale claim");
	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
});

test.each(["automatic", "tool", "manual", "host-flagged"])(
	"a commit-only %s review handles a reopen and fresh verification without a new SHA",
	async (kind) => {
		sh(worktree, "init", "-b", "main");
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const ref = { workspaceId: WS, sessionId, id };
		const store = new TodoStore(worktree, sessionId);
		if (kind !== "host-flagged") todos.recordAgentChangesRequested({ ...ref, autoCycles: 1 });
		store.update(id, {
			status: "done",
			verification: "original check",
			artifacts: [
				{ kind: "commit", sha: "sha1" },
				{ kind: "commit", sha: "sha2" },
			],
		});
		const prompts: string[] = [];
		const runner: ReviewRunner = async (...args) => {
			prompts.push(args[2]);
			if (prompts.length === 1) {
				store.update(id, { status: kind === "tool" ? "pending" : "in_progress" });
				await todos.maybeAttachChangeArtifacts(WS, sessionId);
				store.update(id, { status: "done", verification: "corrected check" });
				const completed = await todos.maybeAttachChangeArtifacts(WS, sessionId);
				await maybeAutoReReview(WS, sessionId, runner, completed);
			}
			return verdictRunner(approve)(...args);
		};
		if (kind === "tool") {
			installRequestReviewSeam(runner);
			expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "pending" });
		} else if (kind === "automatic") await maybeAutoReReview(WS, sessionId, runner);
		else startPlanReview(WS, sessionId, id, runner, kind === "host-flagged");
		await settle(sessionId, id);
		expect(prompts[0]).toContain("original check");
		expect(prompts).toHaveLength(kind === "manual" ? 1 : 2);
		if (kind !== "manual") expect(prompts[1]).toContain("corrected check");
		expect(todoReviewRecord(ref)).toMatchObject({
			state: "reviewed",
			reviewedShas: ["sha1", "sha2"],
		});
	},
);

test("a reopened commit step demoted to pending rejects stale automatic approval", async () => {
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const ref = { workspaceId: WS, sessionId, id };
	const store = new TodoStore(worktree, sessionId);
	todos.recordAgentChangesRequested({ ...ref, autoCycles: 1 });
	store.update(id, {
		status: "done",
		artifacts: [
			{ kind: "commit", sha: "sha1", label: "a" },
			{ kind: "commit", sha: "sha2", label: "fix" },
		],
	});
	const runner = verdictRunner(approve, () => {
		store.update(id, { status: "in_progress" });
		const other = store.add({ title: "another step" });
		store.update(other.id, { status: "in_progress" });
	});
	await maybeAutoReReview(WS, sessionId, runner);
	await settle(sessionId, id);
	expect(store.get(id)?.status).toBe("pending");
	expect(todoReviewRecord(ref)?.state).toBe("changes_requested");
	expect(todoReviewAutoCycles(ref)).toBe(1);
	expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([id]);
});

test.each(["automatic", "manual"])(
	"a newer commit during %s review respects the pending watermark",
	async (kind) => {
		const sessionId = await workerSession();
		const id = committedItem(sessionId);
		const ref = { workspaceId: WS, sessionId, id };
		const store = new TodoStore(worktree, sessionId);
		const automatic = kind === "automatic";
		todos.recordAgentChangesRequested({ ...ref, autoCycles: 1 });
		const finish = (...shas: string[]) =>
			store.update(id, {
				status: "done",
				artifacts: shas.map((sha) => ({ kind: "commit", sha, label: sha })),
			});
		finish("sha1", "sha2");
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const prompts: string[] = [];
		const runner: ReviewRunner = async (...args) => {
			prompts.push(args[2]);
			started.resolve();
			await gate.promise;
			return verdictRunner(approve)(...args);
		};
		if (automatic) await maybeAutoReReview(WS, sessionId, runner);
		else startPlanReview(WS, sessionId, id, runner);
		try {
			await started.promise;
			finish("sha1", "sha2", "sha3");
			await maybeAutoReReview(WS, sessionId, runner, [id]);
		} finally {
			gate.resolve();
			await settle(sessionId, id);
		}
		expect(prompts).toHaveLength(automatic ? 2 : 1);
		if (automatic) expect(prompts[1]).toContain("sha3");
		expect(todoReviewRecord(ref)?.reviewedShas).toEqual(
			automatic ? ["sha1", "sha2", "sha3"] : ["sha1", "sha2"],
		);
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
	},
);

test.each(["initial", "automatic"])(
	"a queued %s path review superseded before dispatch starts only the replacement child",
	async (kind) => {
		const { ref, edit, done } = await liveStep(kind === "automatic");
		const { sessionId, id } = ref;
		await edit("revision A");
		await done();
		const blocker = committedItem(sessionId, "blocker");
		const gate = Promise.withResolvers<void>();
		startPlanReview(WS, sessionId, blocker, async (...args) => {
			await gate.promise;
			return verdictRunner(approve)(...args);
		});
		let runs = 0;
		const runner = verdictRunner(approve, () => {
			expect(todoReviewAutoCycles(ref)).toBe(kind === "automatic" ? 1 : undefined);
			runs++;
		});
		installRequestReviewSeam(runner);
		try {
			if (kind === "initial") startPlanReview(WS, sessionId, id, runner);
			else await maybeAutoReReview(WS, sessionId, runner);
			expect(itemReviewActive(sessionId, id)).toBe(true);
			await edit("revision B is newer");
			const reconciliation = done();
			expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "pending" });
			await reconciliation;
			expect(todos.readReviewMeta(worktree, sessionId).pending[id]).toBeUndefined();
			await maybeAutoReReview(WS, sessionId, runner);
		} finally {
			gate.resolve();
			await settle(sessionId, blocker);
			await settle(sessionId, id);
		}
		expect(runs).toBe(1);
		expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "completed" });
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	},
);

test("a tool claim waiting for reconciliation does not retry a failed review on release", async () => {
	const { ref, edit, done } = await liveStep();
	const { sessionId, id } = ref;
	await edit("revision A");
	const reconciliation = done();
	let runs = 0;
	const runner = verdictRunner("invalid", () => runs++);
	installRequestReviewSeam(runner);
	const automatic = maybeAutoReReview(WS, sessionId, runner);
	const tool = requestAsWorker(sessionId, id);
	expect(itemReviewActive(sessionId, id)).toBe(true);
	expect(todoReviewRecord(ref)?.autoReReviewed).toBe(true);
	await reconciliation;
	await automatic;
	await expect(tool).rejects.toThrow("valid verdict");
	await settle(sessionId, id);
	expect(runs).toBe(1);
});

test("a tool claim waiting for reconciliation does not retry a blocked approval on release", async () => {
	const { ref, edit, done } = await liveStep(false);
	const { sessionId, id } = ref;
	installRequestReviewSeam(verdictRunner(requestChanges));
	const initial = await requestAsWorker(sessionId, id);
	if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
	await edit("fix");
	const reconciliation = done();
	let runs = 0;
	const runner = verdictRunner(approve, () => runs++);
	installRequestReviewSeam(runner);
	const automatic = maybeAutoReReview(WS, sessionId, runner);
	const tool = requestAsWorker(sessionId, id);
	expect(itemReviewActive(sessionId, id)).toBe(true);
	await reconciliation;
	await automatic;
	expect((await tool).details).toMatchObject({ verdict: "approve", blockedByOpenFindings: 1 });
	await settle(sessionId, id);
	expect(runs).toBe(1);
	expect(todoReviewAutoCycles(ref)).toBe(1);

	reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
	expect((await requestAsWorker(sessionId, id)).details).toMatchObject({ verdict: "approve" });
	expect(runs).toBe(2);
	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
});

test.each(["initial", "follow-up"])(
	"sequential pi tool calls after done deliver a tool-won %s only once",
	async (kind) => {
		const initial = kind === "initial";
		const { ref, edit } = await liveStep(!initial);
		const { sessionId, id } = ref;
		await edit("revision B");
		let runs = 0;
		installRequestReviewSeam(verdictRunner(requestChanges, () => runs++));
		setSessionPublisher(({ event }) => {
			if (todos.isTodoToolEnd(event)) void todos.maybeAttachChangeArtifacts(WS, sessionId);
		});
		try {
			faux.setResponses([
				fauxAssistantMessage([
					fauxToolCall("todo_update", { id, status: "done" }),
					fauxToolCall("request_review", { itemId: id }),
					fauxToolCall("request_review", { itemId: id }),
				]),
				fauxAssistantMessage("finished"),
			]);
			await promptSession(sessionId, "finish and review");
			await settle(sessionId, id);
			expect(runs).toBe(1);
			expect(todoReviewAutoCycles(ref)).toBe(initial ? 1 : 2);
			expect(todoReviewRecord(ref)?.autoReReviewed).toBe(initial ? undefined : true);
			expect((await getReviewSnapshot(WS)).comments).toHaveLength(1);
			if (initial) {
				faux.setResponses([
					fauxAssistantMessage([fauxToolCall("request_review", { itemId: id })]),
					fauxAssistantMessage("finished"),
				]);
				await promptSession(sessionId, "review again");
				expect(runs).toBe(2);
				expect(todoReviewAutoCycles(ref)).toBe(2);
				return;
			}
			const receipt = await requestAsWorker(sessionId, id);
			expect(receipt.details).toEqual({ reviewStatus: "completed" });
			expect(receipt.content[0]).toMatchObject({
				text: expect.stringMatching(/previous review instructions.*do not retry.*not approval/i),
			});
		} finally {
			setSessionPublisher(() => {});
		}
	},
);

test("pi plan summary does not retry a failed reviewer on an unchanged done revision", async () => {
	const { ref, edit } = await liveStep();
	const { sessionId, id } = ref;
	await edit("revision B");
	let runs = 0;
	const runner = verdictRunner("invalid", () => runs++);
	installRequestReviewSeam(runner);
	const hooks: Promise<void>[] = [];
	const revisions: string[][] = [];
	setSessionPublisher(({ event }) => {
		if (!todos.isTodoToolEnd(event)) return;
		hooks.push(
			todos.maybeAttachChangeArtifacts(WS, sessionId).then(async (ids) => {
				revisions.push(ids);
				await maybeAutoReReview(WS, sessionId, runner, ids);
			}),
		);
	});
	try {
		faux.setResponses([
			fauxAssistantMessage([
				fauxToolCall("todo_update", { id, status: "done" }),
				fauxToolCall("request_review", { itemId: id }),
			]),
			fauxAssistantMessage([fauxToolCall("todo_plan_summary", { summary: "Finished" })]),
			fauxAssistantMessage("finished"),
		]);
		await promptSession(sessionId, "finish and review");
		await Promise.all(hooks);
		await settle(sessionId, id);
		expect(revisions).toEqual([[id], []]);
		const store = new TodoStore(worktree, sessionId);
		store.update(id, { status: "pending" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		await maybeAutoReReview(WS, sessionId, runner, [committedItem(sessionId, "other step")]);
		store.update(id, { status: "done" });
		expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
		expect(runs).toBe(1);
		await expect(requestAsWorker(sessionId, id)).rejects.toThrow("valid verdict");
		expect(runs).toBe(2);
	} finally {
		setSessionPublisher(() => {});
	}
});

test.each(["failed", "blocked"])(
	"a %s initial pi request can retry in the same response",
	async (kind) => {
		const { ref } = await liveStep(false);
		const { sessionId, id } = ref;
		if (kind === "blocked") {
			installRequestReviewSeam(verdictRunner(requestChanges));
			await requestAsWorker(sessionId, id);
		}
		let runs = 0;
		installRequestReviewSeam(async (...args) => {
			runs++;
			return verdictRunner(kind === "failed" && runs === 1 ? "invalid" : approve)(...args);
		});
		faux.setResponses([
			fauxAssistantMessage([
				fauxToolCall("todo_update", { id, status: "done" }),
				fauxToolCall("request_review", { itemId: id }),
				fauxToolCall("request_review", { itemId: id }),
			]),
			fauxAssistantMessage("finished"),
		]);
		await promptSession(sessionId, "retry");
		expect(runs).toBe(2);
		expect(todoReviewRecord(ref)?.state).toBe(kind === "failed" ? "reviewed" : "changes_requested");
	},
);

test.each([
	"approval",
	"outstanding round",
	"closure I/O",
	"eligibility I/O",
	"settlement I/O",
	"receipt I/O",
	"legacy",
])("identical dirty bytes retain the watermark even through a rewrite (%s)", async (kind) => {
	const { ref, edit, done } = await liveStep();
	const { sessionId, id } = ref;
	if (kind === "approval") todos.approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	if (kind === "legacy") {
		const path = new TodoStore(worktree, sessionId).file.replace(/\.json$/, ".reviews.json");
		const file = JSON.parse(fs.readFileSync(path, "utf8"));
		delete file.items[id].liveFingerprint;
		writeFileSync(path, JSON.stringify(file));
	}
	const before = todoReviewRecord(ref);
	await edit("const a = 1;\nconst b = 2;\n");
	let failures = 0;
	const stat = fs.lstatSync;
	const probe = (...args: Parameters<typeof stat>) => {
		if (String(args[0]).endsWith("a.ts") && failures > 0) {
			failures--;
			throw new Error("cannot read live file");
		}
		return stat(...args);
	};
	const spy = spyOn(fs, "lstatSync").mockImplementation(probe as typeof stat);
	let runs = 0;
	const runner = verdictRunner(requestChanges, () => runs++);
	try {
		if (kind === "closure I/O") failures = 2;
		await done();
		if (kind === "eligibility I/O") failures = 2;
		if (kind === "settlement I/O") {
			todos.startTodoReview(ref);
			failures = 2;
			expect(() => todos.pendingReviewCurrent(ref)).toThrow("Cannot snapshot");
			todos.cancelTodoReview(ref);
		}
		await maybeAutoReReview(WS, sessionId, runner, [id]);
		await settle(sessionId, id);
		if (kind === "receipt I/O") {
			installRequestReviewSeam(runner);
			failures = 2;
			await expect(requestAsWorker(sessionId, id)).rejects.toThrow("Cannot snapshot");
		}
	} finally {
		spy.mockRestore();
	}
	expect(failures).toBe(0);
	if (kind !== "legacy") {
		installRequestReviewSeam(runner);
		expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "completed" });
	} else expect(todos.alreadyAutoReReviewed(ref)).toBe(false);
	expect(runs).toBe(0);
	expect(todoReviewRecord(ref)).toEqual(before);
	expect(todoReviewAutoCycles(ref)).toBe(kind === "approval" ? undefined : 1);
	expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
});

test("an edit before a pause invalidates a live approval independently of the resumed baseline", async () => {
	const { ref, edit, done } = await liveStep(false);
	const { sessionId, id } = ref;
	const store = new TodoStore(worktree, sessionId);
	todos.approveTodoReview({ ...ref, autoReReviewed: true }, "agent");
	await edit("new content");
	const other = store.add({ title: "pause" });
	store.update(other.id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	expect(store.get(id)?.status).toBe("pending");
	expect((await todos.listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
	store.update(id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	await done();
	expect(store.get(id)?.artifacts).toEqual([{ kind: "change", path: "a.ts" }]);
	expect((await todos.listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
	installRequestReviewSeam(verdictRunner(approve));
	expect((await requestAsWorker(sessionId, id)).details).toMatchObject({ verdict: "approve" });
});

test.each(["initial", "automatic"])(
	"external edits during %s live review discard approval and replace once",
	async (kind) => {
		const { ref } = await liveStep(false);
		const { sessionId, id } = ref;
		let runs = 0;
		const runner = verdictRunner(approve, () => {
			if (++runs === 1) writeFileSync(join(worktree, "a.ts"), "external edit");
		});
		startPlanReview(WS, sessionId, id, runner, kind === "automatic");
		await settle(sessionId, id);
		expect(runs).toBe(2);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect(todos.alreadyAutoReReviewed(ref)).toBe(true);
		writeFileSync(join(worktree, "a.ts"), "another external edit");
		expect(todos.alreadyAutoReReviewed(ref)).toBe(false);
		expect((await todos.listTodos(ref)).todos[0]?.review?.state).toBe("unreviewed");
	},
);

test.each(["automatic", "tool", "failure"])(
	"a resolved verification-only second fix earns one follow-up (%s)",
	async (kind) => {
		const { ref, edit, done } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		installRequestReviewSeam(verdictRunner(requestChanges));
		const initial = await requestAsWorker(sessionId, id);
		if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
		await edit("revision B");
		reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
		await done();
		if (kind === "automatic") {
			await maybeAutoReReview(WS, sessionId, verdictRunner(requestChanges), [id]);
			await settle(sessionId, id);
		} else await requestAsWorker(sessionId, id);
		const second = (await getReviewSnapshot(WS)).comments.find((c) => c.status === "sent");
		if (!second) throw new Error("missing second verdict");
		expect(todoReviewAutoCycles(ref)).toBe(2);
		expect(todos.alreadyAutoReReviewed(ref)).toBe(true);
		let runs = 0;
		const runner: ReviewRunner = async (...args) => {
			runs++;
			expect(args[2]).toContain("fresh check passed");
			return verdictRunner(kind === "failure" ? "invalid" : approve)(...args);
		};
		installRequestReviewSeam(runner);
		const reopen = async () => {
			store.update(id, { status: "in_progress" });
			await todos.maybeAttachChangeArtifacts(WS, sessionId);
		};
		await reopen();
		await done();
		await maybeAutoReReview(WS, sessionId, runner, [id]);
		await settle(sessionId, id);
		expect(runs).toBe(0);
		await reopen();
		if (kind === "automatic") await reviews.clearReview(WS);
		reviews.resolveCommentFromAgent(sessionId, second.id, "checked");
		store.update(id, { status: "done", verification: "fresh check passed" });
		const completed = await todos.maybeAttachChangeArtifacts(WS, sessionId);
		expect(completed).toEqual([id]);
		const tool = kind === "tool" ? requestAsWorker(sessionId, id) : undefined;
		await maybeAutoReReview(WS, sessionId, runner, completed);
		if (tool) expect((await tool).details).toMatchObject({ verdict: "approve" });
		await settle(sessionId, id);
		await reopen();
		await done();
		await maybeAutoReReview(WS, sessionId, runner, [id]);
		await settle(sessionId, id);
		expect(runs).toBe(1);
		if (kind === "failure") {
			expect(todoReviewAutoCycles(ref)).toBe(2);
			installRequestReviewSeam(verdictRunner(approve));
			expect((await requestAsWorker(sessionId, id)).details).toMatchObject({ verdict: "approve" });
		} else {
			expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "completed" });
		}
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	},
);

test.each(["resolved", "dismissed"] as const)(
	"a human-%s last finding cannot verify an unchanged window, but a later delta still qualifies",
	async (status) => {
		const { ref } = await liveStep(false);
		const { sessionId, id } = ref;
		const store = new TodoStore(worktree, sessionId);
		const live = status === "resolved";
		if (!live) store.update(id, { artifacts: [{ kind: "commit", sha: "sha1" }] });
		installRequestReviewSeam(verdictRunner(requestChanges));
		const initial = await requestAsWorker(sessionId, id);
		if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
		await handleRequest(
			"review.commentUpdate",
			{ workspaceId: WS, id: initial.details.findings[0]?.id ?? "", status },
			{ clientKey: "test" },
		);
		expect(todoReviewRecord(ref)).toBeUndefined();
		expect(todoReviewAutoCycles(ref)).toBe(1);
		let runs = 0;
		const runner = verdictRunner(approve, () => runs++);
		const complete = async (change: boolean) => {
			store.update(id, { status: "in_progress" });
			await todos.maybeAttachChangeArtifacts(WS, sessionId);
			if (change) {
				if (live) writeFileSync(join(worktree, "a.ts"), "real fix");
				else
					store.update(id, {
						artifacts: [
							{ kind: "commit", sha: "sha1" },
							{ kind: "commit", sha: "sha2" },
						],
					});
			}
			store.update(id, { status: "done" });
			const completed = await todos.maybeAttachChangeArtifacts(WS, sessionId);
			expect(completed).toEqual([id]);
			await maybeAutoReReview(WS, sessionId, runner, completed);
			await settle(sessionId, id);
		};
		await complete(false);
		expect(runs).toBe(0);
		expect(todoReviewRecord(ref)).toBeUndefined();
		await complete(true);
		expect(runs).toBe(1);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	},
);

test.each(["before", "after"])(
	"worker verification of round B survives dismissing round A %s resolving B",
	async (order) => {
		const { ref, done } = await liveStep(false);
		const { sessionId, id } = ref;
		installRequestReviewSeam(verdictRunner(requestChanges));
		const finding = async () => {
			const { details } = await requestAsWorker(sessionId, id);
			if (!isPlanReviewResult(details) || !details.findings[0]) throw new Error("missing finding");
			return details.findings[0].id;
		};
		const first = await finding();
		const second = await finding();
		expect(todoReviewRecord(ref)?.fix?.findingIds).toEqual([second]);
		new TodoStore(worktree, sessionId).update(id, { status: "in_progress" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		const dismiss = () =>
			handleRequest(
				"review.commentUpdate",
				{ workspaceId: WS, id: first, status: "dismissed" },
				{ clientKey: "test" },
			);
		if (order === "before") await dismiss();
		reviews.resolveCommentFromAgent(sessionId, second);
		if (order === "after") {
			await dismiss();
			expect(todoReviewRecord(ref)).toBeUndefined();
		}
		await done();
		let runs = 0;
		const runner = verdictRunner(approve, () => {
			runs++;
			expect(
				todos.readReviewMeta(worktree, sessionId).droppedWatermarks?.[id]?.fix,
			).toBeUndefined();
		});
		await maybeAutoReReview(WS, sessionId, runner, [id]);
		await settle(sessionId, id);
		expect(runs).toBe(1);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
	},
);

test("a transient sidecar read failure after verified completion still starts automatic review", async () => {
	const { ref, done } = await liveStep(false);
	const { sessionId, id } = ref;
	installRequestReviewSeam(verdictRunner(requestChanges));
	const initial = await requestAsWorker(sessionId, id);
	if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
	new TodoStore(worktree, sessionId).update(id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
	await done();
	expect(todoReviewRecord(ref)?.fix?.completedAt).toBeNumber();
	const read = fs.readFileSync;
	let failed = false;
	const failOnce = (...args: Parameters<typeof read>) => {
		if (!failed && String(args[0]).endsWith(".reviews.json")) {
			failed = true;
			throw new Error("failed review read");
		}
		return read(...args);
	};
	const spy = spyOn(fs, "readFileSync").mockImplementation(failOnce as typeof read);
	await maybeAutoReReview(WS, sessionId, verdictRunner(approve), [id]).finally(() =>
		spy.mockRestore(),
	);
	await settle(sessionId, id);
	expect(failed).toBe(true);
	expect(todoReviewRecord(ref)?.state).toBe("reviewed");
});

test.each(["committed", "verification-only"])(
	"a %s fix reaches automatic review after a transient review-sidecar rename failure",
	async (kind) => {
		const { store, first, id, sessionId } = await gitStep();
		store.update(id, { status: "done" });
		installRequestReviewSeam(verdictRunner(requestChanges));
		const initial = await requestAsWorker(sessionId, id);
		if (!isPlanReviewResult(initial.details)) throw new Error("missing first verdict");
		store.update(id, { status: "in_progress" });
		await todos.maybeAttachChangeArtifacts(WS, sessionId);
		const ref = { workspaceId: WS, sessionId, id };
		const fix = todoReviewRecord(ref)?.fix;
		const finding = initial.details.findings[0];
		if (!fix || !finding) throw new Error("missing delivered round");
		expect(fix.findingIds).toEqual([finding.id]);
		if (kind === "committed") writeFileSync(join(worktree, "a.ts"), "fixed");
		reviews.resolveCommentFromAgent(sessionId, finding.id);
		store.update(id, { status: "done", verification: "fresh check passed" });
		const rename = fs.renameSync;
		let failed = false;
		const spy = spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (!failed && String(to).endsWith(".reviews.json")) {
				failed = true;
				throw new Error("failed review write");
			}
			rename(from, to);
		});
		const completed = await todos
			.maybeAttachChangeArtifacts(WS, sessionId)
			.finally(() => spy.mockRestore());
		expect(failed).toBe(true);
		expect(completed).toEqual([id]);
		expect(todoReviewRecord(ref)?.fix).toEqual({ ...fix, completedAt: expect.any(Number) });
		const head = git.gitHeadSha(WS);
		if (!head) throw new Error("missing HEAD");
		if (kind === "committed") expect(head).not.toBe(first.sha);
		else expect(head).toBe(first.sha);
		let runs = 0;
		const runner: ReviewRunner = async (...args) => {
			runs++;
			expect(args[2]).toContain("fresh check passed");
			expect(todoReviewRecord(ref)?.fix).toBeUndefined();
			return verdictRunner(approve)(...args);
		};
		await maybeAutoReReview(WS, sessionId, runner, completed);
		await settle(sessionId, id);
		expect(runs).toBe(1);
		expect(todoReviewRecord(ref)?.reviewedShas).toEqual(
			kind === "committed" ? [first.sha, head] : [first.sha],
		);
		expect(todos.alreadyAutoReReviewed(ref)).toBe(true);
	},
);

test("a summary alone cannot verify a delivered round; terminal rounds do not restart", async () => {
	const { ref } = await liveStep(false);
	const { sessionId, id } = ref;
	const store = new TodoStore(worktree, sessionId);
	installRequestReviewSeam(verdictRunner(requestChanges));
	const initial = await requestAsWorker(sessionId, id);
	if (!isPlanReviewResult(initial.details)) throw new Error("missing initial verdict");
	reviews.resolveCommentFromAgent(sessionId, initial.details.findings[0]?.id ?? "");
	store.update(id, { summary: "updated" });
	expect(await todos.maybeAttachChangeArtifacts(WS, sessionId)).toEqual([]);
	let runs = 0;
	const runner = verdictRunner(approve, () => runs++);
	await maybeAutoReReview(WS, sessionId, runner);
	await settle(sessionId, id);
	expect(runs).toBe(0);
	updateConfig({ reviewAutoFix: false });
	await requestAsWorker(sessionId, id);
	expect(todoReviewAutoCycles(ref)).toBe(AUTO_CYCLES_TERMINAL);
	store.update(id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	store.update(id, { status: "done" });
	const completed = await todos.maybeAttachChangeArtifacts(WS, sessionId);
	await maybeAutoReReview(WS, sessionId, runner, completed);
	await settle(sessionId, id);
	expect(runs).toBe(0);
});

test.each(["caller", "child", "throw"])("%s cancellation beats live supersession", async (kind) => {
	const { ref, edit, done } = await liveStep(false);
	const { sessionId, id } = ref;
	const controller = new AbortController();
	let runs = 0;
	installRequestReviewSeam(async (...args) => {
		if (++runs > 1) return verdictRunner(approve)(...args);
		if (kind === "child") {
			await edit("reopened");
			await done();
			return { childSessionId: "child", status: "aborted" };
		}
		writeFileSync(join(worktree, "a.ts"), "external edit");
		if (kind === "throw") throw new DOMException("aborted", "AbortError");
		controller.abort(new Error("caller cancelled"));
		return verdictRunner(approve)(...args);
	});
	await expect(requestAsWorker(sessionId, id, controller.signal)).rejects.toThrow(
		/aborted|cancelled/,
	);
	await settle(sessionId, id);
	expect(runs).toBe(1);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todos.readReviewMeta(worktree, sessionId)).toMatchObject({
		pending: {},
		replacements: [],
	});
});

test.each(["button", "tool"])(
	"a changing file exhausts one immediate %s replacement and keeps demand",
	async (kind) => {
		const { ref, edit, done } = await liveStep(false);
		const { sessionId, id } = ref;
		const failures: ReviewFailedPayload[] = [];
		let runs = 0;
		const runner = verdictRunner(approve, () => {
			if (++runs <= 3) writeFileSync(join(worktree, "a.ts"), `generated ${runs}`);
		});
		setReviewFailedPublisher((p) => failures.push(p));
		try {
			if (kind === "tool") {
				installRequestReviewSeam(runner);
				expect((await requestAsWorker(sessionId, id)).details).toEqual({ reviewStatus: "pending" });
			} else startPlanReview(WS, sessionId, id, runner);
			await settle(sessionId, id);
		} finally {
			setReviewFailedPublisher(() => {});
		}
		expect(runs).toBe(2);
		expect(failures).toMatchObject([
			{ itemId: id, errorCode: "RESOURCE_UNAVAILABLE", errorDetail: { reason: "review-unstable" } },
		]);
		expect(todoReviewRecord(ref)).toBeUndefined();
		expect(todoReviewAutoCycles(ref)).toBeUndefined();
		expect(todos.readReviewMeta(worktree, sessionId)).toMatchObject({
			pending: {},
			replacements: [id],
		});
		if (kind === "tool") {
			await edit("new completion");
			await done();
			await maybeAutoReReview(WS, sessionId, runner, [id]);
		} else startPlanReview(WS, sessionId, id, runner);
		await settle(sessionId, id);
		expect(runs).toBe(4);
		expect(todoReviewRecord(ref)?.state).toBe("reviewed");
		expect(todos.readReviewMeta(worktree, sessionId).replacements).toEqual([]);
	},
);

test.each(["automatic", "Review All"])(
	"%s skips only refused snapshots and reviews later siblings",
	async (kind) => {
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
		const failures: ReviewFailedPayload[] = [];
		setReviewFailedPublisher((p) => failures.push(p));
		try {
			if (kind === "automatic")
				await maybeAutoReReview(WS, sessionId, verdictRunner(approve), steps);
			else {
				faux.setResponses([fauxAssistantMessage(approve)]);
				const batch = await handleRequest("todo.reviewAll", plan, { clientKey: "test" });
				expect(batch).toEqual({ ok: true, total: 1 });
			}
			await settle(sessionId, valid);
		} finally {
			setReviewFailedPublisher(() => {});
		}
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
	},
);

test("automatic review and Review All propagate non-snapshot start failures", async () => {
	const { ref, edit, done } = await liveStep();
	await edit("new revision");
	await done();
	const spy = spyOn(todos, "startTodoReview").mockImplementation(() => {
		throw new Error("sidecar failed");
	});
	try {
		await expect(
			maybeAutoReReview(WS, ref.sessionId, verdictRunner(approve), [ref.id]),
		).rejects.toThrow("sidecar failed");
		await expect(handleRequest("todo.reviewAll", ref, { clientKey: "test" })).rejects.toThrow(
			"sidecar failed",
		);
	} finally {
		spy.mockRestore();
	}
});

test("an outdated round A finding does not block verification of the worker-resolved round B", async () => {
	sh(worktree, "init", "-b", "main");
	const sessionId = await workerSession();
	const id = committedItem(sessionId);
	const store = new TodoStore(worktree, sessionId);
	store.update(id, { status: "done" });
	installRequestReviewSeam(verdictRunner(requestChanges));
	await requestAsWorker(sessionId, id);
	writeFileSync(join(worktree, "a.ts"), "replacement content\n");
	store.update(id, {
		artifacts: [
			{ kind: "commit", sha: "sha1" },
			{ kind: "commit", sha: "sha2" },
		],
	});
	const second = await requestAsWorker(sessionId, id);
	if (!isPlanReviewResult(second.details)) throw new Error("missing second verdict");
	expect((await getReviewSnapshot(WS)).comments[0]).toMatchObject({
		status: "sent",
		anchorState: "outdated",
	});
	store.update(id, { status: "in_progress" });
	await todos.maybeAttachChangeArtifacts(WS, sessionId);
	reviews.resolveCommentFromAgent(sessionId, second.details.findings[0]?.id ?? "");
	store.update(id, { status: "done" });
	const completed = await todos.maybeAttachChangeArtifacts(WS, sessionId);
	let runs = 0;
	await maybeAutoReReview(
		WS,
		sessionId,
		verdictRunner(approve, () => runs++),
		completed,
	);
	await settle(sessionId, id);
	expect(runs).toBe(1);
	expect(todoReviewRecord({ workspaceId: WS, sessionId, id })?.state).toBe("reviewed");
});

test("a queued replacement honors the original caller's cancellation before dispatch", async () => {
	const { ref } = await liveStep(false);
	const { sessionId, id } = ref;
	const blocker = committedItem(sessionId, "blocker");
	const controller = new AbortController();
	const gate = Promise.withResolvers<void>();
	let runs = 0;
	installRequestReviewSeam(
		verdictRunner(approve, () => {
			if (++runs !== 1) return;
			writeFileSync(join(worktree, "a.ts"), "changed");
			startPlanReview(WS, sessionId, blocker, async (...args) => {
				await gate.promise;
				return verdictRunner(approve)(...args);
			});
		}),
	);
	try {
		await requestAsWorker(sessionId, id, controller.signal);
		expect(itemReviewActive(sessionId, id)).toBe(true);
		controller.abort();
	} finally {
		gate.resolve();
		await settle(sessionId, blocker);
		await settle(sessionId, id);
	}
	expect(runs).toBe(1);
	expect(todoReviewRecord(ref)).toBeUndefined();
	expect(todos.readReviewMeta(worktree, sessionId)).toMatchObject({
		pending: {},
		replacements: [],
	});
});
