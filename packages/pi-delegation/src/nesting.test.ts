import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
} from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	type InlineExtension,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	type ChildAttachmentContext,
	type ChildHandle,
	createDelegationService,
	createRunLimiter,
	type DelegationBindings,
	delegationSessionDir,
	type LifecycleEvent,
} from "../index";

function fauxCore(id: string) {
	return createFauxCore({
		provider: id,
		api: id,
		models: [
			{
				id,
				name: id,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 4096,
			},
		],
		tokensPerSecond: 4000,
	});
}

const childFaux = fauxCore("nestchild");
const grandFaux = fauxCore("nestgrand");

const tmpDirs: string[] = [];
function tmpDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

let priorAgentDir: string | undefined;
let priorOffline: string | undefined;
let runtime: ModelRuntime;
let parent: AgentSession;
let parentCwd: string;
let delegationRoot: string;

beforeAll(async () => {
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = tmpDir("pi-nesting-agentdir-");
	priorOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	for (const core of [childFaux, grandFaux])
		runtime.registerProvider(core.provider, {
			api: core.api,
			baseUrl: "http://faux.local",
			apiKey: "faux",
			streamSimple: core.streamSimple,
			models: core.models,
		});
	parentCwd = tmpDir("pi-nesting-parent-");
	const model = runtime.getModel("nestchild", "nestchild");
	if (!model) throw new Error("faux model not registered");
	parent = (
		await createAgentSession({
			cwd: parentCwd,
			modelRuntime: runtime,
			sessionManager: SessionManager.inMemory(parentCwd),
			settingsManager: SettingsManager.inMemory({}),
			model,
		})
	).session;
	delegationRoot = tmpDir("pi-nesting-root-");
});

afterAll(() => {
	parent?.dispose();
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function nestedService(bindings: Partial<DelegationBindings> = {}) {
	const events: LifecycleEvent[] = [];
	const service = createDelegationService({
		resolveParent: (id) =>
			id === parent.sessionId
				? { cwd: parentCwd, model: parent.model, thinkingLevel: parent.thinkingLevel }
				: undefined,
		delegationRoot,
		scope: "ws-nest",
		modelRuntime: runtime,
		...bindings,
	});
	service.onLifecycle((event) => events.push(event));
	return { service, events };
}

function spec(parentSessionId: string, provider = "nestchild", extensions = false) {
	return {
		parent: parentSessionId,
		visibility: "hidden" as const,
		info: { createdBy: "tool:Agent", roleName: provider },
		session: {
			systemPrompt: "Test node.",
			tools: [] as string[],
			model: { provider, id: provider },
			...(extensions ? { extensions: true } : {}),
		},
	};
}

function held(text: string) {
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let markStarted = () => {};
	const started = new Promise<void>((resolve) => {
		markStarted = resolve;
	});
	const factory: FauxResponseFactory = async (_context, options) => {
		markStarted();
		await Promise.race([
			released,
			new Promise<void>((resolve) =>
				options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
			),
		]);
		return fauxAssistantMessage(text);
	};
	return { factory, release, started };
}

async function family(service: ReturnType<typeof nestedService>["service"]) {
	const child = await service.createChild(spec(parent.sessionId));
	const grandchild = await service.createChild(spec(child.sessionId, "nestgrand"));
	return { child, grandchild };
}

test("a live child can parent a grandchild that records depth, root and its lineage directory", async () => {
	const { service, events } = nestedService();
	const { child, grandchild } = await family(service);
	try {
		expect(child.record).toMatchObject({ depth: 1, rootSessionId: parent.sessionId });
		expect(grandchild.record).toMatchObject({
			depth: 2,
			rootSessionId: parent.sessionId,
			parentSessionId: child.sessionId,
		});
		expect(dirname(grandchild.record.sessionFile)).toBe(
			delegationSessionDir(delegationRoot, "ws-nest", child.sessionId),
		);
		expect(service.childrenOf(child.sessionId).map((c) => c.sessionId)).toEqual([
			grandchild.sessionId,
		]);
		grandFaux.setResponses([fauxAssistantMessage("GRAND_DONE")]);
		const outcome = await grandchild.runQueued("Answer.");
		expect(outcome.finalText).toBe("GRAND_DONE");
		const grandEvents = events.filter(
			(event) => event.type !== "child-created" && event.sessionId === grandchild.sessionId,
		);
		expect(grandEvents.map((event) => event.type)).toEqual([
			"run-queued",
			"run-started",
			"run-progress",
			"run-terminal",
		]);
		for (const event of grandEvents)
			expect(event).toMatchObject({
				rootSessionId: parent.sessionId,
				parentSessionId: child.sessionId,
			});
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});

test("a grandchild of a disposed child or an unknown node is refused", async () => {
	const { service } = nestedService();
	const child = await service.createChild(spec(parent.sessionId));
	await child.dispose();
	await expect(service.createChild(spec(child.sessionId, "nestgrand"))).rejects.toMatchObject({
		code: "unknown-parent",
	});
});

test("stopping a node stops its subtree first with the same reason; the first reason wins", async () => {
	const { service } = nestedService();
	const { child, grandchild } = await family(service);
	const second = await service.createChild(spec(child.sessionId, "nestgrand"));
	try {
		const childTurn = held("CHILD");
		const grandTurn = held("GRAND");
		const secondTurn = held("SECOND");
		childFaux.setResponses([childTurn.factory]);
		grandFaux.setResponses([grandTurn.factory, secondTurn.factory]);
		const childRun = child.runQueued("Work.");
		await childTurn.started;
		const grandRun = grandchild.runQueued("Dig.");
		await grandTurn.started;
		const secondRun = second.runQueued("Dig more.");
		await secondTurn.started;
		void second.abort("time-limit");
		await child.abort("user");
		const [childOutcome, grandOutcome, secondOutcome] = await Promise.all([
			childRun,
			grandRun,
			secondRun,
		]);
		expect(childOutcome).toMatchObject({ status: "aborted", details: { abortReason: "user" } });
		expect(grandOutcome).toMatchObject({ status: "aborted", details: { abortReason: "user" } });
		expect(secondOutcome.details.abortReason).toBe("time-limit");
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});

test("a descendant still running when its parent's run settles is cancelled as parent-finished", async () => {
	const { service } = nestedService();
	const { child, grandchild } = await family(service);
	try {
		const childTurn = held("CHILD_DONE");
		const grandTurn = held("NEVER");
		childFaux.setResponses([childTurn.factory]);
		grandFaux.setResponses([grandTurn.factory]);
		const childRun = child.runQueued("Work.");
		await childTurn.started;
		const grandRun = grandchild.runQueued("Background dig.");
		await grandTurn.started;
		childTurn.release();
		expect((await childRun).status).toBe("completed");
		const grandOutcome = await grandRun;
		expect(grandOutcome).toMatchObject({
			status: "aborted",
			details: { abortReason: "parent-finished" },
		});
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});

test("disposing a node disposes its descendants first", async () => {
	const { service, events } = nestedService();
	const { child, grandchild } = await family(service);
	await child.dispose();
	expect(service.findChild(grandchild.sessionId)).toBeUndefined();
	const disposed = events.flatMap((event) =>
		event.type === "child-disposed" ? [event.sessionId] : [],
	);
	expect(disposed).toEqual([grandchild.sessionId, child.sessionId]);
	const grandDisposed = events.find(
		(event) => event.type === "child-disposed" && event.sessionId === grandchild.sessionId,
	);
	expect(grandDisposed).toMatchObject({ rootSessionId: parent.sessionId });
});

test("host attachments load between the curated and installed sets and close after descendants", async () => {
	const order: string[] = [];
	const contexts: ChildAttachmentContext[] = [];
	const views: unknown[] = [];
	const signals: (AbortSignal | undefined)[] = [];
	const marker =
		(name: string): InlineExtension =>
		(pi) => {
			order.push(`load:${name}`);
			pi.on("agent_start", () => {
				const ctx = contexts.at(-1);
				signals.push(ctx?.runSignal());
			});
		};
	const { service, events } = nestedService({
		childExtensionFactories: [marker("curated")],
		childInstalledExtensionFactories: [marker("installed")],
		attachChild: (ctx) => {
			contexts.push(ctx);
			views.push(ctx.view());
			return [
				{
					factories: [marker(`attachment-${ctx.depth}`)],
					close: () => {
						order.push(`close:${ctx.depth}`);
						const alive = service.findChild(ctx.sessionId) !== undefined;
						order.push(`alive:${ctx.depth}:${alive}`);
					},
				},
			];
		},
	});
	service.onLifecycle((event) => {
		if (event.type === "child-disposed") order.push(`disposed:${event.sessionId}`);
	});
	const child = await service.createChild(spec(parent.sessionId, "nestchild", true));
	const grandchild = await service.createChild(spec(child.sessionId, "nestgrand", true));
	try {
		expect(order).toEqual([
			"load:curated",
			"load:attachment-1",
			"load:installed",
			"load:curated",
			"load:attachment-2",
			"load:installed",
		]);
		expect(views).toEqual([undefined, undefined]);
		const [childContext, grandContext] = contexts;
		expect(childContext).toMatchObject({
			sessionId: child.sessionId,
			parentSessionId: parent.sessionId,
			rootSessionId: parent.sessionId,
			depth: 1,
			info: { roleName: "nestchild" },
		});
		expect(grandContext).toMatchObject({
			sessionId: grandchild.sessionId,
			parentSessionId: child.sessionId,
			rootSessionId: parent.sessionId,
			depth: 2,
		});
		expect(grandContext?.view()).toMatchObject({
			cwd: parentCwd,
			model: { provider: "nestgrand", id: "nestgrand" },
			sessionFile: grandchild.record.sessionFile,
		});
		expect(grandContext?.runSignal()).toBeUndefined();
		grandFaux.setResponses([fauxAssistantMessage("OK")]);
		await grandchild.runQueued("Run once.");
		expect(signals.at(-1)).toBeInstanceOf(AbortSignal);
		expect(grandContext?.runSignal()).toBeUndefined();
	} finally {
		order.length = 0;
		await child.dispose();
	}
	expect(order).toEqual([
		"close:2",
		"alive:2:true",
		`disposed:${grandchild.sessionId}`,
		"close:1",
		"alive:1:true",
		`disposed:${child.sessionId}`,
	]);
	expect(events.filter((event) => event.type === "child-disposed")).toHaveLength(2);
});

test("attachments close when child assembly fails", async () => {
	const closed: number[] = [];
	let failSettings = false;
	const { service } = nestedService({
		attachChild: (ctx) => [{ factories: [], close: () => void closed.push(ctx.depth) }],
		buildChildSettings: () => {
			if (failSettings) throw new Error("settings unavailable");
			return SettingsManager.inMemory({});
		},
	});
	const child = await service.createChild(spec(parent.sessionId));
	try {
		failSettings = true;
		await expect(service.createChild(spec(child.sessionId, "nestgrand"))).rejects.toThrow(
			"settings unavailable",
		);
		expect(closed).toEqual([2]);
	} finally {
		await child.dispose();
	}
	expect(closed).toEqual([2, 1]);
});

test("the host limiter queues depth-1 runs FIFO, fails deeper runs fast and admits on resize", async () => {
	const limiter = createRunLimiter(1);
	const { service } = nestedService({ runLimiter: limiter });
	const first = await service.createChild(spec(parent.sessionId));
	const second = await service.createChild(spec(parent.sessionId));
	const grandchild = await service.createChild(spec(first.sessionId, "nestgrand"));
	try {
		const firstTurn = held("FIRST");
		const secondTurn = held("SECOND");
		childFaux.setResponses([firstTurn.factory, secondTurn.factory]);
		const grandCalls = grandFaux.state.callCount;
		const firstRun = first.runQueued("One.");
		await firstTurn.started;
		const secondRun = second.runQueued("Two.");
		await Bun.sleep(20);
		expect(second.snapshot?.status).toBe("queued");
		expect(limiter.running).toBe(1);
		const refused = await grandchild.runQueued("Deep.");
		expect(refused).toMatchObject({
			status: "error",
			errorMessage: "Host subagent limit reached (1 running). Do this step yourself; do not retry.",
		});
		expect(grandFaux.state.callCount).toBe(grandCalls);
		limiter.resize(2);
		await secondTurn.started;
		expect(second.snapshot?.status).toBe("running");
		firstTurn.release();
		secondTurn.release();
		expect((await firstRun).status).toBe("completed");
		expect((await secondRun).status).toBe("completed");
		expect(limiter.running).toBe(0);
		grandFaux.setResponses([fauxAssistantMessage("DEEP_OK")]);
		const deep = await grandchild.runQueued("Deep again.");
		expect(deep.finalText).toBe("DEEP_OK");
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});

test("a queued depth-1 run cancelled while waiting for a host slot never starts", async () => {
	const limiter = createRunLimiter(1);
	const { service } = nestedService({ runLimiter: limiter });
	const first = await service.createChild(spec(parent.sessionId));
	const second: ChildHandle = await service.createChild(spec(parent.sessionId));
	try {
		const firstTurn = held("FIRST");
		childFaux.setResponses([firstTurn.factory]);
		const firstRun = first.runQueued("One.");
		await firstTurn.started;
		const secondRun = second.runQueued("Two.");
		await second.abort("user");
		expect(await secondRun).toMatchObject({
			status: "aborted",
			details: { abortReason: "user" },
		});
		firstTurn.release();
		await firstRun;
		expect(limiter.running).toBe(0);
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});

test("a grandchild's trust is its parent's captured trust and the root's current trust", async () => {
	let rootTrusted = true;
	const trustArgs: boolean[] = [];
	const { service } = nestedService({
		resolveParent: (id) =>
			id === parent.sessionId
				? {
						cwd: parentCwd,
						model: parent.model,
						thinkingLevel: parent.thinkingLevel,
						isProjectTrusted: () => rootTrusted,
					}
				: undefined,
		buildChildSettings: (_cwd, projectTrusted) => {
			trustArgs.push(projectTrusted);
			return SettingsManager.inMemory({}, { projectTrusted });
		},
	});
	const child = await service.createChild(spec(parent.sessionId));
	try {
		await service.createChild(spec(child.sessionId, "nestgrand"));
		rootTrusted = false;
		await service.createChild(spec(child.sessionId, "nestgrand"));
		expect(trustArgs).toEqual([true, true, false]);
	} finally {
		await service.disposeChildrenOf(parent.sessionId);
	}
});
