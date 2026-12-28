import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionError,
	getAgentDir,
	type InlineExtension,
	type LoadExtensionsResult,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { captureBranch, captureSession, forkCaptured } from "./history";
import { hostLimitMessage } from "./limiter";
import {
	admitsTool,
	ignoreProviderChanges,
	limitParentExtensions,
	loadInTurn,
	parentExtensionOwners,
	removedTools,
	reportGuardErrors,
	withinPreparation,
} from "./parentExtensions";
import { scanReplayTools } from "./replayTools";
import { assertSlots, Semaphore } from "./semaphore";
import { shutDownSession, withinBudget } from "./shutdown";
import {
	assertSegment,
	DEFAULT_SCOPE,
	defaultDelegationRoot,
	delegationSessionDir,
	locateResourceTranscript,
	resourceSessionDir,
} from "./storage";
import {
	type ChildAttachment,
	type ChildHandle,
	type ChildUi,
	type ChildView,
	type ChildWorkspace,
	type CreateChildSpec,
	type DelegationBindings,
	DelegationError,
	type DelegationRunDetails,
	type DelegationService,
	type LifecycleEvent,
	type LineageIds,
	type ParentContext,
	type ResourceChildBirth,
	type ResourceChildHandle,
	type ResourceContextInput,
	type ResourceDelegation,
	type ResourceDelegationOptions,
	type ResourceSpawnRecord,
	type RunLifecycleStatus,
	type RunOptions,
	type RunOutcome,
	type RunSnapshot,
	type RunStatus,
	type SessionOptions,
	type SpawnRecord,
} from "./types";

const DEFAULT_MAX_CONCURRENT_PER_PARENT = 4;
const PARENT_FINISHED = "parent-finished";

const WRAP_UP_INSTRUCTION =
	"You have reached your turn limit. Stop calling tools now and reply with your final result: " +
	"summarize what you completed, what remains, and any findings.";

interface ActiveRun {
	readonly controller: AbortController;
	readonly settled: Promise<void>;
	readonly resolveSettled: () => void;
	abortReason?: string;
	sessionAbort?: Promise<void>;
}

interface ResourceState {
	readonly id: string;
	context?: Promise<PreparedContext>;
	semaphore?: Semaphore;
	readonly factories: InlineExtension[];
	readonly children: Map<string, ChildEntry>;
	readonly pending: Set<Promise<unknown>>;
	readonly opening: Set<string>;
	closed: boolean;
	release?: Promise<void>;
}

interface PreparedContext {
	cwd: string;
	runtime: ModelRuntime;
	model?: SessionOptions["model"];
	thinkingLevel?: SessionOptions["thinkingLevel"];
	isProjectTrusted?: () => boolean;
	unsupportedProviders: Set<string>;
}

interface ParentLink {
	assertCurrent?: () => void;
	extensionPaths: readonly string[];
	onExtensionError?: (error: ExtensionError) => void;
	ui?: ChildUi | undefined;
}

interface ChildEntry {
	readonly record: SpawnRecord | ResourceSpawnRecord;
	readonly semaphore: Semaphore;
	readonly resource?: ResourceState;
	readonly session: AgentSession;
	readonly runtime?: ModelRuntime;
	readonly extensionPaths?: readonly string[];
	readonly attachments?: readonly ChildAttachment[];
	readonly listeners: Set<(e: LifecycleEvent) => void>;
	handle?: ChildHandle;
	snapshot?: RunSnapshot;
	activeRun?: ActiveRun;
	retired?: Promise<void>;
	teardown?: Promise<void>;
	readonly ended?: AbortController;
	disposed: boolean;
}

function repairResourceTranscript(manager: SessionManager): void {
	const initial = scanReplayTools(manager.buildSessionContext().messages);
	for (const call of initial.danglingTail) {
		manager.appendMessage({
			role: "toolResult",
			toolCallId: call.toolCallId,
			toolName: call.toolName,
			content: [
				{
					type: "text",
					text: "Operation aborted (the resource owner restarted before this tool call completed)",
				},
			],
			isError: true,
			timestamp: Date.now(),
		});
	}
	const replay = scanReplayTools(manager.buildSessionContext().messages);
	if (replay.issues.length)
		throw new DelegationError("invalid-child-transcript", replay.issues.join("; "));
}

function withoutRegistrationsOf(
	result: LoadExtensionsResult,
	owners: ReadonlySet<string>,
): LoadExtensionsResult {
	const queued = ({ extensionPath }: { extensionPath: string }) => !owners.has(extensionPath);
	const { runtime } = result;
	runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter(queued);
	runtime.pendingNativeProviderRegistrations =
		runtime.pendingNativeProviderRegistrations.filter(queued);
	runtime.pendingVirtualModelRegistrations =
		runtime.pendingVirtualModelRegistrations.filter(queued);
	return result;
}

function abortOwnRun(entry: ChildEntry, reason?: string): Promise<void> {
	const activeRun = entry.activeRun;
	if (!activeRun || (entry.snapshot?.status !== "queued" && entry.snapshot?.status !== "running")) {
		return Promise.resolve();
	}
	if (!activeRun.controller.signal.aborted) {
		if (reason !== undefined) activeRun.abortReason = reason;
		activeRun.controller.abort();
	}
	if (entry.resource) {
		entry.session.clearQueue();
		entry.session.abortCompaction();
		entry.session.abortRetry();
	}
	if (!entry.session.isStreaming) return activeRun.sessionAbort ?? Promise.resolve();
	activeRun.sessionAbort ??= entry.session.abort();
	return activeRun.sessionAbort;
}

function snapshotSessionOptions(options: SessionOptions): SessionOptions {
	return {
		...(options.model ? { model: { ...options.model } } : {}),
		...(options.thinkingLevel !== undefined ? { thinkingLevel: options.thinkingLevel } : {}),
		...(options.tools ? { tools: [...options.tools] } : {}),
		...(options.excludeTools ? { excludeTools: [...options.excludeTools] } : {}),
		...(options.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
		...(options.contextFiles !== undefined ? { contextFiles: options.contextFiles } : {}),
		...(options.skills ? { skills: [...options.skills] } : {}),
		...(options.extensions !== undefined ? { extensions: options.extensions } : {}),
	};
}

function snapshotChildSpec(spec: Omit<CreateChildSpec, "parent">): Omit<CreateChildSpec, "parent"> {
	let origin: CreateChildSpec["origin"];
	switch (spec.origin?.kind) {
		case "fresh":
			origin = { kind: "fresh" };
			break;
		case "fork":
			origin = {
				kind: "fork",
				sourceSessionId: spec.origin.sourceSessionId,
				...(spec.origin.entryId !== undefined ? { entryId: spec.origin.entryId } : {}),
			};
			break;
		case "fork-captured":
			origin = { kind: "fork-captured", history: { ...spec.origin.history } };
			break;
		case "seeded":
			origin = { kind: "seeded", digest: spec.origin.digest };
			break;
	}
	return {
		visibility: spec.visibility,
		info: { ...spec.info },
		...(origin ? { origin } : {}),
		...(spec.interactive !== undefined ? { interactive: spec.interactive } : {}),
		...(spec.workspace ? { workspace: { cwd: spec.workspace.cwd } } : {}),
		...(spec.session ? { session: snapshotSessionOptions(spec.session) } : {}),
	};
}

function assertWorkspace(workspace: ChildWorkspace): void {
	const cwd = workspace.cwd;
	if (typeof cwd !== "string" || !isAbsolute(cwd))
		throw new DelegationError(
			"invalid-combination",
			"A child workspace cwd must be an absolute path",
		);
	let directory = false;
	try {
		directory = statSync(cwd).isDirectory();
	} catch {}
	if (!directory)
		throw new DelegationError(
			"invalid-combination",
			`A child workspace cwd must be an existing directory: ${cwd}`,
		);
}

function assertV1Combination(spec: Omit<CreateChildSpec, "parent">): SessionOptions {
	if (spec.visibility === "hidden" && spec.interactive === true) {
		throw new DelegationError(
			"invalid-combination",
			"hidden + interactive is permanently invalid: an interactive child must be listed so a human can reach it",
		);
	}
	if (spec.visibility === "listed") {
		throw new DelegationError(
			"not-implemented",
			'visibility "listed" has no V1 consumer (subsessions/branching land later); use "hidden"',
		);
	}
	if (spec.interactive === true) {
		throw new DelegationError(
			"not-implemented",
			"interactive children have no V1 consumer (subsessions land later)",
		);
	}
	const originKind = spec.origin?.kind ?? "fresh";
	if (originKind !== "fresh" && originKind !== "fork-captured") {
		throw new DelegationError(
			"not-implemented",
			`origin "${originKind}" has no V1 consumer (branching/seeding land later); use "fresh"`,
		);
	}
	if (!spec.session) {
		throw new DelegationError(
			"not-implemented",
			"parent-like session options (absent `session`) have no V1 consumer — pass explicit SessionOptions",
		);
	}
	if (spec.workspace) assertWorkspace(spec.workspace);
	return spec.session;
}

async function acquireOrAbort(
	semaphore: { acquire(): Promise<() => void> },
	signal: AbortSignal | undefined,
): Promise<(() => void) | undefined> {
	const slot = semaphore.acquire();
	if (!signal) return slot;
	const releaseEventually = () => void slot.then((release) => release());
	if (signal.aborted) {
		releaseEventually();
		return undefined;
	}
	let onAbort = () => {};
	const aborted = new Promise<undefined>((resolveAborted) => {
		onAbort = () => resolveAborted(undefined);
		signal.addEventListener("abort", onAbort, { once: true });
	});
	const winner = await Promise.race([slot, aborted]);
	signal.removeEventListener("abort", onAbort);
	if (winner === undefined) releaseEventually();
	return winner;
}

interface RunBaseline {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

function baselineOf(session: AgentSession): RunBaseline {
	const stats = session.getSessionStats();
	return {
		input: stats.tokens.input,
		output: stats.tokens.output,
		cacheRead: stats.tokens.cacheRead,
		cacheWrite: stats.tokens.cacheWrite,
		cost: stats.cost,
	};
}

function viewOf(session: AgentSession): ChildView {
	const { model, sessionManager, settingsManager } = session;
	return {
		cwd: sessionManager.getCwd(),
		sessionFile: sessionManager.getSessionFile(),
		...(model ? { model: { provider: model.provider, id: model.id } } : {}),
		thinkingLevel: session.thinkingLevel,
		shellPath: settingsManager.getShellPath(),
		commandPrefix: settingsManager.getShellCommandPrefix(),
	};
}

async function closeAttachments(
	attachments: readonly ChildAttachment[] | undefined,
): Promise<void> {
	for (const attachment of attachments ?? []) {
		try {
			await attachment.close?.();
		} catch {}
	}
}

function textOf(message: AssistantMessage | undefined): string | undefined {
	if (!message) return undefined;
	const text = message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("\n")
		.trim();
	return text.length > 0 ? text : undefined;
}

export function createDelegationService(bindings: DelegationBindings): DelegationService {
	const delegationRoot = bindings.delegationRoot ?? defaultDelegationRoot();
	const scope = bindings.scope ?? DEFAULT_SCOPE;
	let slotsPerParent = bindings.maxConcurrentPerParent ?? DEFAULT_MAX_CONCURRENT_PER_PARENT;

	const children = new Map<string, ChildEntry>();
	const resources = new Map<string, ResourceState>();
	const byParent = new Map<string, Set<string>>();
	const semaphores = new Map<string, Semaphore>();
	const lifecycleListeners = new Set<(e: LifecycleEvent) => void>();
	const parentLifetimes = new Map<string, object>();
	const pendingParentPreparations = new Map<object, Set<Promise<void>>>();

	const fallbackRuntimes = new Map<
		string,
		{ runtime: Promise<ModelRuntime>; mirroredProviderIds: Set<string> }
	>();

	function lineageOf(entry: ChildEntry): LineageIds | undefined {
		const { record } = entry;
		if (!("parentSessionId" in record)) return undefined;
		return {
			sessionId: record.sessionId,
			parentSessionId: record.parentSessionId,
			rootSessionId: record.rootSessionId,
		};
	}

	function childEntriesOf(parentSessionId: string): ChildEntry[] {
		return [...(byParent.get(parentSessionId) ?? [])].flatMap((id) => {
			const entry = children.get(id);
			return entry ? [entry] : [];
		});
	}

	function abortActiveRun(entry: ChildEntry, reason?: string): Promise<void> {
		if (!entry.resource)
			for (const child of childEntriesOf(entry.record.sessionId))
				void abortActiveRun(child, reason).catch(() => {});
		return abortOwnRun(entry, reason);
	}

	function entryBySession(sessionId: string): ChildEntry | undefined {
		const owned = children.get(sessionId);
		if (owned) return owned;
		for (const resource of resources.values()) {
			const child = resource.children.get(sessionId);
			if (child) return child;
		}
		return undefined;
	}

	const dropCancelledPrompt: InlineExtension = (pi) => {
		pi.on("input", (_event, ctx) => {
			const entry = entryBySession(ctx.sessionManager.getSessionId());
			return entry?.activeRun?.controller.signal.aborted ? { action: "handled" } : undefined;
		});
	};

	function parentLifetimeFor(parentSessionId: string): object {
		let lifetime = parentLifetimes.get(parentSessionId);
		if (!lifetime) {
			lifetime = {};
			parentLifetimes.set(parentSessionId, lifetime);
		}
		return lifetime;
	}

	function beginParentPreparation(parentSessionId: string): {
		lifetime: object;
		complete(): void;
	} {
		const lifetime = parentLifetimeFor(parentSessionId);
		let finish = () => {};
		const settled = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let pending = pendingParentPreparations.get(lifetime);
		if (!pending) {
			pending = new Set();
			pendingParentPreparations.set(lifetime, pending);
		}
		const scope = pending;
		scope.add(settled);
		let completed = false;
		return {
			lifetime,
			complete() {
				if (completed) return;
				completed = true;
				finish();
				scope.delete(settled);
				if (scope.size === 0) pendingParentPreparations.delete(lifetime);
				if (
					parentLifetimes.get(parentSessionId) === lifetime &&
					!byParent.has(parentSessionId) &&
					!pendingParentPreparations.has(lifetime)
				)
					parentLifetimes.delete(parentSessionId);
			},
		};
	}

	function synchronizeRegisteredProviders(
		runtime: ModelRuntime,
		mirroredProviderIds: Set<string>,
		parent: ParentContext,
	): void {
		const registry = parent.modelRegistry;
		if (!registry) return;
		const registeredIds = new Set(registry.getRegisteredProviderIds());
		for (const providerId of mirroredProviderIds) runtime.unregisterProvider(providerId);
		mirroredProviderIds.clear();
		for (const providerId of registeredIds) {
			const nativeProvider = registry.getRegisteredNativeProvider(providerId);
			if (nativeProvider) {
				runtime.registerNativeProvider(nativeProvider);
				mirroredProviderIds.add(providerId);
				continue;
			}
			const providerConfig = registry.getRegisteredProviderConfig(providerId);
			if (providerConfig) {
				runtime.registerProvider(providerId, providerConfig);
				mirroredProviderIds.add(providerId);
			}
		}
	}

	async function getFallbackRuntime(
		parentSessionId: string,
		parent: ParentContext,
	): Promise<ModelRuntime> {
		const bound = bindings.modelRuntime;
		if (typeof bound === "function") return bound();
		if (bound) return bound;
		let fallback = fallbackRuntimes.get(parentSessionId);
		if (!fallback) {
			fallback = { runtime: ModelRuntime.create(), mirroredProviderIds: new Set() };
			fallbackRuntimes.set(parentSessionId, fallback);
		}
		const runtime = await fallback.runtime;
		synchronizeRegisteredProviders(runtime, fallback.mirroredProviderIds, parent);
		return runtime;
	}

	function semaphoreFor(parentSessionId: string): Semaphore {
		let semaphore = semaphores.get(parentSessionId);
		if (!semaphore) {
			semaphore = new Semaphore(slotsPerParent);
			semaphores.set(parentSessionId, semaphore);
		}
		return semaphore;
	}

	function emit(event: LifecycleEvent, entry: ChildEntry): void {
		for (const listener of lifecycleListeners) listener(event);
		for (const listener of entry.listeners) listener(event);
	}

	function emitRun(entry: ChildEntry, type: "run-queued" | "run-started"): void {
		const lineage = lineageOf(entry);
		if (lineage) emit({ type, ...lineage }, entry);
	}

	function steerResource(entry: ChildEntry, activeRun: ActiveRun | undefined, text: string): void {
		if (entry.disposed)
			throw new DelegationError("disposed", `Child ${entry.record.sessionId} is disposed`);
		if (
			!activeRun ||
			entry.activeRun !== activeRun ||
			activeRun.controller.signal.aborted ||
			!entry.session.isStreaming
		) {
			throw new DelegationError(
				"not-running",
				"Resource steering requires an active streaming invocation",
			);
		}
		entry.session.agent.steer({
			role: "user",
			content: [{ type: "text", text }],
			timestamp: Date.now(),
		});
	}

	function buildDetails(
		entry: ChildEntry,
		task: string,
		status: RunLifecycleStatus,
		turns: number,
		activity: string | undefined,
		startedAt: number,
		baseline: RunBaseline,
		last?: AssistantMessage,
	): DelegationRunDetails {
		const { session, record } = entry;
		const stats = session.getSessionStats();
		const { contextUsage } = stats;
		const model = last
			? `${last.provider}/${last.model}`
			: session.model && `${session.model.provider}/${session.model.id}`;
		const thinkingLevel = last ? last.thinkingLevel : session.thinkingLevel;
		return {
			childSessionId: record.sessionId,
			...(record.info.roleName !== undefined ? { roleName: record.info.roleName } : {}),
			...(record.info.roleSource !== undefined ? { roleSource: record.info.roleSource } : {}),
			task,
			status,
			...(model !== undefined ? { model } : {}),
			...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
			usage: {
				input: stats.tokens.input - baseline.input,
				output: stats.tokens.output - baseline.output,
				cacheRead: stats.tokens.cacheRead - baseline.cacheRead,
				cacheWrite: stats.tokens.cacheWrite - baseline.cacheWrite,
				cost: stats.cost - baseline.cost,
				turns,
				contextTokens: contextUsage?.tokens ?? 0,
			},
			durationMs: Date.now() - startedAt,
			...(activity !== undefined ? { activity } : {}),
			...(entry.activeRun?.abortReason !== undefined
				? { abortReason: entry.activeRun.abortReason }
				: {}),
		};
	}

	async function driveRun(
		entry: ChildEntry,
		task: string,
		opts: RunOptions,
		baseline: RunBaseline,
		startedAt: number,
	): Promise<RunOutcome> {
		const { session } = entry;
		const cap = opts.maxTurns;
		let turns = 0;
		let activity: string | undefined;
		let capSteered = false;
		let abortRequested = false;
		let last: AssistantMessage | undefined;
		const activeRun = entry.activeRun;

		const pushUpdate = (status: RunLifecycleStatus) => {
			const details = buildDetails(entry, task, status, turns, activity, startedAt, baseline, last);
			if (entry.snapshot?.task === task) entry.snapshot = { ...entry.snapshot, status, details };
			opts.onUpdate?.(details);
			const lineage = lineageOf(entry);
			if (lineage) emit({ type: "run-progress", ...lineage, details }, entry);
		};

		const unsubscribe = session.subscribe((event) => {
			if (event.type === "message_end" && event.message.role === "assistant") {
				last = event.message;
			}
			if (opts.signal?.aborted && event.type === "agent_start") {
				session.clearQueue();
				session.agent.abort();
			}
			if (event.type === "tool_execution_start") {
				activity = event.toolName;
				pushUpdate("running");
			} else if (event.type === "turn_end") {
				turns++;
				const continues =
					event.message.role === "assistant" &&
					event.message.content.some((block) => block.type === "toolCall");
				if (cap !== undefined && turns >= cap && continues && !capSteered) {
					capSteered = true;
					if (entry.resource) {
						try {
							steerResource(entry, activeRun, WRAP_UP_INSTRUCTION);
						} catch {}
					} else
						void session
							.steer(WRAP_UP_INSTRUCTION, undefined, { source: "extension" })
							.catch(() => {});
				}
				pushUpdate("running");
			} else if (event.type === "turn_start") {
				if (cap !== undefined && turns > cap) {
					abortRequested = true;
					void abortActiveRun(entry).catch(() => {});
				}
			}
		});

		const onAbort = () => {
			abortRequested = true;
			void abortActiveRun(entry).catch(() => {});
		};
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		if (opts.signal?.aborted) onAbort();

		let thrownMessage: string | undefined;
		try {
			if (!abortRequested)
				await session.prompt(task, { expandPromptTemplates: false, source: "extension" });
		} catch (error) {
			thrownMessage = error instanceof Error ? error.message : String(error);
		} finally {
			unsubscribe();
			opts.signal?.removeEventListener("abort", onAbort);
			session.clearQueue();
		}

		let status: RunStatus;
		let errorMessage = thrownMessage;
		if (abortRequested || last?.stopReason === "aborted") {
			status = "aborted";
		} else if (thrownMessage !== undefined || last?.stopReason === "error") {
			status = "error";
			errorMessage ??= last?.errorMessage;
		} else {
			status = "completed";
		}
		const finalText = textOf(last);
		const details = buildDetails(entry, task, status, turns, activity, startedAt, baseline, last);
		return {
			historyEntryId: session.sessionManager.getLeafId(),
			...(last ? { stopReason: last.stopReason } : {}),
			status,
			...(finalText !== undefined ? { finalText } : {}),
			details,
			...(errorMessage !== undefined ? { errorMessage } : {}),
		};
	}

	async function runQueued(entry: ChildEntry, task: string, opts: RunOptions): Promise<RunOutcome> {
		if (entry.disposed) {
			throw new DelegationError("disposed", `Child ${entry.record.sessionId} is disposed`);
		}
		if (entry.activeRun) {
			throw new DelegationError(
				"already-running",
				`Child ${entry.record.sessionId} already has a run in flight — steer() it instead`,
			);
		}
		let resolveSettled = () => {};
		const activeRun: ActiveRun = {
			controller: new AbortController(),
			settled: new Promise<void>((resolve) => {
				resolveSettled = resolve;
			}),
			resolveSettled: () => resolveSettled(),
		};
		entry.activeRun = activeRun;
		const forwardCallerAbort = () => activeRun.controller.abort(opts.signal?.reason);
		if (opts.signal?.aborted) forwardCallerAbort();
		else opts.signal?.addEventListener("abort", forwardCallerAbort, { once: true });
		const runOpts: RunOptions = { ...opts, signal: activeRun.controller.signal };

		try {
			const startedAt = Date.now();
			const baseline = baselineOf(entry.session);
			const queuedDetails = buildDetails(entry, task, "queued", 0, undefined, startedAt, baseline);
			entry.snapshot = {
				status: "queued",
				task,
				details: queuedDetails,
				collected: false,
			};
			emitRun(entry, "run-queued");
			const release = await acquireOrAbort(entry.semaphore, runOpts.signal);
			const limiter = entry.resource ? undefined : bindings.runLimiter;
			let hostRelease: (() => void) | undefined;
			let hostRefusal: string | undefined;
			if (limiter && release && !entry.disposed && !runOpts.signal?.aborted) {
				if ("depth" in entry.record && entry.record.depth > 1) {
					hostRelease = limiter.tryAcquire();
					if (!hostRelease) hostRefusal = hostLimitMessage(limiter);
				} else hostRelease = await acquireOrAbort(limiter, runOpts.signal);
			}
			try {
				let outcome: RunOutcome;
				if (hostRefusal !== undefined) {
					outcome = {
						status: "error",
						historyEntryId: entry.session.sessionManager.getLeafId(),
						details: buildDetails(entry, task, "error", 0, undefined, startedAt, baseline),
						errorMessage: hostRefusal,
					};
				} else if (
					release === undefined ||
					(limiter && !hostRelease) ||
					entry.disposed ||
					runOpts.signal?.aborted
				) {
					outcome = {
						status: "aborted",
						historyEntryId: entry.session.sessionManager.getLeafId(),
						details: buildDetails(entry, task, "aborted", 0, undefined, startedAt, baseline),
						errorMessage: entry.disposed ? "disposed before start" : "aborted before start",
					};
				} else {
					const runStartedAt = Date.now();
					const runningDetails = buildDetails(
						entry,
						task,
						"running",
						0,
						undefined,
						runStartedAt,
						baseline,
					);
					entry.snapshot = { ...entry.snapshot, status: "running", details: runningDetails };
					runOpts.onUpdate?.(runningDetails);
					emitRun(entry, "run-started");
					outcome = await driveRun(entry, task, runOpts, baseline, runStartedAt);
				}
				entry.session.clearQueue();
				entry.snapshot = {
					status: outcome.status,
					task,
					details: outcome.details,
					...(outcome.finalText !== undefined ? { finalText: outcome.finalText } : {}),
					...(outcome.errorMessage !== undefined ? { errorMessage: outcome.errorMessage } : {}),
					collected: false,
				};
				const lineage = lineageOf(entry);
				if (lineage) {
					for (const child of childEntriesOf(lineage.sessionId))
						void abortActiveRun(child, PARENT_FINISHED).catch(() => {});
					emit({ type: "run-terminal", ...lineage, outcome }, entry);
				}
				return outcome;
			} finally {
				hostRelease?.();
				release?.();
			}
		} finally {
			entry.session.clearQueue();
			opts.signal?.removeEventListener("abort", forwardCallerAbort);
			activeRun.resolveSettled();
			if (entry.activeRun === activeRun) delete entry.activeRun;
		}
	}

	function retireChild(entry: ChildEntry): Promise<void> {
		entry.disposed = true;
		void abortActiveRun(entry).catch(() => {});
		entry.retired ??= Promise.resolve().then(() => endSession(entry));
		return entry.retired;
	}

	function disposeChild(entry: ChildEntry): Promise<void> {
		entry.teardown ??= retireChild(entry).finally(() => forgetChild(entry));
		return entry.teardown;
	}

	async function endSession(entry: ChildEntry): Promise<void> {
		const activeRun = entry.activeRun;
		if (activeRun) {
			await abortActiveRun(entry).catch(() => {});
			await activeRun.settled;
		}
		entry.ended?.abort();
		if (entry.session.isStreaming) await entry.session.abort().catch(() => {});
		if (!entry.resource) await disposeChildrenOf(entry.record.sessionId).catch(() => {});
		await closeAttachments(entry.attachments);
		await shutDownSession(entry.session);
	}

	function forgetChild(entry: ChildEntry): void {
		const lineage = lineageOf(entry);
		if (lineage) {
			children.delete(lineage.sessionId);
			byParent.get(lineage.parentSessionId)?.delete(lineage.sessionId);
			emit({ type: "child-disposed", ...lineage }, entry);
		} else entry.resource?.children.delete(entry.record.sessionId);
	}

	function makeHandle(entry: ChildEntry): ChildHandle {
		const record = entry.record;
		if (!("parentSessionId" in record))
			throw new DelegationError("invalid-child-record", "Not a parent child");
		return {
			get sessionId() {
				return entry.record.sessionId;
			},
			get record() {
				return record;
			},
			get snapshot() {
				return entry.snapshot;
			},
			runQueued: (task, opts = {}) => runQueued(entry, task, opts),
			runNow: () => {
				throw new DelegationError(
					"not-implemented",
					"runNow has no V1 consumer (workflow engines land later) — use runQueued",
				);
			},
			steer: async (text) => {
				if (entry.disposed) {
					throw new DelegationError("disposed", `Child ${entry.record.sessionId} is disposed`);
				}
				await entry.session.steer(text, undefined, { source: "extension" });
			},
			abort: async (reason) => {
				if (entry.disposed) return;
				await abortActiveRun(entry, reason);
			},
			retire: () => retireChild(entry),
			dispose: () => disposeChild(entry),
			onEvent: (listener) => {
				entry.listeners.add(listener);
				return () => entry.listeners.delete(listener);
			},
			collectResult: () => {
				const snapshot = entry.snapshot;
				if (
					snapshot &&
					(snapshot.status === "completed" ||
						snapshot.status === "error" ||
						snapshot.status === "aborted")
				) {
					entry.snapshot = { ...snapshot, collected: true };
					return entry.snapshot;
				}
				return snapshot;
			},
		};
	}

	const trustOf = (context: { isProjectTrusted?: () => boolean }): boolean =>
		context.isProjectTrusted?.() ?? true;
	const isModelAllowed = (model: { provider: string; id: string }): boolean =>
		bindings.isModelAllowed?.(model) ?? true;

	async function assemble(
		options: SessionOptions,
		cwd: string,
		projectTrusted: boolean,
		runtime: ModelRuntime,
		model: AgentSession["model"],
		thinkingLevel: SessionOptions["thinkingLevel"],
		factories: InlineExtension[],
		manager: SessionManager,
		link: ParentLink = { extensionPaths: [] },
		attachmentFactories: readonly InlineExtension[] = [],
	): Promise<AgentSession> {
		const parentExtensionPaths = link.extensionPaths;
		const settingsManager =
			bindings.buildChildSettings?.(cwd, projectTrusted) ??
			SettingsManager.create(cwd, undefined, { projectTrusted });
		const skills = options.skills ?? [];
		const systemPrompt = options.systemPrompt;
		const childFactories = [
			...(bindings.childBaseExtensionFactories ?? []),
			...(options.extensions === true ? factories : []),
			...attachmentFactories,
			...(options.extensions === true ? (bindings.childInstalledExtensionFactories ?? []) : []),
			dropCancelledPrompt,
		];
		let parentOwners: ReadonlySet<string> = new Set();
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir: getAgentDir(),
			settingsManager,
			noExtensions: true,
			additionalExtensionPaths: [...parentExtensionPaths],
			extensionsOverride: (result) => {
				parentOwners = parentExtensionOwners(result, parentExtensionPaths);
				limitParentExtensions(result, parentOwners, admitsTool(options.tools));
				return withoutRegistrationsOf(result, parentOwners);
			},
			extensionFactories: childFactories,
			noPromptTemplates: true,
			noThemes: true,
			...(options.contextFiles === true ? {} : { noContextFiles: true }),
			...(systemPrompt !== undefined ? { systemPromptOverride: () => systemPrompt } : {}),
			skillsOverride: (current) => ({
				skills: current.skills.filter((skill) => skills.includes(skill.name)),
				diagnostics: current.diagnostics,
			}),
		});
		if (parentExtensionPaths.length === 0) await resourceLoader.reload();
		else
			await loadInTurn(async () => {
				link.assertCurrent?.();
				await resourceLoader.reload();
			});
		const loaded = resourceLoader.getExtensions();
		for (const path of parentExtensionPaths) {
			if (loaded.extensions.some((extension) => extension.resolvedPath === path)) continue;
			const error = loaded.errors.find((failure) => failure.path === path)?.error;
			link.onExtensionError?.({ extensionPath: path, event: "load", error: error ?? "not loaded" });
		}

		const excludeTools = [...(options.excludeTools ?? []), ...removedTools(options.tools)];
		const { session } = await createAgentSession({
			cwd,
			modelRuntime: runtime,
			sessionManager: manager,
			settingsManager,
			resourceLoader,
			...(model ? { model } : {}),
			...(thinkingLevel !== undefined
				? { thinkingLevel }
				: manager.getEntries().length > 0
					? {
							thinkingLevel:
								(model
									? settingsManager.getModelThinkingLevel(model.provider, model.id)
									: undefined) ??
								settingsManager.getDefaultThinkingLevel() ??
								"medium",
						}
					: {}),
			...(options.tools !== undefined ? { tools: options.tools } : {}),
			...(excludeTools.length > 0 ? { excludeTools } : {}),
		});
		if (parentOwners.size > 0) {
			ignoreProviderChanges(loaded.runtime, parentOwners);
			reportGuardErrors(session.extensionRunner, parentOwners);
		}
		session.claimExtensionInput = () => session.isStreaming;
		try {
			const effectiveModel = session.model;
			if (effectiveModel && !isModelAllowed(effectiveModel))
				throw new DelegationError(
					"model-unavailable",
					`Model ${effectiveModel.provider}/${effectiveModel.id} is not available`,
				);
			const savedContext = manager.buildSessionContext();
			if (
				effectiveModel &&
				(savedContext.model?.provider !== effectiveModel.provider ||
					savedContext.model?.modelId !== effectiveModel.id)
			)
				manager.appendModelChange(effectiveModel.provider, effectiveModel.id);
			if (savedContext.thinkingLevel !== session.thinkingLevel)
				manager.appendThinkingLevelChange(session.thinkingLevel);
			const { ui } = link;
			if (ui) {
				const runner = session.extensionRunner;
				const hasUI = runner.hasUI.bind(runner);
				runner.hasUI = () => hasUI() && ui.isAvailable();
			}
			link.assertCurrent?.();
			await withinPreparation(
				session.bindExtensions({
					...(ui ? { mode: "rpc", uiContext: ui.context } : { mode: "print" }),
					...(link.onExtensionError ? { onError: link.onExtensionError } : {}),
				}),
			);
			return session;
		} catch (error) {
			await shutDownSession(session);
			throw error;
		}
	}

	function newManager(
		spec: Omit<CreateChildSpec, "parent">,
		cwd: string,
		dir: string,
	): SessionManager {
		return spec.origin?.kind === "fork-captured"
			? forkCaptured(spec.origin.history, cwd, dir)
			: SessionManager.create(cwd, dir);
	}

	function birthFields(spec: Omit<CreateChildSpec, "parent">, session: AgentSession) {
		return {
			sessionId: session.sessionId,
			scope,
			originKind: spec.origin?.kind === "fork-captured" ? ("fork" as const) : ("fresh" as const),
			...(spec.origin?.kind === "fork-captured" && spec.origin.history.entryId !== null
				? { entryId: spec.origin.history.entryId }
				: {}),
			info: Object.freeze({ ...spec.info }),
			interactive: false,
			visibility: "hidden" as const,
			createdAt: new Date().toISOString(),
			sessionFile: session.sessionManager.getSessionFile() ?? "",
		};
	}

	async function createChild(input: CreateChildSpec): Promise<ChildHandle> {
		const preparation = beginParentPreparation(input.parent);
		try {
			return await createChildInLifetime(input, preparation.lifetime);
		} finally {
			preparation.complete();
		}
	}

	function ownedChildContext(sessionId: string): ParentContext | undefined {
		const entry = children.get(sessionId);
		if (!entry || entry.disposed || !("rootSessionId" in entry.record)) return undefined;
		const rootSessionId = entry.record.rootSessionId;
		const root = bindings.resolveParent?.(rootSessionId);
		if (!root) return undefined;
		const { session, extensionPaths = [] } = entry;
		const captured = session.settingsManager.isProjectTrusted();
		return {
			cwd: session.sessionManager.getCwd(),
			model: session.model,
			thinkingLevel: session.thinkingLevel,
			...(entry.runtime ? { modelRuntime: entry.runtime } : {}),
			isProjectTrusted: () => {
				const live = bindings.resolveParent?.(rootSessionId);
				return captured && live !== undefined && trustOf(live);
			},
			extensionPaths: extensionPaths.filter((path) => root.extensionPaths?.includes(path)),
		};
	}

	function parentContextFor(sessionId: string): ParentContext | undefined {
		return bindings.resolveParent?.(sessionId) ?? ownedChildContext(sessionId);
	}

	async function createChildInLifetime(
		input: CreateChildSpec,
		parentLifetime: object,
	): Promise<ChildHandle> {
		const parentSessionId = input.parent;
		const spec = snapshotChildSpec(input);
		const options = assertV1Combination(spec);
		const parent = parentContextFor(parentSessionId);
		if (!parent)
			throw new DelegationError(
				"unknown-parent",
				`Parent session ${parentSessionId} is not live — children derive their defaults from a live parent`,
			);
		const parentRecord = children.get(parentSessionId)?.record;
		const lineage =
			parentRecord && "rootSessionId" in parentRecord
				? { depth: parentRecord.depth + 1, rootSessionId: parentRecord.rootSessionId }
				: { depth: 1, rootSessionId: parentSessionId };
		const runtime = parent.modelRuntime ?? (await getFallbackRuntime(parentSessionId, parent));
		const model = options.model
			? runtime.getModel(options.model.provider, options.model.id)
			: parent.model;
		if (options.model && (!model || !isModelAllowed(model)))
			throw new Error(
				`Unknown model ${options.model.provider}/${options.model.id} — resolve against available models before createChild`,
			);
		if (!options.model && model && !isModelAllowed(model))
			throw new DelegationError(
				"model-unavailable",
				`Model ${model.provider}/${model.id} is not available`,
			);
		const cwd = spec.workspace?.cwd ?? parent.cwd;
		const manager = newManager(
			spec,
			cwd,
			delegationSessionDir(delegationRoot, scope, parentSessionId),
		);
		const extensionPaths = parent.extensionPaths ?? [];
		const { rootSessionId } = lineage;
		let built: AgentSession | undefined;
		const trusted = trustOf(parent);
		const assertCurrent = () => {
			const current = parentContextFor(parentSessionId);
			const parentClosed = parentLifetimes.get(parentSessionId) !== parentLifetime || !current;
			if (!parentClosed && trusted === trustOf(current)) return;
			throw new DelegationError(
				"unknown-parent",
				parentClosed
					? `Parent session ${parentSessionId} closed during child preparation`
					: `Project trust changed during child preparation for ${parentSessionId}`,
			);
		};
		let registered: ChildEntry | undefined;
		const ended = new AbortController();
		const signal = () => {
			if (!registered) return AbortSignal.abort();
			const { activeRun, session } = registered;
			const running = [activeRun?.controller.signal, session.agent.signal];
			return AbortSignal.any([ended.signal, ...running.filter((run) => run !== undefined)]);
		};
		const attachments =
			bindings.attachChild?.({
				sessionId: manager.getSessionId(),
				parentSessionId,
				rootSessionId,
				depth: lineage.depth,
				info: Object.freeze({ ...spec.info }),
				view: () => (built ? viewOf(built) : undefined),
				runSignal: () => registered?.activeRun?.controller.signal,
			}) ?? [];
		let session: AgentSession;
		try {
			session = await assemble(
				options,
				cwd,
				trusted,
				runtime,
				model,
				options.thinkingLevel ?? parent.thinkingLevel,
				bindings.childExtensionFactories ?? [],
				manager,
				{
					extensionPaths,
					assertCurrent,
					onExtensionError: (error) => {
						if (!registered?.disposed) bindings.onExtensionError?.(rootSessionId, error);
					},
					ui: bindings.childUi?.({ rootSessionId, info: spec.info, signal }),
				},
				attachments.flatMap((attachment) => attachment.factories),
			);
		} catch (error) {
			await closeAttachments(attachments);
			throw error;
		}
		built = session;
		try {
			assertCurrent();
		} catch (error) {
			await closeAttachments(attachments);
			await shutDownSession(session);
			throw error;
		}
		const record: SpawnRecord = Object.freeze({
			...birthFields(spec, session),
			parentSessionId,
			...lineage,
		});
		const entry: ChildEntry = {
			record,
			session,
			runtime,
			extensionPaths,
			attachments,
			semaphore: semaphoreFor(parentSessionId),
			ended,
			listeners: new Set(),
			disposed: false,
		};
		registered = entry;
		const handle = makeHandle(entry);
		entry.handle = handle;
		children.set(record.sessionId, entry);
		let siblings = byParent.get(parentSessionId);
		if (!siblings) {
			siblings = new Set();
			byParent.set(parentSessionId, siblings);
		}
		siblings.add(record.sessionId);
		emit({ type: "child-created", record }, entry);
		return handle;
	}

	function checkModel(
		context: PreparedContext,
		reference: SessionOptions["model"],
	): NonNullable<AgentSession["model"]> {
		if (!reference || typeof reference.provider !== "string" || typeof reference.id !== "string") {
			throw new DelegationError("model-unavailable", "An effective resource model is required");
		}
		if (context.unsupportedProviders.has(reference.provider))
			throw new DelegationError(
				"unsupported-auth",
				`Provider ${reference.provider} requires the original runtime for runtime-only authentication`,
			);
		const model = context.runtime.getModel(reference.provider, reference.id);
		if (!model || !isModelAllowed(model))
			throw new DelegationError(
				"model-unavailable",
				`Unknown model ${reference.provider}/${reference.id}`,
			);
		return model;
	}

	async function prepareContext(input: ResourceContextInput): Promise<PreparedContext> {
		const defaults = {
			cwd: input.cwd,
			...(input.model ? { model: { ...input.model } } : {}),
			...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
			...(input.isProjectTrusted ? { isProjectTrusted: input.isProjectTrusted } : {}),
		};
		if (typeof defaults.cwd !== "string" || !defaults.cwd)
			throw new DelegationError("invalid-combination", "Resource cwd is required");
		const unsupportedProviders = new Set<string>();
		if (input.kind === "runtime")
			return { ...defaults, runtime: input.modelRuntime, unsupportedProviders };
		const registry = input.modelRegistry;
		const registrations = registry.getRegisteredProviderIds().map((id) => ({
			id,
			native: registry.getRegisteredNativeProvider(id),
			config: registry.getRegisteredProviderConfig(id),
		}));
		const providerIds = new Set(registry.getAll().map((model) => model.provider));
		const configuredProviders = new Set<string>();
		for (const providerId of providerIds) {
			const auth = registry.getProviderAuthStatus(providerId);
			if (auth.source === "runtime") unsupportedProviders.add(providerId);
			if (auth.source === "stored") configuredProviders.add(providerId);
		}
		const runtime = await ModelRuntime.create({ allowModelNetwork: false });
		for (const registration of registrations) {
			if (registration.native) runtime.registerNativeProvider(registration.native);
			else if (registration.config) runtime.registerProvider(registration.id, registration.config);
		}
		for (const providerId of configuredProviders) {
			if (!runtime.getProviderAuthStatus(providerId).configured)
				unsupportedProviders.add(providerId);
		}
		return { ...defaults, runtime, unsupportedProviders };
	}

	function preparedContext(resource: ResourceState): Promise<PreparedContext> {
		assertOpen(resource);
		if (!resource.context) throw new DelegationError("disposed", "Resource context was released");
		return resource.context;
	}

	function assertOpen(resource: ResourceState): void {
		if (resource.closed)
			throw new DelegationError("disposed", `Resource ${resource.id} is released`);
	}

	function track<T>(resource: ResourceState, operation: () => Promise<T>): Promise<T> {
		assertOpen(resource);
		const pending = operation();
		resource.pending.add(pending);
		void pending.then(
			() => resource.pending.delete(pending),
			() => resource.pending.delete(pending),
		);
		return pending;
	}

	function validateSessionOptions(options: SessionOptions): void {
		if (
			!options ||
			typeof options !== "object" ||
			[options.tools, options.excludeTools, options.skills].some(
				(value) =>
					value !== undefined &&
					(!Array.isArray(value) || value.some((item) => typeof item !== "string")),
			) ||
			(options.model !== undefined &&
				(!options.model ||
					typeof options.model.provider !== "string" ||
					!options.model.provider ||
					typeof options.model.id !== "string" ||
					!options.model.id)) ||
			(options.systemPrompt !== undefined && typeof options.systemPrompt !== "string") ||
			(options.contextFiles !== undefined && typeof options.contextFiles !== "boolean") ||
			(options.extensions !== undefined && typeof options.extensions !== "boolean") ||
			(options.thinkingLevel !== undefined &&
				!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
					options.thinkingLevel,
				))
		) {
			throw new DelegationError("invalid-child-record", "Invalid saved session configuration");
		}
	}

	function validateBirth(resource: ResourceState, birth: ResourceChildBirth): ResourceChildBirth {
		if (
			!birth ||
			birth.resourceId !== resource.id ||
			birth.scope !== scope ||
			birth.visibility !== "hidden" ||
			birth.interactive !== false ||
			(birth.originKind !== "fresh" && birth.originKind !== "fork") ||
			!birth.info ||
			typeof birth.info.createdBy !== "string" ||
			!birth.info.createdBy ||
			(birth.info.roleName !== undefined && typeof birth.info.roleName !== "string") ||
			(birth.info.roleSource !== undefined && typeof birth.info.roleSource !== "string") ||
			typeof birth.createdAt !== "string" ||
			!Number.isFinite(Date.parse(birth.createdAt)) ||
			("entryId" in birth &&
				(birth.originKind !== "fork" || typeof birth.entryId !== "string" || !birth.entryId))
		) {
			throw new DelegationError("invalid-child-record", "Invalid resource child birth metadata");
		}
		assertSegment(birth.sessionId, "invalid-child-record");
		return Object.freeze({
			sessionId: birth.sessionId,
			resourceId: birth.resourceId,
			scope: birth.scope,
			originKind: birth.originKind,
			...(birth.entryId !== undefined ? { entryId: birth.entryId } : {}),
			info: Object.freeze({ ...birth.info }),
			interactive: birth.interactive,
			visibility: birth.visibility,
			createdAt: birth.createdAt,
		});
	}

	async function createResourceChild(
		resource: ResourceState,
		input: Omit<CreateChildSpec, "parent">,
		birth?: ResourceChildBirth,
	): Promise<ResourceChildHandle> {
		const spec = snapshotChildSpec(input);
		const options = assertV1Combination(spec);
		validateSessionOptions(options);
		if (spec.workspace)
			throw new DelegationError(
				"not-implemented",
				"A resource child works in its resource's cwd; workspace is for parent-owned children",
			);
		if (
			!spec.info ||
			typeof spec.info.createdBy !== "string" ||
			!spec.info.createdBy ||
			(spec.info.roleName !== undefined && typeof spec.info.roleName !== "string") ||
			(spec.info.roleSource !== undefined && typeof spec.info.roleSource !== "string")
		) {
			throw new DelegationError("invalid-child-record", "Invalid resource child info");
		}
		const context = await preparedContext(resource);
		assertOpen(resource);
		const model = checkModel(context, options.model ?? context.model);
		const dir = resourceSessionDir(delegationRoot, scope, resource.id);
		let manager: SessionManager;
		if (birth) {
			const located = locateResourceTranscript(delegationRoot, scope, resource.id, birth.sessionId);
			manager = SessionManager.open(located.file, dir);
			if (manager.getSessionId() !== birth.sessionId) {
				throw new DelegationError(
					"invalid-child-transcript",
					"Transcript identity changed while reopening",
				);
			}
			repairResourceTranscript(manager);
		} else manager = newManager(spec, context.cwd, dir);
		const session = await assemble(
			options,
			context.cwd,
			trustOf(context),
			context.runtime,
			model,
			options.thinkingLevel ?? context.thinkingLevel,
			[...(bindings.childExtensionFactories ?? []), ...resource.factories],
			manager,
		);
		const record: ResourceSpawnRecord = Object.freeze(
			birth
				? { ...birth, sessionFile: manager.getSessionFile() ?? "" }
				: { ...birthFields(spec, session), resourceId: resource.id },
		);
		const semaphore = resource.semaphore;
		if (!semaphore) {
			await shutDownSession(session);
			throw new DelegationError("disposed", "Resource pacing was released");
		}
		const entry: ChildEntry = {
			record,
			session,
			resource,
			semaphore,
			listeners: new Set(),
			disposed: false,
		};
		resource.children.set(record.sessionId, entry);
		if (resource.closed) {
			await disposeChild(entry);
			throw new DelegationError("disposed", `Resource ${resource.id} released during assembly`);
		}
		return {
			sessionId: record.sessionId,
			record,
			runQueued: (task, opts = {}) => runQueued(entry, task, opts),
			steer: async (text) => steerResource(entry, entry.activeRun, text),
			abort: async () => {
				const activeRun = entry.activeRun;
				await abortActiveRun(entry);
				await activeRun?.settled;
			},
			dispose: () => disposeChild(entry),
		};
	}

	function releaseResource(resource: ResourceState): Promise<void> {
		resource.closed = true;
		for (const entry of resource.children.values()) entry.disposed = true;
		for (const entry of resource.children.values()) void abortActiveRun(entry).catch(() => {});
		resource.release ??= (async () => {
			await Promise.allSettled([...resource.pending]);
			const settled = await Promise.allSettled([...resource.children.values()].map(disposeChild));
			resources.delete(resource.id);
			resource.factories.length = 0;
			delete resource.context;
			delete resource.semaphore;
			const failed = settled.find((result) => result.status === "rejected");
			if (failed?.status === "rejected") throw failed.reason;
		})();
		return resource.release;
	}

	async function registerResource(
		id: string,
		input: ResourceContextInput,
		options: ResourceDelegationOptions = {},
	): Promise<ResourceDelegation> {
		resourceSessionDir(delegationRoot, scope, id);
		if (resources.has(id))
			throw new DelegationError("resource-exists", `Resource ${id} is already registered`);
		const semaphore = new Semaphore(options.maxConcurrent ?? slotsPerParent);
		const resource: ResourceState = {
			id,
			context: prepareContext(input),
			semaphore,
			factories: [...(options.childExtensionFactories ?? [])],
			children: new Map(),
			pending: new Set(),
			opening: new Set(),
			closed: false,
		};
		resources.set(id, resource);
		try {
			const context = await preparedContext(resource);
			if (context.model) checkModel(context, context.model);
		} catch (error) {
			await releaseResource(resource);
			throw error;
		}
		return {
			validateModels: async (models) => {
				const admitted = models.map((model) => ({ ...model }));
				return track(resource, async () => {
					const context = await preparedContext(resource);
					assertOpen(resource);
					for (const model of admitted) checkModel(context, model);
				});
			},
			createChild: async (spec) => track(resource, () => createResourceChild(resource, spec)),
			reopenChild: async ({ birth: inputBirth, session }) =>
				track(resource, async () => {
					const birth = validateBirth(resource, inputBirth);
					if (resource.children.has(birth.sessionId) || resource.opening.has(birth.sessionId))
						throw new DelegationError("invalid-child-record", "Child is already live or opening");
					resource.opening.add(birth.sessionId);
					try {
						return await createResourceChild(
							resource,
							{
								info: birth.info,
								visibility: birth.visibility,
								interactive: birth.interactive,
								session,
							},
							birth,
						);
					} finally {
						resource.opening.delete(birth.sessionId);
					}
				}),
			release: () => releaseResource(resource),
		};
	}

	async function disposeChildrenOf(parentSessionId: string): Promise<void> {
		const retiringLifetime = parentLifetimes.get(parentSessionId);
		const replacementLifetime = {};
		parentLifetimes.set(parentSessionId, replacementLifetime);
		const preparations = retiringLifetime
			? [...(pendingParentPreparations.get(retiringLifetime) ?? [])]
			: [];
		const lineage = byParent.get(parentSessionId);
		byParent.delete(parentSessionId);
		semaphores.delete(parentSessionId);
		fallbackRuntimes.delete(parentSessionId);
		const entries = [...(lineage ?? [])].flatMap((id) => {
			const entry = children.get(id);
			return entry ? [entry] : [];
		});
		for (const entry of entries) entry.disposed = true;
		for (const entry of entries) void abortActiveRun(entry).catch(() => {});
		try {
			await Promise.all([...entries.map(disposeChild), withinBudget(Promise.all(preparations))]);
		} finally {
			if (
				parentLifetimes.get(parentSessionId) === replacementLifetime &&
				!byParent.has(parentSessionId) &&
				!pendingParentPreparations.has(replacementLifetime)
			)
				parentLifetimes.delete(parentSessionId);
		}
	}

	return {
		registerResource,
		captureHistory: async (source) => {
			if (source.kind === "session") {
				try {
					return captureSession(source);
				} catch (error) {
					if (error instanceof DelegationError) throw error;
					throw new DelegationError(
						"history-unavailable",
						`Cannot read session evidence: ${String(error)}`,
					);
				}
			}
			const resource = resources.get(source.resourceId);
			if (resource?.opening.has(source.sessionId))
				throw new DelegationError("source-busy", "Resource child is opening");
			const live = resource?.children.get(source.sessionId);
			if (live && (live.activeRun || live.disposed || live.teardown))
				throw new DelegationError("source-busy", "Resource child has work or teardown in flight");
			try {
				const { transcript } = locateResourceTranscript(
					delegationRoot,
					scope,
					source.resourceId,
					source.sessionId,
				);
				return captureBranch(transcript, source.entryId);
			} catch (error) {
				if (error instanceof DelegationError && error.code === "child-transcript-unavailable")
					throw new DelegationError("history-unavailable", error.message);
				if (
					error instanceof DelegationError &&
					(error.code === "invalid-child-transcript" || error.code === "invalid-child-record")
				)
					throw new DelegationError("invalid-history", error.message);
				throw error;
			}
		},
		createChild,
		setMaxConcurrentPerParent: (slots) => {
			assertSlots(slots);
			slotsPerParent = slots;
			for (const semaphore of semaphores.values()) semaphore.resize(slots);
		},
		findChild: (sessionId) => children.get(sessionId)?.handle,
		childrenOf: (parentSessionId) => {
			const ids = byParent.get(parentSessionId);
			if (!ids) return [];
			const handles: ChildHandle[] = [];
			for (const id of ids) {
				const handle = children.get(id)?.handle;
				if (handle) handles.push(handle);
			}
			return handles;
		},
		onLifecycle: (listener) => {
			lifecycleListeners.add(listener);
			return () => lifecycleListeners.delete(listener);
		},
		disposeChildrenOf,
	};
}
