import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	buildSessionContext,
	type SessionEntry,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
	DEFAULT_CONFIG,
	type DelegationRunStatus,
	isSubagentHostMaxConcurrent,
	isTranscriptMessageRole,
	SUBAGENT_DEPTH,
	SUBAGENT_TREE_TURNS,
	type SubagentCeiling,
	type SubagentIsolatedSummary,
	type ThinkingLevel,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import {
	type BackgroundCommands,
	createBackgroundCommands,
	createBackgroundCommandsExtension,
} from "pi-background-commands";
import {
	type ChildAttachment,
	type ChildAttachmentContext,
	type ChildHandle,
	createDelegationService,
	createRunLimiter,
	type DelegationService,
	delegationSessionDir,
	deriveChildSessionFile,
	type RunLimiter,
	type RunStatus,
} from "pi-delegation";
import {
	type AgentApplyRequest,
	type BreakdownApprover,
	type Ceiling,
	createCloneRepoTool,
	createIsolationGuard,
	createPlanTool,
	createReadOnlyBashGuard,
	createSubagents,
	type FindingsContract,
	type FindingsReport,
	type IsolatedBatch,
	type IsolatedBatchHandle,
	type IsolatedWorkspace,
	type IsolationProvider,
	type IsolationRequest,
	isNodeProfile,
	type NodeProfile,
	type PeerHost,
	type PeerNode,
	type PlanWrite,
	questionBookFor,
	type Subagents,
	type SubagentsExtensionOptions,
	subagentsChildAttachment,
	writes,
} from "pi-subagents";
import { projectImages } from "../images";
import { logger } from "../log";
import { dataDir } from "../persistence";
import { trashFile } from "../trash";
import {
	buildSessionSettings,
	canUseSessionResources,
	isInteractiveToolEnabled,
	liveParentContext,
	recordSessionUsage,
	scheduleSessionStatePublish,
	subagentEnabled,
	subagentsEnabled,
} from "./agentSessionManager";
import {
	archiveCommandHistory,
	archiveSubagentRun,
	publishSessionResourcesChanged,
} from "./chatResources";
import { childQuestions } from "./childQuestions";
import { trackCommandPorts } from "./commandPorts";
import {
	childBaseExtensionFactories,
	childExtensionFactories,
	childInstalledExtensionFactories,
} from "./extensions";
import { isHiddenProvider } from "./modelAvailability";
import { getPiRuntime, settledAvailableModels } from "./piRuntime";
import { isHostResourceId, isPiSessionId } from "./resourceIdentity";
import { SKILL_SEARCH_TOOL } from "./skillCatalog";
import { resolveSubagentModel, type SubagentModelSettings } from "./subagentModels";
import { ASK_USER_QUESTION_TOOL } from "./subagentQuestions";
import {
	createRunUsageRecorder,
	reconcileSubagentUsage,
	SUBAGENT_USAGE_KIND,
	type SubagentUsage,
} from "./subagentUsage";
import { notifyExtensionError } from "./webUiContext";

const log = logger("agent");

export function delegationRootDir(): string {
	return join(dataDir(), "delegation");
}

const services = new Map<string, DelegationService>();
let concurrencyResolver: ((workspaceId: string) => number) | null = null;

export function setSubagentConcurrencyResolver(
	resolver: ((workspaceId: string) => number) | null,
): void {
	concurrencyResolver = resolver;
}

let ceilingResolver: ((workspaceId: string | undefined) => SubagentCeiling) | null = null;

/** The ceiling of a workspace, or the global settings' for `undefined`. */
export function setSubagentCeilingResolver(
	resolver: ((workspaceId: string | undefined) => SubagentCeiling) | null,
): void {
	ceilingResolver = resolver;
}

let modelSettingsResolver: (() => SubagentModelSettings) | null = null;

export function setSubagentModelSettingsResolver(
	resolver: (() => SubagentModelSettings) | null,
): void {
	modelSettingsResolver = resolver;
}

export function modelSettings(): SubagentModelSettings {
	return (
		modelSettingsResolver?.() ?? {
			subagentStrongestModel: DEFAULT_CONFIG.subagentStrongestModel,
			subagentFastModel: DEFAULT_CONFIG.subagentFastModel,
			subagentAdvisorModel: DEFAULT_CONFIG.subagentAdvisorModel,
		}
	);
}

let checksResolver: ((workspaceId: string) => readonly string[]) | null = null;

export function setSubagentChecksResolver(
	resolver: ((workspaceId: string) => readonly string[]) | null,
): void {
	checksResolver = resolver;
}

let planWriteObserver: ((workspaceId: string, rootSessionId: string, path: string) => void) | null =
	null;

export function setPlanWriteObserver(
	observer: ((workspaceId: string, rootSessionId: string, path: string) => void) | null,
): void {
	planWriteObserver = observer;
}

export const PLAN_DIR = `${WORKSPACE_CONTEXT_DIR}/plans`;

export type { FindingsReport };

export type SubagentOutcomeHook = (workspaceId: string) => FindingsContract | undefined;

let outcomeHook: SubagentOutcomeHook | null = null;

export function setSubagentOutcomeHook(hook: SubagentOutcomeHook | null): void {
	outcomeHook = hook;
}

let peerHost: PeerHost | null = null;

/** The host's peer chats; absent, `relation: "peer"` is refused as unavailable. */
export function setPeerHost(host: PeerHost | null): void {
	peerHost = host;
}

/** The host's isolated worktrees (`access: "isolated"`); absent, isolated subagents are refused. */
export interface SubagentIsolation {
	prepare(
		request: IsolationRequest & { workspaceId: string; rootSessionId: string },
	): Promise<IsolatedWorkspace>;
	agentMayApply(workspaceId: string): boolean;
	applyForAgent(workspaceId: string, request: AgentApplyRequest): Promise<string>;
	/** Why a parallel batch of `size` parts cannot start in this chat now; undefined = it can. */
	batchRefusal(
		workspaceId: string,
		request: { rootSessionId: string; size: number },
	): string | undefined;
	/** Records an approved `delegate_parallel` batch of a top-level chat. */
	openBatch(workspaceId: string, batch: IsolatedBatch): IsolatedBatchHandle;
	/** The isolated state of a chat's subagents, by child session id. */
	summaries(
		workspaceId: string,
		rootSessionId: string,
	): ReadonlyMap<string, SubagentIsolatedSummary>;
}

let isolation: SubagentIsolation | null = null;

export function setSubagentIsolation(impl: SubagentIsolation | null): void {
	isolation = impl;
}

export function isolatedSummaries(
	workspaceId: string,
	rootSessionId: string,
): ReadonlyMap<string, SubagentIsolatedSummary> {
	return isolation?.summaries(workspaceId, rootSessionId) ?? new Map();
}

export function isolatedAgentApply(workspaceId: string): boolean {
	try {
		return isolation?.agentMayApply(workspaceId) ?? false;
	} catch {
		return false;
	}
}

function isolationProvider(workspaceId: string): IsolationProvider | undefined {
	const impl = isolation;
	if (!impl) return undefined;
	return {
		prepare: (request) => {
			const spawner = services.get(workspaceId)?.findChild(request.parentSessionId);
			return impl.prepare({
				...request,
				workspaceId,
				rootSessionId: spawner?.record.rootSessionId ?? request.parentSessionId,
			});
		},
		agentMayApply: () => impl.agentMayApply(workspaceId),
		applyForAgent: (request) => impl.applyForAgent(workspaceId, request),
		batchRefusal: ({ parentSessionId, size }) =>
			impl.batchRefusal(workspaceId, { rootSessionId: parentSessionId, size }),
		openBatch: (batch) => impl.openBatch(workspaceId, batch),
	};
}

function isolationOption(workspaceId: string): { isolation?: IsolationProvider } {
	const provider = isolationProvider(workspaceId);
	return provider ? { isolation: provider } : {};
}

function rootCwd(service: DelegationService, ctx: ExtensionContext): string {
	const root = service.findChild(ctx.sessionManager.getSessionId())?.record.rootSessionId;
	return (root ? liveParentContext(root)?.cwd : undefined) ?? ctx.cwd;
}

export function subagentCeilingFor(workspaceId: string | undefined): Ceiling {
	const resolved = ceilingResolver?.(workspaceId);
	const treeTurns = resolved ? resolved.treeTurns : DEFAULT_CONFIG.subagentTreeTurns;
	const treeCostUsd = resolved ? resolved.treeCostUsd : DEFAULT_CONFIG.subagentTreeCostUsd;
	return {
		access: resolved?.access ?? DEFAULT_CONFIG.subagentAccess,
		depth: resolved?.maxDepth ?? DEFAULT_CONFIG.subagentMaxDepth,
		backgroundCommands: resolved?.backgroundCommands ?? DEFAULT_CONFIG.subagentBackgroundCommands,
		peers: resolved?.peers ?? DEFAULT_CONFIG.subagentPeers,
		tree: {
			...(treeTurns !== null
				? {
						turns: treeTurns,
						turnsMax: Math.max(treeTurns, resolved?.treeTurnsMax ?? SUBAGENT_TREE_TURNS.maxDefault),
					}
				: {}),
			...(treeCostUsd !== null ? { costUsd: treeCostUsd } : {}),
		},
	};
}

const hostLimiter = createRunLimiter(DEFAULT_CONFIG.subagentHostMaxConcurrent);

/** Live host-wide cap for every workspace service (`null` = the default): depth-1 runs queue, deeper ones fail fast. */
export function setSubagentHostMaxConcurrent(slots: number | null): void {
	hostLimiter.resize(
		isSubagentHostMaxConcurrent(slots) ? slots : DEFAULT_CONFIG.subagentHostMaxConcurrent,
	);
}

export function subagentHostLimiter(): Pick<RunLimiter, "slots" | "running"> {
	return hostLimiter;
}

interface ChildCommands {
	readonly workspaceId: string;
	readonly rootSessionId: string;
	readonly commands: BackgroundCommands;
}

const childCommands = new Map<string, ChildCommands>();

/** Command services of subagents in a chat's tree; each lives as long as its subagent. */
export function childCommandServices(
	workspaceId: string,
	rootSessionId: string,
): { ownerSessionId: string; commands: BackgroundCommands }[] {
	return [...childCommands].flatMap(([ownerSessionId, owned]) =>
		owned.workspaceId === workspaceId && owned.rootSessionId === rootSessionId
			? [{ ownerSessionId, commands: owned.commands }]
			: [],
	);
}

function stopChildCommands(childSessionId: string): void {
	const owned = childCommands.get(childSessionId);
	if (!owned) return;
	for (const snapshot of owned.commands.list())
		if (snapshot.status === "running") owned.commands.find(snapshot.id)?.stop();
}

function publishRoot(workspaceId: string, rootSessionId: string): void {
	if (canUseSessionResources(rootSessionId, workspaceId))
		publishSessionResourcesChanged(workspaceId, rootSessionId);
}

function childCommandsAttachment(
	workspaceId: string,
	ctx: ChildAttachmentContext,
): ChildAttachment {
	const { rootSessionId, sessionId } = ctx;
	const runLive = () => {
		const signal = ctx.runSignal();
		return signal !== undefined && !signal.aborted;
	};
	const commands = createBackgroundCommands({
		sessionId,
		getContext: () => {
			const view = ctx.view();
			if (!view) throw new Error("Subagent session is not ready");
			return view;
		},
		canDeliverCompletion: () => runLive() && canUseSessionResources(rootSessionId, workspaceId),
	});
	let closing = false;
	const history = archiveCommandHistory(
		workspaceId,
		rootSessionId,
		commands,
		() => closing,
		sessionId,
	);
	const ports = trackCommandPorts(workspaceId, sessionId, commands, () =>
		publishRoot(workspaceId, rootSessionId),
	);
	const unsubscribe = commands.onChange(() => publishRoot(workspaceId, rootSessionId));
	childCommands.set(sessionId, { workspaceId, rootSessionId, commands });
	return {
		factories: [createBackgroundCommandsExtension({ service: commands, headless: true })],
		close: async () => {
			closing = true;
			try {
				await commands.dispose();
			} finally {
				history.finish();
				ports.finish();
				unsubscribe();
				childCommands.delete(sessionId);
				publishRoot(workspaceId, rootSessionId);
			}
		},
	};
}

function availableModels(rootSessionId: string, ctx: ExtensionContext) {
	const runtime = liveParentContext(rootSessionId)?.modelRuntime;
	return runtime
		? settledAvailableModels(runtime)
		: ctx.modelRegistry.getAvailable().filter((model) => !isHiddenProvider(model.provider));
}

function ownerOptions(
	workspaceId: string,
	rootSessionIdOf: (ctx: ExtensionContext) => string,
): SubagentsExtensionOptions {
	return {
		delegationRoot: delegationRootDir(),
		scope: workspaceId,
		ceiling: () => subagentCeilingFor(workspaceId),
		readOnlyTools: [SKILL_SEARCH_TOOL],
		readOnlyBashGuard: true,
		checks: () => checksResolver?.(workspaceId) ?? [],
		availableModels: (ctx) => availableModels(rootSessionIdOf(ctx), ctx),
		modelTier: (ctx, request) =>
			resolveSubagentModel(request, availableModels(rootSessionIdOf(ctx), ctx), modelSettings()),
		findingsContract: () => outcomeHook?.(workspaceId),
		...isolationOption(workspaceId),
	};
}

function creditPlan(workspaceId: string, service: DelegationService, write: PlanWrite): void {
	const rootSessionId = service.findChild(write.sessionId)?.record.rootSessionId;
	if (rootSessionId) planWriteObserver?.(workspaceId, rootSessionId, write.path);
}

function attachChildResources(
	workspaceId: string,
	service: DelegationService,
	ctx: ChildAttachmentContext,
): ChildAttachment[] {
	const { rootSessionId } = ctx;
	const subagents = subagentsChildAttachment({
		...ownerOptions(workspaceId, () => rootSessionId),
		service,
		isEnabled: () => subagentsEnabled(workspaceId),
		isAgentEnabled: subagentEnabled,
		canDeliverCompletion: () => canUseSessionResources(rootSessionId, workspaceId),
	})(ctx);
	const profile = ctx.info.profile;
	const commands =
		isNodeProfile(profile) && profile.backgroundCommands && writes(profile.access)
			? childCommandsAttachment(workspaceId, ctx)
			: undefined;
	return [subagents, commands].filter((attachment) => attachment !== undefined);
}

export function refreshSubagentConcurrency(workspaceId?: string): void {
	if (!concurrencyResolver) return;
	for (const [id, service] of services) {
		if (workspaceId === undefined || id === workspaceId) {
			service.setMaxConcurrentPerParent(concurrencyResolver(id));
		}
	}
}

function recordSubagentUsage(parentSessionId: string, usage: SubagentUsage): boolean {
	return recordSessionUsage(parentSessionId, {
		kind: SUBAGENT_USAGE_KIND,
		provider: usage.provider,
		model: usage.model,
		usage: usage.usage,
		note: usage.childSessionId,
	});
}

const runUsage = createRunUsageRecorder(recordSubagentUsage);

export function reconcileSessionSubagentUsage(
	workspaceId: string,
	parentSessionId: string,
	entries: () => readonly SessionEntry[] | undefined,
): Promise<void> {
	return reconcileSubagentUsage({
		dirOf: (sessionId) => delegationSessionDir(delegationRootDir(), workspaceId, sessionId),
		rootSessionId: parentSessionId,
		maxDepth: SUBAGENT_DEPTH.max,
		entries,
		isLive: (childSessionId) => {
			const status = services.get(workspaceId)?.findChild(childSessionId)?.snapshot?.status;
			return status === "queued" || status === "running";
		},
		record: (usage) => recordSubagentUsage(parentSessionId, usage),
	});
}

/** The workspace's service when one exists; reads never create it. */
export function liveDelegationService(workspaceId: string): DelegationService | undefined {
	return services.get(workspaceId);
}

function routeQuestionsToChats(workspaceId: string, service: DelegationService): void {
	const book = questionBookFor(service);
	book.setUserChannel({
		ask: (question) =>
			isInteractiveToolEnabled(ASK_USER_QUESTION_TOOL) &&
			canUseSessionResources(question.rootSessionId, workspaceId),
	});
	book.subscribe((question) => {
		if (!canUseSessionResources(question.rootSessionId, workspaceId)) return;
		publishSessionResourcesChanged(workspaceId, question.rootSessionId);
		scheduleSessionStatePublish(question.rootSessionId);
	});
}

export function delegationServiceFor(workspaceId: string): DelegationService {
	let service = services.get(workspaceId);
	if (!service) {
		const maxConcurrentPerParent = concurrencyResolver?.(workspaceId);
		const created = createDelegationService({
			...(maxConcurrentPerParent === undefined ? {} : { maxConcurrentPerParent }),
			resolveParent: (sessionId) =>
				canUseSessionResources(sessionId, workspaceId) ? liveParentContext(sessionId) : undefined,
			delegationRoot: delegationRootDir(),
			scope: workspaceId,
			modelRuntime: getPiRuntime,
			childBaseExtensionFactories: [
				...childBaseExtensionFactories(),
				createReadOnlyBashGuard((sessionId) => created.findChild(sessionId)),
				createIsolationGuard((sessionId) => created.findChild(sessionId)),
				createPlanTool({
					planDir: (ctx) => join(rootCwd(created, ctx), PLAN_DIR),
					onWritten: (write) => creditPlan(workspaceId, created, write),
				}),
				createCloneRepoTool(),
			],
			childExtensionFactories: childExtensionFactories(workspaceId),
			childInstalledExtensionFactories: childInstalledExtensionFactories(),
			buildChildSettings: buildSessionSettings,
			isModelAllowed: (model) => !isHiddenProvider(model.provider),
			attachChild: (ctx) => attachChildResources(workspaceId, created, ctx),
			runLimiter: hostLimiter,
			onExtensionError: (rootSessionId, error) => {
				if (error.event === "register_mcp_server") return;
				log.warn(
					`subagent extension ${error.extensionPath} failed on ${error.event}: ${error.error}`,
				);
				if (canUseSessionResources(rootSessionId, workspaceId))
					notifyExtensionError(rootSessionId, error);
			},
			childUi: (child) => childQuestions(workspaceId, child),
		});
		created.onLifecycle((event) => {
			const rootSessionId =
				event.type === "child-created" ? event.record.rootSessionId : event.rootSessionId;
			if (event.type === "run-progress") {
				runUsage.progress(rootSessionId, event.sessionId, event.details);
				return;
			}
			if (event.type === "run-terminal") {
				runUsage.terminal(rootSessionId, event.sessionId, event.outcome.details);
				stopChildCommands(event.sessionId);
			}
			if (services.get(workspaceId) === created) archiveSubagentRun(workspaceId, created, event);
			if (canUseSessionResources(rootSessionId, workspaceId)) {
				publishSessionResourcesChanged(workspaceId, rootSessionId);
				scheduleSessionStatePublish(rootSessionId);
			}
		});
		routeQuestionsToChats(workspaceId, created);
		services.set(workspaceId, created);
		service = created;
	}
	return service;
}

export function subagentsFor(
	workspaceId: string,
	isEnabled: () => boolean,
	canDeliverCompletion: () => boolean,
	isAgentEnabled: (name: string) => boolean,
	approveBreakdown: BreakdownApprover,
	peer?: PeerNode,
): Subagents {
	return createSubagents({
		...ownerOptions(workspaceId, (ctx) => ctx.sessionManager.getSessionId()),
		service: delegationServiceFor(workspaceId),
		isEnabled,
		canDeliverCompletion,
		isAgentEnabled,
		approveBreakdown,
		...(peerHost ? { peerHost } : {}),
		...(peer ? { peer } : {}),
	});
}

function liveSessionChildren(workspaceId: string, parentSessionId: string): ChildHandle[] {
	return (services.get(workspaceId)?.childrenOf(parentSessionId) ?? []).filter(
		(child) =>
			child.record.scope === workspaceId &&
			child.record.parentSessionId === parentSessionId &&
			(child.snapshot?.status === "queued" || child.snapshot?.status === "running"),
	);
}

export function hasLiveSessionChildren(workspaceId: string, parentSessionId: string): boolean {
	return liveSessionChildren(workspaceId, parentSessionId).length > 0;
}

/** Cancellation lands synchronously; `settled` resolves once every child's run has actually ended. */
export function stopSessionChildren(
	workspaceId: string,
	parentSessionId: string,
	reason: string,
): { stopped: number; settled: Promise<void> } {
	const children = liveSessionChildren(workspaceId, parentSessionId);
	const settled = Promise.allSettled(
		children.map((child) => child.abort(reason).catch(() => child.dispose())),
	).then(() => {});
	return { stopped: children.length, settled };
}

export async function retireSessionChildren(
	workspaceId: string,
	parentSessionId: string,
	reason: string,
): Promise<void> {
	await stopSessionChildren(workspaceId, parentSessionId, reason).settled;
	const children = services.get(workspaceId)?.childrenOf(parentSessionId) ?? [];
	await Promise.allSettled(children.map((child) => child.retire()));
}

export const INTERRUPTED_ABORT_REASON = "interrupted";

export async function disposeSessionChildren(
	workspaceId: string,
	parentSessionId: string,
): Promise<void> {
	const service = services.get(workspaceId);
	if (!service) return;
	for (const child of service.childrenOf(parentSessionId))
		void child.abort(INTERRUPTED_ABORT_REASON).catch(() => {});
	await service.disposeChildrenOf(parentSessionId);
}

export function removeWorkspaceDelegation(workspaceId: string): void {
	services.delete(workspaceId);
	rmSync(join(delegationRootDir(), workspaceId), { recursive: true, force: true });
}

/** Recoverable twin of `removeWorkspaceDelegation`: the store goes to the Trash, then the service is released. */
export async function trashWorkspaceDelegation(workspaceId: string): Promise<void> {
	assertWorkspaceStorageId(workspaceId);
	const store = join(delegationRootDir(), workspaceId);
	if (existsSync(store)) await trashFile(store);
	services.delete(workspaceId);
}

function assertWorkspaceStorageId(value: string): void {
	if (!isHostResourceId(value)) throw new Error("Invalid workspaceId: not a plain id");
}

function assertSessionId(value: string, label: string): void {
	if (!isPiSessionId(value)) throw new Error(`Invalid ${label}: not a Pi session id`);
}

function lineageTranscript(
	workspaceId: string,
	rootSessionId: string,
	childSessionId: string,
): string | undefined {
	const root = delegationRootDir();
	let level = [rootSessionId];
	for (let depth = 0; depth < SUBAGENT_DEPTH.max && level.length > 0; depth++) {
		const next: string[] = [];
		for (const node of level) {
			const found = deriveChildSessionFile(root, workspaceId, node, childSessionId);
			if (found) return found;
			let names: string[] = [];
			try {
				names = readdirSync(delegationSessionDir(root, workspaceId, node));
			} catch {}
			for (const name of names) {
				const separator = name.indexOf("_");
				if (separator > 0 && name.endsWith(".jsonl"))
					next.push(name.slice(separator + 1, -".jsonl".length));
			}
		}
		level = next.filter(isPiSessionId);
	}
	return undefined;
}

export function readChildTranscript(
	workspaceId: string,
	parentSessionId: string,
	childSessionId: string,
): { messages: TranscriptMessage[]; status?: DelegationRunStatus } {
	assertWorkspaceStorageId(workspaceId);
	assertSessionId(parentSessionId, "parentSessionId");
	assertSessionId(childSessionId, "childSessionId");
	const child = services.get(workspaceId)?.findChild(childSessionId);
	const ownedChild =
		child?.record.scope === workspaceId && child.record.rootSessionId === parentSessionId
			? child
			: undefined;
	const path = ownedChild
		? deriveChildSessionFile(
				delegationRootDir(),
				workspaceId,
				ownedChild.record.parentSessionId,
				childSessionId,
			)
		: lineageTranscript(workspaceId, parentSessionId, childSessionId);
	if (!path) {
		if (ownedChild) return { messages: [], status: ownedChild.snapshot?.status ?? "queued" };
		throw new CodedError(
			"SUBAGENT_TRANSCRIPT_NOT_FOUND",
			`No transcript found for subagent session ${childSessionId}`,
		);
	}
	const sessionManager = SessionManager.open(path);
	const messages = buildSessionContext(sessionManager.getEntries()).messages.filter((message) =>
		isTranscriptMessageRole(message.role),
	) as TranscriptMessage[];
	const status = ownedChild?.snapshot?.status;
	return {
		messages: projectImages(messages, parentSessionId) as TranscriptMessage[],
		...(status !== undefined ? { status } : {}),
	};
}

export interface ReviewSubagentRun {
	childSessionId: string;
	status: RunStatus;
	finalText?: string;
}

const READ_ONLY_REVIEWER: NodeProfile = {
	relation: "worker",
	access: "read-only",
	ask: "none",
	spawn: { depth: 0, agents: [] },
	backgroundCommands: false,
	budget: {},
	depth: 1,
};

/**
 * Spawn the plan-review subagent as a hidden, ephemeral delegation child (V1: hidden + fresh + explicit
 * session), await its run, and dispose it. The child runs with OUR reviewer role (systemPrompt + tool set)
 * plus the reviewer profile — project context files + child extensions (spec tools) — so it follows
 * repository guidance, and returns its final text; the host parses the structured verdict from it.
 * `cwd` runs it in another worktree (a best-of candidate's) instead of the parent's; `readOnly` gives it a
 * read-only profile, so the read-only bash guard holds its bash.
 * See submodule-server-host-plan-review.
 */
export async function runReviewSubagent(
	workspaceId: string,
	parentSessionId: string,
	task: string,
	role: {
		systemPrompt: string;
		tools: string[];
		model?: { provider: string; id: string };
		thinkingLevel?: ThinkingLevel;
		readOnly?: boolean;
	},
	signal?: AbortSignal,
	cwd?: string,
): Promise<ReviewSubagentRun> {
	const child = await delegationServiceFor(workspaceId).createChild({
		parent: parentSessionId,
		info: {
			createdBy: "tool:request_review",
			roleName: "plan-reviewer",
			...(role.readOnly ? { profile: READ_ONLY_REVIEWER } : {}),
		},
		visibility: "hidden",
		...(cwd ? { workspace: { cwd } } : {}),
		session: {
			systemPrompt: role.systemPrompt,
			tools: role.tools,
			extensions: true,
			contextFiles: true,
			...(role.model ? { model: role.model } : {}),
			...(role.thinkingLevel ? { thinkingLevel: role.thinkingLevel } : {}),
		},
	});
	try {
		const outcome = await child.runQueued(task, signal ? { signal } : {});
		return {
			childSessionId: child.sessionId,
			status: outcome.status,
			...(outcome.finalText !== undefined ? { finalText: outcome.finalText } : {}),
		};
	} finally {
		await child.dispose().catch(() => {});
	}
}
