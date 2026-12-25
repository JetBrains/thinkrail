import { AsyncLocalStorage } from "node:async_hooks";
import { createReadStream, existsSync, readdirSync, rmSync, statSync, truncateSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { clampThinkingLevel, getSupportedThinkingLevels, type Usage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	type AgentSessionEvent,
	type CreateAgentSessionOptions,
	createAgentSession,
	type ExtensionCommandContext,
	type ExtensionError,
	type ExtensionFactory,
	type ExtensionUIContext,
	getAgentDir,
	type McpServerConfig,
	type PromptOptions,
	type RegisteredMcpServer,
	type SessionEntry,
	type SessionInfo,
	SessionManager,
	type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
	AgentSettlement,
	ContextBreakdown,
	ImageContent,
	MessageAuthor,
	Model,
	PiEvent,
	QueuedMessageContent,
	QueueLane,
	RefreshedModels,
	RemovedQueuedMessage,
	ReviewFixDetails,
	SessionCompletion,
	SessionCreatedPayload,
	SessionDeletedPayload,
	SessionEventPayload,
	SessionQueueContent,
	SessionQueueState,
	SessionState,
	SessionStateRecord,
	SessionStats,
	SessionSummary,
	SlashCommandInfo,
	ThinkingLevel,
	TranscriptMessage,
	WireModel,
	WireModelAuth,
	WorkspaceSettleObservations,
} from "@thinkrail/contracts";
import {
	blocksWorkspaceSettle,
	canMarkCompletionUnread,
	firstPromptOfTexts,
	isSessionWorking,
	isTranscriptMessageRole,
	normalizeSessionTitle,
	OTHER_AGENT_SKILL_GROUPS,
	readToolResponseMessage,
	sameModel,
	TODO_REVIEW_FIX_CUSTOM_TYPE,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { stripAnsi } from "@thinkrail/shared/stripAnsi";
import {
	type BackgroundCommands,
	createBackgroundCommands,
	createBackgroundCommandsExtension,
} from "pi-background-commands";
import type { ParentContext } from "pi-delegation";
import { RECURSION_GUARD_TOOLS, type Subagents } from "pi-subagents";
import {
	interactiveTools,
	registryExtensionName,
	serverExtensions,
	workspaceFiles,
} from "../extensions";
import { displayTranscriptMessages } from "../history";
import { findImageBlock, type ImageBlock, type ImageSource, projectImages } from "../images";
import { logger } from "../log";
import {
	dataDir,
	loadSessionLifecycle,
	loadSessionReceipts,
	SESSION_LIFECYCLE_VERSION,
	type SessionLifecycle,
	type SessionMetadataLoad,
	type SessionReceipts,
	saveSessionLifecycle,
	saveSessionReceipts,
} from "../persistence";
import { removeWorkspaceResourceHistory } from "../resourceHistory";
import { trashFile } from "../trash";
import {
	anthropicExtraUsageWarningEnabledOnDisk,
	type ExtraUsageSubject,
	shouldWarnAnthropicExtraUsage,
} from "./anthropicExtraUsage";
import {
	AUTHOR_ENTRY,
	answerAuthorEntry,
	attributeMessages,
	chatAuthors,
	chatGuests,
	GUESTS_ENTRY,
	messageAuthorEntry,
	type SessionSender,
	type TurnSender,
} from "./attribution";
import { applyCacheWarmingDefault } from "./cacheWarming";
import {
	archiveCommandHistory,
	interruptedSessionResources,
	publishSessionResourcesChanged,
} from "./chatResources";
import { contextBreakdownOf } from "./contextBreakdown";
import {
	disposeSessionChildren,
	hasLiveSessionChildren,
	reconcileSessionSubagentUsage,
	removeWorkspaceDelegation,
	stopSessionChildren,
	subagentsFor,
} from "./delegation";
import { DiskSessionCache, type DiskSessionSnapshot } from "./diskSessionCache";
import {
	buildResourceLoader,
	disabledExtensions,
	extensionSettingsKey,
	isLoaderPolicyStale,
	listSkillCatalog,
	loadsDisabledExtensionSkills,
	packagePolicyKey,
	providerExtensionPaths,
	SPEC_TOOL_PREFIX,
	specsEnabledFor,
	toSkillCommands,
	withoutSpecRule,
} from "./extensions";
import {
	clearGuestDrivers,
	forgetGuestChat,
	type GuestDriver,
	guestDriversOf,
	guestsNotAllowed,
	noteGuestDriver,
	ownerApprovedCall,
} from "./guestPolicy";
import {
	createMcpSessionHost,
	type McpProjectPolicy,
	type McpSessionHost,
	mcpPolicyOf,
} from "./mcp";
import {
	assertMcpServerDisablableInChat,
	forgetMcpStatus,
	hasFailedMcpReload,
	reconcileMcpSessions,
	recordMcpReloadFailure,
	restartMcpStatus,
	scheduleMcpStatusRefresh,
	showPendingMcpReload,
	watchMcpStatus,
} from "./mcpSessions";
import { refreshModelListings } from "./modelAvailability";
import { createPiSettings } from "./packages";
import {
	getPiRuntimeGeneration,
	type PiRuntimeGeneration,
	refreshCatalogs,
	settledAvailableModels,
	settlePiCredentialWrites,
} from "./piRuntime";
import { catalogProviderAuth } from "./providerAuth";
import { REQUEST_REVIEW_TOOL_NAME } from "./requestReviewTool";
import { resourceInterruptionExtension } from "./resourceInterruptions";
import { declaresServerFallback, disableModelFallback } from "./serverFallback";
import { projectSessionEvent } from "./sessionEventProjection";
import { repairDanglingToolCalls } from "./sessionRepair";
import { deriveSessionState, diskStateEntries } from "./sessionState";
import type { SkillAdmissionContext } from "./skillAdmission";
import {
	assessRespondability,
	buildToolResponseMessage,
	createToolResponseWaiters,
	describeToolResponse,
	hasPendingToolResult,
	RESPONDABILITY_ERRORS,
	type ToolResponseWaiters,
	toolResponseSessionServices,
} from "./toolResponses";
import {
	cancelExtUiForSession,
	captureExtUiDialogs,
	createWebUiContext,
	notifyExtensionError,
	notifyExtUi,
	pendingExtUiDialog,
	publishSessionNotice,
	selectForToolCall,
	setExtUiStateChanged,
} from "./webUiContext";

const log = logger("agent");

interface TrackedQueuedMessage {
	stageInput?: StageInput | undefined;
	id: number;
	text: string;
	images?: ImageContent[];
	/** Absent for a message an extension queued. */
	sender?: TurnSender | undefined;
	/** A Stop overtook it while it was prepared. */
	stopped?: true;
}

export type StageInput = (mode?: "scope") => {
	run: <T>(submit: () => Promise<T>) => Promise<T>;
	bindExtensionSend: NonNullable<AgentSession["bindExtensionSend"]>;
	queueExtension: () => StageInput | undefined;
	claim: (command: boolean) => void;
	finish: (queued: boolean) => void;
};

interface PreflightCallbacks {
	onPreflight?: () => void;
	onPreflightFailure?: (error: unknown) => void;
}

type SendOptions = PreflightCallbacks & {
	stage?: StageInput | undefined;
};

type Submission = SendOptions & { sender: TurnSender };

interface InputPreparation {
	sessionId: string;
	lane: QueueLane;
	withdrawn: boolean;
	pending: number;
	held: Array<() => Promise<void>>;
}

interface InputScope {
	input?: InputPreparation;
	finish?: () => void;
}

const preparingInput = new AsyncLocalStorage<InputScope>();

/** What a send may affect, fixed at the moment the person sends it. */
interface SendCapture {
	/** Whether a Stop came after this send, with no later send to end it. */
	stopped: () => boolean;
	dismissDialogs: () => void;
	/** Pi took the message: it answers what was open when it was sent. */
	admitted: () => void;
}

interface SettlementInput extends PreflightCallbacks {
	sender?: TurnSender | undefined;
	preparation?: InputPreparation;
	capture?: SendCapture;
	stageInput?: StageInput | undefined;
	interrupt?: true;
	observation?: ReturnType<StageInput>;
	stage: "raw" | "preparing" | "prepared" | "forwarded" | "rejected" | "stopped";
	kind: QueueLane;
	content: QueuedMessageContent;
	release: () => void;
}

interface QueuedExtension {
	kind: "extension";
	id: number;
	lane: QueueLane;
	message: Parameters<NonNullable<AgentSession["onQueueCustom"]>>[1];
	stageInput: StageInput | undefined;
}

type StagedMessage = SettlementInput | QueuedExtension | { kind: "host"; host: PendingHostMessage };

interface PendingHostMessage {
	id: number;
	readonly sender: TurnSender;
	stageInput?: StageInput | undefined;
	observation?: ReturnType<StageInput>;
	handoff?: ReturnType<typeof Promise.withResolvers<void>>;
	readonly customType: string;
	readonly content: string;
	readonly details: unknown;
	readonly onDropped: (() => void) | undefined;
	readonly onDelivered: (() => void) | undefined;
	queued?: QueuedExtension["message"];
}

interface Entry {
	subagents: Subagents;
	commands: BackgroundCommands;
	unsubscribeCommands: () => void;
	commandHistory: ReturnType<typeof archiveCommandHistory>;
	resourceCascade?: Promise<void>;
	shutdown?: { runner: AgentSession["extensionRunner"]; settled: Promise<void> };
	resourcesClosing: boolean;
	session: AgentSession;
	generation: PiRuntimeGeneration;
	unsubscribe: () => void;
	workspaceId: string;
	lastSettlement: AgentSettlement | null | undefined;
	activeRunIdle: Promise<void> | null;
	settlementInputs: StagedMessage[];
	deliveringInputs: boolean;
	bindExtensionSend?: NonNullable<AgentSession["bindExtensionSend"]>;
	queueExtension?: () => StageInput | undefined;
	queuedExtensions: QueuedExtension[];
	stopsAwaitingAnswer: number;
	interruptPending: { timer?: ReturnType<typeof setTimeout> } | null;
	queuedMessages: Record<QueueLane, TrackedQueuedMessage[]>;
	nextQueuedMessageId: number;
	hostMessages: PendingHostMessage[];
	manualCompactionInProgress: boolean;
	piCompactionInProgress: boolean;
	reloadPending: boolean;
	reloadRunning: Promise<void> | null;
	reloadPolicyGeneration: number;
	preflightReleases: Set<() => void>;
	heldReservations: Set<() => void>;
	disposed: boolean;
	registered: boolean;
	subagentToolsRefreshPending: boolean;
	reviewToolRefreshPending: boolean;
	extensionToolsRefreshPending: boolean;
	withheldExtensionTools: Set<string>;
	nudgePromptPending: boolean;
	lastPublishedState: string | null;
	firstPrompt: string | null;
	firstPromptScanned: number;
	toolResponseWaiters: ToolResponseWaiters;
	mcpHost: McpSessionHost;
	extraUsageWarned: boolean;
	unavailableModel: UnavailableModel | undefined;
	/** Senders of prompts handed to pi while idle, until their user message starts. */
	promptSenders: SessionSender[];
	/** Queued messages pi took off a lane, until their user message starts. */
	deliveredSenders: { text: string; sender: SessionSender }[];
	/** Authors of the user messages this process saw start, for the live events about them. */
	messageAuthors: WeakMap<object, MessageAuthor>;
	/** Authors of answers to tool calls, for the live results that carry them. */
	answerAuthors: Map<string, MessageAuthor>;
	/** The last Stop that no send has followed; a message sent before it stays held. */
	stop: object | null;
}

type SavedModelRef = Pick<WireModel, "provider" | "id">;
type UnavailableModel = SavedModelRef | "unoffered";

const sessions = new Map<string, Entry>();
let sessionLifecycleGeneration = 0;
const workspaceLifecycleGenerations = new Map<string, number>();
const closingWorkspaces = new Map<string, number>();
const pendingSessionPreparations = new Map<string, Set<Promise<unknown>>>();
const preparingEntries = new Map<string, Entry>();
const sessionTeardowns = new Map<string, Promise<void>>();
const tearingDownEntries = new Map<string, Entry>();

interface WorkspaceLifecycleToken {
	global: number;
	workspace: number;
}

function captureWorkspaceLifecycle(workspaceId: string): WorkspaceLifecycleToken {
	return {
		global: sessionLifecycleGeneration,
		workspace: workspaceLifecycleGenerations.get(workspaceId) ?? 0,
	};
}

function workspaceAcceptsSessions(workspaceId: string, token: WorkspaceLifecycleToken): boolean {
	return (
		token.global === sessionLifecycleGeneration &&
		token.workspace === (workspaceLifecycleGenerations.get(workspaceId) ?? 0) &&
		!closingWorkspaces.has(workspaceId)
	);
}

function trackSessionPreparation<T>(
	workspaceId: string,
	token: WorkspaceLifecycleToken,
	operation: () => Promise<T>,
): Promise<T> {
	if (!workspaceAcceptsSessions(workspaceId, token))
		return Promise.reject(new Error(`Workspace is unavailable: ${workspaceId}`));
	const pending = operation();
	let preparations = pendingSessionPreparations.get(workspaceId);
	if (!preparations) {
		preparations = new Set();
		pendingSessionPreparations.set(workspaceId, preparations);
	}
	const scope = preparations;
	scope.add(pending);
	return pending.finally(() => {
		scope.delete(pending);
		if (scope.size === 0 && pendingSessionPreparations.get(workspaceId) === scope)
			pendingSessionPreparations.delete(workspaceId);
	});
}

let sessionMetadataRoot: string | null = null;
let sessionLifecycle: SessionLifecycle | null = null;
let sessionReceipts: SessionReceipts | null | undefined;
const diskSessionCache = new DiskSessionCache();

function loadedSessionMetadata<T>(load: SessionMetadataLoad<T>): T | null {
	if (load.kind === "loaded") return load.value;
	if (load.kind === "set-aside") {
		log.warn(
			`${load.file} was unreadable; ${load.setAsidePath ? `moved it to ${load.setAsidePath}` : "could not move it aside"} and rebuilding session state`,
			load.error,
		);
	}
	return null;
}

function ensureSessionMetadata(): void {
	const root = dataDir();
	if (sessionMetadataRoot === root && sessionLifecycle) return;
	diskSessionCache.clear();
	const loadedLifecycle = loadedSessionMetadata(loadSessionLifecycle());
	const loadedReceipts = loadedSessionMetadata(loadSessionReceipts());
	sessionMetadataRoot = root;
	sessionLifecycle = loadedLifecycle ?? {
		version: SESSION_LIFECYCLE_VERSION,
		completionBySession: {},
		cancelledRunBySession: {},
	};
	sessionReceipts = loadedLifecycle ? loadedReceipts : null;
}

function lifecycle(): SessionLifecycle {
	ensureSessionMetadata();
	if (!sessionLifecycle) throw new Error("Session lifecycle metadata is unavailable");
	return sessionLifecycle;
}

function receipts(): SessionReceipts | null {
	ensureSessionMetadata();
	return sessionReceipts ?? null;
}

function omitMetadataKey<T>(record: Record<string, T>, key: string): Record<string, T> {
	const { [key]: _removed, ...rest } = record;
	return rest;
}

function removeSessionStateMetadata(sessionId: string): void {
	const currentLifecycle = lifecycle();
	const nextLifecycle: SessionLifecycle = {
		...currentLifecycle,
		completionBySession: omitMetadataKey(currentLifecycle.completionBySession, sessionId),
		cancelledRunBySession: omitMetadataKey(currentLifecycle.cancelledRunBySession, sessionId),
	};
	saveSessionLifecycle(nextLifecycle);
	sessionLifecycle = nextLifecycle;
	const currentReceipts = receipts();
	if (currentReceipts) {
		const nextReceipts: SessionReceipts = {
			...currentReceipts,
			handledCompletionBySession: omitMetadataKey(
				currentReceipts.handledCompletionBySession,
				sessionId,
			),
		};
		saveSessionReceipts(nextReceipts);
		sessionReceipts = nextReceipts;
	}
}

export async function usePiRuntime<T>(
	operation: (
		runtime: PiRuntimeGeneration["runtime"],
		generation: PiRuntimeGeneration,
	) => Promise<T> | T,
): Promise<T> {
	const generation = await getPiRuntimeGeneration();
	return operation(generation.runtime, generation);
}

const deletedSessions = new Map<string, string>();

const deletingSessions = new Map<string, { workspaceId: string; done: Promise<void> }>();

function isSessionDeleted(sessionId: string, workspaceId: string): boolean {
	return deletedSessions.get(sessionId) === workspaceId;
}

function sessionIsTearingDown(sessionId: string): boolean {
	return sessionTeardowns.has(sessionId);
}

function sessionCanAttach(sessionId: string, workspaceId: string): boolean {
	return (
		!isSessionDeleted(sessionId, workspaceId) &&
		!sessionIsTearingDown(sessionId) &&
		!closingWorkspaces.has(workspaceId)
	);
}

export type { SessionEventPayload };

type SessionEventPublisher = (payload: SessionEventPayload, workspaceId: string) => void;

let publish: SessionEventPublisher = () => {};
/** Every event carries its workspace, so a detached session's publication can be scoped as well as a live one's. */
export function setSessionPublisher(fn: SessionEventPublisher): void {
	publish = fn;
}

let publishCreated: (payload: SessionCreatedPayload) => void = () => {};
export function setSessionCreatedPublisher(fn: (payload: SessionCreatedPayload) => void): void {
	publishCreated = fn;
}

let publishDeleted: (payload: SessionDeletedPayload) => void = () => {};
export function setSessionDeletedPublisher(fn: (payload: SessionDeletedPayload) => void): void {
	publishDeleted = fn;
}

let publishState: (record: SessionStateRecord) => void = () => {};
export function setSessionStatePublisher(fn: (record: SessionStateRecord) => void): void {
	publishState = fn;
	setExtUiStateChanged((sessionId) => {
		const entry = sessions.get(sessionId);
		if (entry) publishEntryState(entry);
	});
}

let resolveProjectId: (workspaceId: string) => string | null = () => null;
export function setSessionProjectResolver(fn: (workspaceId: string) => string | null): void {
	resolveProjectId = fn;
}

function persistedCompletion(sessionId: string) {
	const stateReceipts = receipts();
	return stateReceipts?.baselineComplete
		? (lifecycle().completionBySession[sessionId] ?? null)
		: undefined;
}

export function sessionCompletionOf(sessionId: string): SessionCompletion | null {
	return persistedCompletion(sessionId)?.completion ?? null;
}

function backgroundWorkActive(entry: Entry): boolean {
	return (
		entry.commands
			.list()
			.some((command) => command.status === "running" || command.status === "stopping") ||
		hasLiveSessionChildren(entry.workspaceId, entry.session.sessionId)
	);
}

function hasActiveRun(entry: Entry): boolean {
	return entry.activeRunIdle !== null || entry.session.isStreaming;
}

function isCompacting(entry: Entry): boolean {
	return (
		entry.manualCompactionInProgress || entry.piCompactionInProgress || entry.session.isCompacting
	);
}

function hasInputReservation(entry: Entry): boolean {
	return entry.preflightReleases.size > 0 || entry.heldReservations.size > 0;
}

function stateFromEntry(entry: Entry): SessionState {
	const sessionId = entry.session.sessionId;
	const state = deriveSessionState({
		entries: entry.session.sessionManager.getBranch(),
		isStreaming: hasActiveRun(entry),
		pendingMessageCount:
			entry.session.pendingMessageCount +
			entry.settlementInputs.filter((input) => "content" in input).length,
		backgroundWorkActive: backgroundWorkActive(entry),
		lastSettlement: entry.lastSettlement,
		lifecycleCompletion:
			entry.lastSettlement === undefined ? persistedCompletion(sessionId) : undefined,
		liveInteraction: entry.toolResponseWaiters.currentInteraction(),
		liveRegistry: true,
		interactiveTools: enabledInteractiveTools(),
		pendingDialog: pendingExtUiDialog(sessionId),
		handledCompletionId: receipts()?.handledCompletionBySession[sessionId],
		cancelledRunId: lifecycle().cancelledRunBySession[sessionId],
	});
	if (isCompacting(entry) || hasInputReservation(entry)) state.settleBusy = true;
	const input = state.needsInput;
	if (
		state.execution === "running" &&
		input?.kind === "tool-response" &&
		entry.toolResponseWaiters.blocksTurn(
			input.toolCallId,
			entry.session.agent.state.pendingToolCalls,
		)
	) {
		input.blocksTurn = true;
	}
	return state;
}

function enabledInteractiveTools() {
	const disabled = disabledExtensions();
	return interactiveTools((name) => disabled.has(name));
}

function* userTextsOf(entries: readonly SessionEntry[]): Generator<string> {
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		const { content } = entry.message;
		yield typeof content === "string"
			? content
			: content
					.filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
					.map((part) => part.text)
					.join("");
	}
}

function firstPromptOf(entries: readonly SessionEntry[]): { firstPrompt?: string } {
	const head = firstPromptOfTexts(userTextsOf(entries));
	return head ? { firstPrompt: head } : {};
}

function entryFirstPrompt(entry: Entry): { firstPrompt?: string } {
	if (entry.firstPrompt === null) {
		const manager = entry.session.sessionManager;
		const count = manager.getEntryCount();
		if (count !== entry.firstPromptScanned) {
			const head = firstPromptOfTexts(
				userTextsOf(manager.getEntries().slice(entry.firstPromptScanned)),
			);
			entry.firstPrompt = head ?? null;
			entry.firstPromptScanned = count;
		}
	}
	return entry.firstPrompt === null ? {} : { firstPrompt: entry.firstPrompt };
}

function displayedSessionTitle(name: string | undefined): string {
	return name === undefined ? "" : stripAnsi(name);
}

function entryTitle(entry: Entry): string {
	return displayedSessionTitle(entry.session.sessionName);
}

function publishEntryState(entry: Entry): void {
	if (sessions.get(entry.session.sessionId) !== entry) return;
	const projectId = resolveProjectId(entry.workspaceId);
	if (!projectId) return;
	const state = stateFromEntry(entry);
	const title = entryTitle(entry);
	const firstPrompt = entryFirstPrompt(entry);
	const serialized = JSON.stringify({ state, title, ...firstPrompt });
	if (entry.lastPublishedState === serialized) return;
	entry.lastPublishedState = serialized;
	publishState({
		sessionId: entry.session.sessionId,
		workspaceId: entry.workspaceId,
		projectId,
		state,
		title,
		...firstPrompt,
	});
}

const scheduledStatePublishes = new Set<Entry>();

function scheduleEntryStatePublish(entry: Entry): void {
	if (scheduledStatePublishes.has(entry)) return;
	scheduledStatePublishes.add(entry);
	setImmediate(() => {
		scheduledStatePublishes.delete(entry);
		publishEntryState(entry);
	});
}

export function scheduleSessionStatePublish(sessionId: string): void {
	const entry = sessions.get(sessionId);
	if (entry) scheduleEntryStatePublish(entry);
}

function diskStateRecord(
	sessionId: string,
	workspace: { id: string; projectId: string },
	snapshot: DiskSessionSnapshot,
	legacy = false,
): SessionStateRecord {
	return {
		sessionId,
		workspaceId: workspace.id,
		projectId: workspace.projectId,
		state: stateFromDisk(sessionId, snapshot, legacy),
		title: snapshot.title,
		...(snapshot.firstPrompt ? { firstPrompt: snapshot.firstPrompt } : {}),
	};
}

function diskSnapshot(manager: SessionManager): DiskSessionSnapshot {
	const branch = manager.getBranch();
	const last = branch.at(-1);
	return {
		entries: diskStateEntries(branch),
		title: displayedSessionTitle(manager.getSessionName()),
		...firstPromptOf(manager.getEntries()),
		lastActivityAt: last ? Date.parse(last.timestamp) || 0 : 0,
	};
}

function readDiskSnapshot(path: string): DiskSessionSnapshot {
	return diskSessionCache.read(path, () => diskSnapshot(SessionManager.open(path)));
}

function stateFromDisk(
	sessionId: string,
	snapshot: DiskSessionSnapshot,
	legacy = false,
): SessionState {
	return deriveSessionState({
		entries: snapshot.entries,
		isStreaming: false,
		pendingMessageCount: 0,
		backgroundWorkActive: false,
		lastSettlement: undefined,
		lifecycleCompletion: legacy ? undefined : persistedCompletion(sessionId),
		liveInteraction: null,
		liveRegistry: false,
		interactiveTools: enabledInteractiveTools(),
		pendingDialog: null,
		handledCompletionId: receipts()?.handledCompletionBySession[sessionId],
		cancelledRunId: lifecycle().cancelledRunBySession[sessionId],
	});
}

export function getSessionState(sessionId: string): SessionState {
	return stateFromEntry(mustGetEntry(sessionId));
}

export function hasBusySession(workspaceId: string): boolean {
	if ((pendingSessionPreparations.get(workspaceId)?.size ?? 0) > 0) return true;
	for (const [sessionId, entry] of sessions) {
		if (entry.workspaceId !== workspaceId || isSessionDeleted(sessionId, workspaceId)) continue;
		const state = stateFromEntry(entry);
		if (
			state.settleBusy ||
			isSessionWorking(state) ||
			state.needsInput !== null ||
			state.queuedCount > 0
		)
			return true;
	}
	return false;
}

export function hasActivelyWorkingSession(workspaceId: string): boolean {
	if ((pendingSessionPreparations.get(workspaceId)?.size ?? 0) > 0) return true;
	for (const [sessionId, entry] of sessions) {
		if (entry.workspaceId !== workspaceId || isSessionDeleted(sessionId, workspaceId)) continue;
		if (blocksWorkspaceSettle(stateFromEntry(entry))) return true;
	}
	return false;
}

export async function hasPendingInputSession(workspace: SessionStateWorkspace): Promise<boolean> {
	const records = await collectSessionStates([workspace], false);
	return records.some((record) => record.state.needsInput !== null);
}

function stateRecordForEntry(entry: Entry): SessionStateRecord {
	const projectId = resolveProjectId(entry.workspaceId);
	if (!projectId) throw new Error(`Unknown workspace: ${entry.workspaceId}`);
	return {
		sessionId: entry.session.sessionId,
		workspaceId: entry.workspaceId,
		projectId,
		state: stateFromEntry(entry),
		title: entryTitle(entry),
		...entryFirstPrompt(entry),
	};
}

/** A live session's current state record. */
export function sessionStateRecordOf(sessionId: string): SessionStateRecord {
	return stateRecordForEntry(mustGetEntry(sessionId));
}

export function acknowledgeCompletion(
	sessionId: string,
	completionId: string,
): { acknowledged: boolean; record: SessionStateRecord } {
	const entry = mustGetEntry(sessionId);
	const currentReceipts = receipts();
	if (!currentReceipts?.baselineComplete) throw new Error("Session state is not initialized");
	const currentState = stateFromEntry(entry);
	if (currentState.completion?.completionId !== completionId || !currentState.completionUnread) {
		return { acknowledged: false, record: stateRecordForEntry(entry) };
	}
	const nextReceipts: SessionReceipts = {
		...currentReceipts,
		handledCompletionBySession: {
			...currentReceipts.handledCompletionBySession,
			[sessionId]: completionId,
		},
	};
	saveSessionReceipts(nextReceipts);
	sessionReceipts = nextReceipts;
	publishEntryState(entry);
	return { acknowledged: true, record: stateRecordForEntry(entry) };
}

function settlingRun(entry: Entry): Promise<void> | null {
	return entry.session.isStreaming ? null : entry.activeRunIdle;
}

function eligibleForDelivery(input: StagedMessage): boolean {
	return !("stage" in input) || (input.stage !== "rejected" && input.stage !== "stopped");
}

function hasStagedPredecessor(entry: Entry, lane: QueueLane | "host"): boolean {
	if (
		entry.stopsAwaitingAnswer ||
		entry.interruptPending ||
		(lane === "host" && entry.deliveringInputs)
	)
		return true;
	return entry.settlementInputs.some((input) => {
		if (!eligibleForDelivery(input)) return false;
		if (lane === "host") return true;
		if (input.kind === "extension") return input.lane === lane;
		return input.kind === "host" ? lane === "followUp" : !!input.interrupt || input.kind === lane;
	});
}

export function nudgeSession(
	sessionId: string,
	sender: TurnSender,
	text: string,
	images?: ImageContent[],
): {
	disposition: "needs_input" | "queued" | "prompted";
	send: (stage?: StageInput) => Promise<void>;
} {
	const entry = mustGetEntry(sessionId);
	const state = stateFromEntry(entry);
	if (state.needsInput) return { disposition: "needs_input", send: () => Promise.resolve() };
	if (settlingRun(entry) || hasStagedPredecessor(entry, "followUp")) {
		return {
			disposition: "queued",
			send: (stage) => followUpEntry(entry, text, images, "nudge", { stage, sender }),
		};
	}
	if (entry.session.isStreaming || entry.nudgePromptPending) {
		return {
			disposition: "queued",
			send: async (stage) => {
				admitText(entry, sender, text);
				await queueNativeInput(entry, "followUp", text, images, false, { stage, sender });
			},
		};
	}
	entry.nudgePromptPending = true;
	return {
		disposition: "prompted",
		send: async (stage) => {
			try {
				await promptSession(sessionId, sender, text, images, { stage });
			} finally {
				entry.nudgePromptPending = false;
			}
		},
	};
}

function recordSettlement(entry: Entry, terminal: AgentSettlement | null): void {
	const sessionId = entry.session.sessionId;
	const observed = deriveSessionState({
		entries: entry.session.sessionManager.getBranch(),
		isStreaming: false,
		pendingMessageCount: entry.session.pendingMessageCount,
		backgroundWorkActive: false,
		lastSettlement: terminal,
		lifecycleCompletion: undefined,
		liveInteraction: entry.toolResponseWaiters.currentInteraction(),
		liveRegistry: true,
		interactiveTools: enabledInteractiveTools(),
		pendingDialog: pendingExtUiDialog(sessionId),
		handledCompletionId: receipts()?.handledCompletionBySession[sessionId],
		cancelledRunId: lifecycle().cancelledRunBySession[sessionId],
	});
	if (!observed.runId || !observed.completion) return;
	const current = lifecycle();
	const next: SessionLifecycle = {
		...current,
		completionBySession: {
			...current.completionBySession,
			[sessionId]: { runId: observed.runId, completion: observed.completion },
		},
	};
	saveSessionLifecycle(next);
	sessionLifecycle = next;
}

function markCancelledRun(entry: Entry): void {
	const state = stateFromEntry(entry);
	if (!state.runId) return;
	const current = lifecycle();
	if (current.cancelledRunBySession[entry.session.sessionId] === state.runId) return;
	const next: SessionLifecycle = {
		...current,
		cancelledRunBySession: {
			...current.cancelledRunBySession,
			[entry.session.sessionId]: state.runId,
		},
	};
	sessionLifecycle = next;
	try {
		saveSessionLifecycle(next);
	} catch (error) {
		log.warn(`session cancellation state was not persisted for ${entry.session.sessionId}`, error);
	}
}

let sessionManagerFactory: (cwd: string) => SessionManager = (cwd) => SessionManager.create(cwd);
export function setSessionManagerFactory(factory: (cwd: string) => SessionManager): void {
	sessionManagerFactory = factory;
}

const defaultSkillAdmission = (): SkillAdmissionContext => ({
	trusted: false,
	piResourceTrusted: false,
	acknowledged: [],
	disabled: [],
	disabledGroups: [],
	enabledGroups: [],
	otherAgentSkills: false,
	overrides: {},
});
let skillAdmissionResolver: (workspaceId: string) => SkillAdmissionContext = defaultSkillAdmission;
export function setSkillAdmissionResolver(
	resolver: ((workspaceId: string) => SkillAdmissionContext) | null,
): void {
	skillAdmissionResolver = resolver ?? defaultSkillAdmission;
}

const defaultMcpPolicy = (): McpProjectPolicy => mcpPolicyOf(undefined);
let mcpPolicyResolver: (workspaceId: string) => McpProjectPolicy = defaultMcpPolicy;
export function setMcpPolicyResolver(
	resolver: ((workspaceId: string) => McpProjectPolicy) | null,
): void {
	mcpPolicyResolver = resolver ?? defaultMcpPolicy;
}

type McpToolGrantWriter = (
	workspaceId: string,
	server: string,
	target: string,
	tool: string,
) => void;
let mcpToolGrantWriter: McpToolGrantWriter = () => {};
export function setMcpToolGrantWriter(writer: McpToolGrantWriter): void {
	mcpToolGrantWriter = writer;
}

function piResourceTrustFor(workspaceId: string): boolean {
	return skillAdmissionResolver(workspaceId).piResourceTrusted;
}

const enabledByDefault = (): boolean => true;
let subagentsEnabledResolver: (workspaceId: string) => boolean = enabledByDefault;
export function setSubagentsEnabledResolver(
	resolver: ((workspaceId: string) => boolean) | null,
): void {
	subagentsEnabledResolver = resolver ?? enabledByDefault;
}

let subagentEnabledResolver: (name: string) => boolean = enabledByDefault;
export function setSubagentEnabledResolver(resolver: ((name: string) => boolean) | null): void {
	subagentEnabledResolver = resolver ?? enabledByDefault;
}

function subagentEnabled(name: string): boolean {
	try {
		return subagentEnabledResolver(name);
	} catch {
		return false;
	}
}

function subagentsEnabled(workspaceId: string): boolean {
	try {
		return subagentsEnabledResolver(workspaceId);
	} catch {
		return false;
	}
}

function isSubagentTool(name: string): boolean {
	return RECURSION_GUARD_TOOLS.some((toolName) => toolName === name);
}

function applySubagentTools(entry: Entry): void {
	const withoutSubagents = entry.session
		.getActiveToolNames()
		.filter((name) => !isSubagentTool(name));
	entry.session.setActiveToolsByName(
		subagentsEnabled(entry.workspaceId)
			? [...withoutSubagents, ...RECURSION_GUARD_TOOLS]
			: withoutSubagents,
	);
	entry.subagentToolsRefreshPending = false;
}

export function refreshSubagentTools(workspaceId?: string): void {
	for (const entry of sessions.values()) {
		if (workspaceId !== undefined && entry.workspaceId !== workspaceId) continue;
		if (entry.session.isStreaming) entry.subagentToolsRefreshPending = true;
		else applySubagentTools(entry);
	}
}

// Injected by the host (never an agent → settings edge, see agent/SPEC.md); default on. Gates the
// worker's in-session request_review tool live: `setActiveToolsByName` rebuilds the system prompt from
// only the active tools' guidelines, so toggling the tool off also drops its guidance. The Review button
// path (startPlanReview) is separate and unaffected.
let agentReviewEnabledResolver: (workspaceId: string) => boolean = enabledByDefault;
export function setAgentReviewEnabledResolver(
	resolver: ((workspaceId: string) => boolean) | null,
): void {
	agentReviewEnabledResolver = resolver ?? enabledByDefault;
}

function agentReviewEnabled(workspaceId: string): boolean {
	try {
		return agentReviewEnabledResolver(workspaceId);
	} catch {
		return false;
	}
}

function applyReviewTool(entry: Entry): void {
	const withoutReview = entry.session
		.getActiveToolNames()
		.filter((name) => name !== REQUEST_REVIEW_TOOL_NAME);
	entry.session.setActiveToolsByName(
		agentReviewEnabled(entry.workspaceId)
			? [...withoutReview, REQUEST_REVIEW_TOOL_NAME]
			: withoutReview,
	);
	entry.reviewToolRefreshPending = false;
}

export function refreshAgentReviewTool(workspaceId?: string): void {
	for (const entry of sessions.values()) {
		if (workspaceId !== undefined && entry.workspaceId !== workspaceId) continue;
		if (entry.session.isStreaming) entry.reviewToolRefreshPending = true;
		else applyReviewTool(entry);
	}
}

function applySpecTools(entry: Entry): void {
	if (specsEnabledFor(entry.workspaceId)) return;
	const active = entry.session.getActiveToolNames();
	const kept = active.filter((name) => !name.startsWith(SPEC_TOOL_PREFIX));
	if (kept.length !== active.length) entry.session.setActiveToolsByName(kept);
}

function applyExtensionTools(entry: Entry, { allowReload = true } = {}): void {
	entry.extensionToolsRefreshPending = false;
	const { session } = entry;
	const disabled = disabledExtensions();
	const owners = new Map<string, string>();
	for (const tool of session.getAllTools()) {
		const owner = registryExtensionName(tool.sourceInfo.path);
		if (owner !== undefined) owners.set(tool.name, owner);
	}
	const isOff = (tool: string): boolean => disabled.has(owners.get(tool) ?? "");
	const active = session.getActiveToolNames();
	for (const tool of active.filter(isOff)) entry.withheldExtensionTools.add(tool);
	const restored: string[] = [];
	for (const tool of entry.withheldExtensionTools) {
		if (owners.has(tool) && isOff(tool)) continue;
		entry.withheldExtensionTools.delete(tool);
		if (owners.has(tool) && !active.includes(tool)) restored.push(tool);
	}
	const kept = active.filter((tool) => !isOff(tool));
	if (kept.length !== active.length || restored.length > 0) {
		session.setActiveToolsByName([...kept, ...restored]);
	}
	if (!allowReload || entry.reloadRunning) return;
	if (
		enabledExtensionMissing(session, disabled) ||
		loadsDisabledExtensionSkills(session.resourceLoader.getSkills().skills) ||
		isLoaderPolicyStale(session.resourceLoader)
	) {
		void requestSessionReload(session.sessionId).catch((error) => {
			if (!entry.disposed && !entry.resourcesClosing && !hasFailedMcpReload(session.sessionId)) {
				log.warn(`extension reload failed for ${session.sessionId}`, error);
			}
		});
	}
}

function activateRegistryTools(entry: Entry): void {
	const { session } = entry;
	const disabled = disabledExtensions();
	const active = new Set(session.getActiveToolNames());
	const inactive = session
		.getAllTools()
		.filter((tool) => {
			const owner = registryExtensionName(tool.sourceInfo.path);
			return (
				owner !== undefined &&
				!disabled.has(owner) &&
				!active.has(tool.name) &&
				(tool.exposure === "direct" || tool.exposure === "model-only") &&
				session.getToolDefinition(tool.name)?.defaultActive !== false
			);
		})
		.map((tool) => tool.name);
	if (inactive.length > 0) session.setActiveToolsByName([...active, ...inactive]);
}

function enabledExtensionMissing(session: AgentSession, disabled: ReadonlySet<string>): boolean {
	const { extensions, errors } = session.resourceLoader.getExtensions();
	const present = new Set(
		[...extensions.map((extension) => extension.path), ...errors.map((error) => error.path)].map(
			(path) => registryExtensionName(path),
		),
	);
	return serverExtensions().some(
		({ extension }) =>
			(extension.extensions.length > 0 || extension.sessionExtensions !== undefined) &&
			!disabled.has(extension.name) &&
			!present.has(extension.name),
	);
}

let extensionPolicy = { key: "", generation: 0 };
function noteExtensionPolicy(): void {
	const key = `${[...disabledExtensions()].sort().join("\n")}\0${packagePolicyKey()}\0${extensionSettingsKey()}`;
	if (key !== extensionPolicy.key) {
		extensionPolicy = { key, generation: extensionPolicy.generation + 1 };
	}
}

export function refreshExtensionTools(): void {
	noteExtensionPolicy();
	for (const entry of sessions.values()) {
		if (entry.session.isStreaming) entry.extensionToolsRefreshPending = true;
		else applyExtensionTools(entry);
		scheduleEntryStatePublish(entry);
	}
}

export async function refreshSkillAdmission(): Promise<void> {
	await Promise.all(
		[...sessions.values()].map(async (entry) => {
			if (entry.disposed || entry.resourcesClosing) return;
			const { session } = entry;
			try {
				if (entry.reloadRunning) {
					await requestSessionReload(session.sessionId);
					return;
				}
				const catalog = await listSkillCatalog(
					session.sessionManager.getCwd(),
					skillAdmissionResolver(entry.workspaceId),
				);
				const loaded = new Set(
					session.resourceLoader.getSkills().skills.map((skill) => skill.filePath),
				);
				const stale = catalog.some(
					(skill) =>
						(skill.plugin !== undefined || OTHER_AGENT_SKILL_GROUPS.includes(skill.group)) &&
						(skill.decision === "load") !== loaded.has(skill.sourceInfo.path),
				);
				if (stale) await requestSessionReload(session.sessionId);
			} catch (error) {
				if (!entry.disposed && !entry.resourcesClosing && !hasFailedMcpReload(session.sessionId)) {
					log.warn(`skill admission reload failed for ${session.sessionId}`, error as Error);
				}
			}
		}),
	);
}

function hasDeletionTombstone(sessionId: string): boolean {
	return deletedSessions.has(sessionId);
}

function mustGetEntry(sessionId: string): Entry {
	if (hasDeletionTombstone(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
	const entry = sessions.get(sessionId);
	if (!entry) throw new Error(`Unknown session: ${sessionId}`);
	return entry;
}

function mustGet(sessionId: string): AgentSession {
	return mustGetEntry(sessionId).session;
}

export function hasSession(sessionId: string): boolean {
	return sessions.has(sessionId) && !hasDeletionTombstone(sessionId);
}

export function getSessionWorkspaceId(sessionId: string): string | undefined {
	return sessions.get(sessionId)?.workspaceId;
}

export function getSessionAttribution(sessionId: string): string | undefined {
	return sessions.get(sessionId)?.workspaceId ?? preparingEntries.get(sessionId)?.workspaceId;
}

export function getSessionRuntimeGeneration(sessionId: string): PiRuntimeGeneration | undefined {
	return hasSession(sessionId) ? sessions.get(sessionId)?.generation : undefined;
}

function transcriptMessages(session: AgentSession): TranscriptMessage[] {
	const manager = session.sessionManager;
	const display = displayTranscriptMessages(manager.getEntries(), manager.getLeafId());
	const live = session.messages.filter((message) =>
		isTranscriptMessageRole(message.role),
	) as TranscriptMessage[];
	const cut = display.findLastIndex((message) => message.role === "compactionSummary");
	if (cut < 0) return live;
	const liveCut = live.findLastIndex((message) => message.role === "compactionSummary");
	if (liveCut < 0) return display;
	return [...display.slice(0, cut), ...live.slice(liveCut)];
}

export async function reloadSessionResources(sessionId: string): Promise<void> {
	const entry = mustGetEntry(sessionId);
	if (entry.reloadRunning) {
		await entry.reloadRunning;
		return;
	}
	const blocked = reloadBlockedReason(entry);
	if (blocked) throw new Error(`Can't reload while ${blocked} — try again after the turn.`);
	await runGatedReload(entry);
}

export type SessionReloadDisposition = "reloaded" | "deferred";

export async function requestSessionReload(sessionId: string): Promise<SessionReloadDisposition> {
	const entry = mustGetEntry(sessionId);
	if (entry.reloadRunning) {
		entry.reloadPending = true;
		await entry.reloadRunning;
		return "reloaded";
	}
	if (reloadBlockedReason(entry)) {
		entry.reloadPending = true;
		return "deferred";
	}
	await runGatedReload(entry);
	return "reloaded";
}

function reloadBlockedReason(entry: Entry): string | null {
	if (entry.disposed || entry.resourcesClosing) return "the chat is closing";
	if (hasActiveRun(entry) || !entry.session.isIdle) return "the chat is busy";
	if (hasInputReservation(entry)) {
		return "a message is being admitted";
	}
	if (isCompacting(entry)) {
		return "compaction is in progress";
	}
	return null;
}

function reconsiderPendingReload(entry: Entry): void {
	if (!entry.reloadPending || entry.reloadRunning || reloadBlockedReason(entry)) return;
	const { sessionId } = entry.session;
	void runGatedReload(entry).catch((error) => {
		if (
			sessions.get(sessionId) !== entry ||
			entry.disposed ||
			entry.resourcesClosing ||
			hasFailedMcpReload(sessionId)
		)
			return;
		log.warn(`deferred resource reload failed for ${sessionId}`, error);
		notifyExtUi(
			sessionId,
			`This chat could not reload its resources after a settings change and still runs with the previous ones — close or reload it. ${(error as Error).message ?? String(error)}`,
			"error",
		);
	});
}

function runGatedReload(entry: Entry): Promise<void> {
	if (entry.reloadRunning) return entry.reloadRunning;
	entry.reloadPending = false;
	entry.reloadPolicyGeneration = extensionPolicy.generation;
	const runner = entry.session.extensionRunner;
	const mcpWasLoaded = entry.mcpHost.loaded() !== null;
	const beforeSessionStart = () => {
		if (entry.disposed || entry.resourcesClosing) throw new Error("The chat is closing.");
	};
	entry.reloadRunning = (async () => {
		let reloaded = false;
		try {
			await entry.mcpHost.shutdownEngine(
				{ type: "session_shutdown", reason: "reload" },
				runner.createContext(),
			);
			beforeSessionStart();
			await entry.session.reload({ beforeSessionStart });
			beforeSessionStart();
			reloaded = true;
		} catch (error) {
			if (!entry.disposed && !entry.resourcesClosing) {
				recordMcpReloadFailure(entry.session.sessionId, error, mcpWasLoaded);
			}
			throw error;
		} finally {
			if (entry.disposed || entry.resourcesClosing) {
				if (entry.session.extensionRunner !== runner) {
					await emitSessionShutdown(entry);
					entry.session.dispose();
				}
				entry.reloadRunning = null;
				entry.reloadPending = false;
			} else {
				entry.reloadRunning = null;
				applySubagentTools(entry);
				applyReviewTool(entry);
				applySpecTools(entry);
				if (reloaded) activateRegistryTools(entry);
				applyExtensionTools(entry, {
					allowReload: entry.reloadPolicyGeneration !== extensionPolicy.generation,
				});
				entry.commands.flushCompletions();
				entry.subagents.flushCompletions();
				publishEntryState(entry);
				if (reloaded) {
					restartMcpStatus(entry.session.sessionId);
					reconsiderPendingReload(entry);
				}
			}
		}
	})();
	return entry.reloadRunning;
}

function admitRun(entry: Entry): void {
	if (entry.reloadRunning) {
		throw new Error("The chat is reloading its resources — try again in a moment.");
	}
	const unavailable = entry.unavailableModel;
	if (unavailable === "unoffered") {
		throw new Error("No model is selected for this chat. Choose a model to continue.");
	}
	if (unavailable) {
		throw new Error(
			`The chat's saved model ${unavailable.provider}/${unavailable.id} is unavailable. Choose a model to continue.`,
		);
	}
}

function admitPreflight(entry: Entry, held = false): () => void {
	admitRun(entry);
	const reservations = held ? entry.heldReservations : entry.preflightReleases;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		reservations.delete(release);
		if (!hasInputReservation(entry)) scheduleEntryStatePublish(entry);
		reconsiderPendingReload(entry);
	};
	if (!hasInputReservation(entry)) scheduleEntryStatePublish(entry);
	reservations.add(release);
	const idle = settlingRun(entry);
	if (!held && idle)
		return () => {
			void idle.then(release);
		};
	return release;
}

function releasePreflights(entry: Entry): void {
	for (const release of [...entry.preflightReleases]) release();
}

export function buildSessionSettings(cwd: string, projectTrusted: boolean): SettingsManager {
	const settings = createPiSettings(cwd, undefined, { projectTrusted, packages: "enabled" });
	settings.getImageAutoResize = () => false;
	applyCacheWarmingDefault(settings);
	return settings;
}

export type TrustReloadDisposition = SessionReloadDisposition | "failed";

export async function applyPiResourceTrust(
	workspaceIds: readonly string[],
): Promise<Record<string, TrustReloadDisposition>> {
	const scope = new Set(workspaceIds);
	const stale = [...sessions].filter(
		([, entry]) =>
			scope.has(entry.workspaceId) &&
			!entry.disposed &&
			!entry.resourcesClosing &&
			entry.session.settingsManager.isProjectTrusted() !== piResourceTrustFor(entry.workspaceId),
	);
	const dispositions: Record<string, TrustReloadDisposition> = {};
	for (const [sessionId, entry] of stale) {
		if (!piResourceTrustFor(entry.workspaceId))
			await stopSessionChildren(entry.workspaceId, sessionId, "user").settled;
		try {
			dispositions[sessionId] = await requestSessionReload(sessionId);
		} catch (error) {
			if (!entry.disposed && !entry.resourcesClosing && !hasFailedMcpReload(sessionId)) {
				log.warn(`trust reload failed for ${sessionId}`, error);
			}
			dispositions[sessionId] = "failed";
		}
	}
	return dispositions;
}

export interface CreateSessionInput {
	cwd: string;
	workspaceId: string;
	model?: WireModel;
	thinkingLevel?: ThinkingLevel;
	/** True: an unresolvable `model` falls back to the default instead of throwing. */
	modelOptional?: boolean;
}

export interface CreateSessionResult {
	sessionId: string;
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
}

export function toWireModel(model: Model<string>, auth?: WireModelAuth): WireModel {
	return {
		id: model.id,
		name: model.name,
		provider: model.provider,
		contextWindow: model.contextWindow,
		reasoning: model.reasoning,
		thinkingLevels: getSupportedThinkingLevels(model),
		cost: { input: model.cost.input, output: model.cost.output },
		input: [...model.input],
		...(auth ? { auth } : {}),
	};
}

function sessionWireModel(
	model: Model<string>,
	generation: Pick<PiRuntimeGeneration, "runtime" | "opaqueProviderIds">,
): WireModel {
	return toWireModel(model, catalogProviderAuth(generation, model.provider));
}

function resolveWireModel(
	runtime: PiRuntimeGeneration["runtime"],
	ref: Pick<WireModel, "provider" | "id">,
): Model<string> {
	const available = settledAvailableModels(runtime);
	const match = available.find((model) => sameModel(model, ref));
	if (!match) throw new Error(`Unknown or unavailable model: ${ref.provider}/${ref.id}`);
	return match;
}

const RENAMED_PI_PROVIDERS: Readonly<Record<string, string>> = {
	"azure-openai-responses": "azure",
};

function resolvePersistedModel(
	runtime: PiRuntimeGeneration["runtime"],
	ref: Pick<WireModel, "provider" | "id">,
): Model<string> {
	try {
		return resolveWireModel(runtime, ref);
	} catch (error) {
		const renamed = RENAMED_PI_PROVIDERS[ref.provider];
		if (!renamed) throw error;
		return resolveWireModel(runtime, { provider: renamed, id: ref.id });
	}
}

interface PreparedSessionEntry {
	entry: Entry;
	result: CreateSessionResult;
}

async function prepareSessionEntry(
	session: AgentSession,
	workspaceId: string,
	generation: PiRuntimeGeneration,
	commands: BackgroundCommands,
	subagents: Subagents,
	toolResponseWaiters: ToolResponseWaiters,
	mcpHost: McpSessionHost,
	lastSettlement: AgentSettlement | null | undefined = undefined,
): Promise<PreparedSessionEntry> {
	const { sessionId } = session;
	let terminal: AgentSettlement | null = null;
	const entry: Entry = {
		commands,
		subagents,
		resourcesClosing: false,
		unsubscribeCommands: () => {},
		commandHistory: { finish: () => {} },
		session,
		generation,
		unsubscribe: () => {},
		workspaceId,
		lastSettlement,
		activeRunIdle: null,
		settlementInputs: [],
		deliveringInputs: false,
		stopsAwaitingAnswer: 0,
		interruptPending: null,
		queuedMessages: { steering: [], followUp: [] },
		nextQueuedMessageId: 1,
		hostMessages: [],
		queuedExtensions: [],
		manualCompactionInProgress: false,
		piCompactionInProgress: false,
		reloadPending: false,
		reloadRunning: null,
		reloadPolicyGeneration: 0,
		preflightReleases: new Set(),
		heldReservations: new Set(),
		disposed: false,
		registered: false,
		subagentToolsRefreshPending: false,
		reviewToolRefreshPending: false,
		extensionToolsRefreshPending: false,
		withheldExtensionTools: new Set(),
		nudgePromptPending: false,
		lastPublishedState: null,
		firstPrompt: null,
		firstPromptScanned: 0,
		toolResponseWaiters,
		mcpHost,
		extraUsageWarned: false,
		unavailableModel: undefined,
		promptSenders: [],
		deliveredSenders: [],
		messageAuthors: new WeakMap(),
		answerAuthors: new Map(),
		stop: null,
	};
	entry.commandHistory = archiveCommandHistory(
		workspaceId,
		sessionId,
		commands,
		() => entry.resourcesClosing,
	);
	session.bindExtensionSend = (send) => bindStagedForward(entry, send);
	session.claimExtensionInput = (resume) => {
		const scope = preparingInput.getStore();
		if (!scope?.finish || scope.input?.sessionId !== sessionId) return true;
		if (scope.input.withdrawn || entry.disposed || entry.resourcesClosing) return false;
		if (forwardBlocked(entry, scope.input)) {
			scope.input.held.push(bindStagedForward(entry, resume));
			return false;
		}
		const lane = scope.input.lane;
		scope.finish();
		return lane === "steering" ? "steer" : "followUp";
	};
	session.onQueueInput = trackQueueInput(entry, undefined, undefined);
	session.onQueueCustom = (lane, message) => {
		entry.queuedExtensions.push({
			kind: "extension",
			id: entry.nextQueuedMessageId++,
			lane,
			message,
			stageInput: entry.queueExtension?.(),
		});
	};
	session.onCustomMessageStart = (started) => {
		entry.queuedExtensions = entry.queuedExtensions.filter((item) => item.message !== started);
		const delivered = entry.hostMessages.find((message) =>
			message.queued ? message.queued === started : message.details === started.details,
		);
		if (delivered) {
			forgetHostMessage(entry, delivered);
			delivered.onDelivered?.();
		}
	};
	preparingEntries.set(sessionId, entry);
	entry.unsubscribeCommands = commands.onChange(() => {
		if (canUseSessionResources(sessionId, workspaceId))
			publishSessionResourcesChanged(workspaceId, sessionId);
		scheduleEntryStatePublish(entry);
	});
	entry.unsubscribe = session.subscribe((event) => {
		if (event.type === "turn_end") {
			entry.toolResponseWaiters.persistTurn(event.toolResults);
			entry.commands.flushCompletions({ atTurnEnd: true });
			entry.subagents.flushCompletions({ atTurnEnd: true });
		}
		if (event.type === "queue_update") {
			for (const message of [
				...synchronizeQueuedLane(entry, "steering", event.steering),
				...synchronizeQueuedLane(entry, "followUp", event.followUp),
			]) {
				if (message.sender && message.sender !== "host") {
					entry.deliveredSenders.push({ text: message.text, sender: message.sender });
				}
			}
		}
		if (event.type === "message_start" && event.message.role === "user") {
			attributeStartedMessage(entry, event.message);
		}
		if (event.type === "compaction_start") entry.piCompactionInProgress = true;
		if (event.type === "compaction_end") {
			entry.piCompactionInProgress = false;
			scheduleEntryStatePublish(entry);
			scheduleSettlementInputs(entry);
			reconsiderPendingReload(entry);
			entry.commands.flushCompletions();
			entry.subagents.flushCompletions();
		}
		if (event.type === "agent_start") {
			entry.activeRunIdle = entry.session.waitForIdle();
			entry.lastSettlement = null;
			releasePreflights(entry);
		}
		if (event.type === "agent_end") {
			const assistant = [...event.messages]
				.reverse()
				.find((message) => message.role === "assistant");
			terminal = assistant
				? {
						stopReason: assistant.stopReason,
						...(assistant.errorMessage !== undefined
							? { errorMessage: assistant.errorMessage }
							: {}),
					}
				: null;
		}
		const baseEvent = withAuthors(entry, projectSessionEvent(event, terminal, sessionId), event);
		const projected =
			baseEvent.type === "queue_update" ? { ...baseEvent, ...queueStateOf(entry) } : baseEvent;
		if (event.type === "agent_settled") {
			entry.activeRunIdle = null;
			scheduleSettlementInputs(entry);
			if (!entry.interruptPending) queueMicrotask(() => void deliverParkedInputs(entry));
			entry.lastSettlement = terminal;
			entry.promptSenders = [];
			entry.deliveredSenders = [];
			try {
				recordSettlement(entry, terminal);
			} catch (error) {
				log.warn(`session state settlement was not persisted for ${sessionId}`, error);
			}
			if (entry.subagentToolsRefreshPending) applySubagentTools(entry);
			if (entry.reviewToolRefreshPending) applyReviewTool(entry);
			if (entry.extensionToolsRefreshPending) applyExtensionTools(entry);
			reconsiderPendingReload(entry);
			scheduleMcpStatusRefresh(sessionId);
			void reconcileMcpSessions([sessionId]);
		}
		if (sessions.get(sessionId) === entry) {
			publish({ sessionId, event: projected }, workspaceId);
			publishEntryState(entry);
		}
		if (event.type === "agent_settled") terminal = null;
	});

	const reportExtensionError = (failure: ExtensionError): void => {
		const line = `extension ${failure.extensionPath} failed on ${failure.event}: ${failure.error}`;
		if (entry.disposed) {
			log.debug(line);
			return;
		}
		if (failure.stack) {
			const cause = new Error(failure.error);
			cause.stack = failure.stack;
			log.warn(line, cause);
		} else {
			log.warn(line);
		}
		if (!entry.registered || sessions.get(sessionId) === entry)
			notifyExtensionError(sessionId, failure);
	};

	try {
		watchMcpStatus(sessionId);
		await session.bindExtensions({
			mode: "rpc",
			uiContext: createWebUiContext(sessionId, () => soleRunningToolCall(session)),
			onError: reportExtensionError,
		});
		if (!sessionCanAttach(sessionId, workspaceId)) throw new Error(`Unknown session: ${sessionId}`);
	} catch (error) {
		abandonPreparedEntry(entry);
		throw error;
	}

	return {
		entry,
		result: {
			sessionId,
			model: session.model ? sessionWireModel(session.model, generation) : null,
			thinkingLevel: session.thinkingLevel,
		},
	};
}

function soleRunningToolCall(session: AgentSession): string | undefined {
	const running = session.agent.state.pendingToolCalls;
	if (running.size !== 1) return undefined;
	const [toolCallId] = running;
	return toolCallId;
}

function abandonPreparedEntry(entry: Entry): void {
	const { sessionId } = entry.session;
	if (preparingEntries.get(sessionId) === entry) preparingEntries.delete(sessionId);
	cancelExtUiForSession(sessionId);
	forgetMcpStatus(sessionId);
	entry.toolResponseWaiters.abandon();
	entry.unsubscribe();
	entry.unsubscribeCommands();
	entry.disposed = true;
	void closeSessionResources(entry);
	clearEntryQueue(entry);
	disposePiSessionAfterShutdown(entry);
}

async function registerSession(
	session: AgentSession,
	workspaceId: string,
	generation: PiRuntimeGeneration,
	commands: BackgroundCommands,
	subagents: Subagents,
	toolResponseWaiters: ToolResponseWaiters,
	mcpHost: McpSessionHost,
	lifecycleToken: WorkspaceLifecycleToken,
	announceCreation = false,
	unavailableModel?: UnavailableModel,
): Promise<CreateSessionResult> {
	const prepared = await prepareSessionEntry(
		session,
		workspaceId,
		generation,
		commands,
		subagents,
		toolResponseWaiters,
		mcpHost,
	);
	if (
		!workspaceAcceptsSessions(workspaceId, lifecycleToken) ||
		sessionIsTearingDown(session.sessionId)
	) {
		abandonPreparedEntry(prepared.entry);
		throw new Error(`Workspace is unavailable: ${workspaceId}`);
	}
	prepared.entry.unavailableModel = unavailableModel;
	prepared.entry.registered = true;
	for (const guest of chatGuests(session.sessionManager.getEntries()))
		noteGuestDriver(session.sessionId, guest);
	sessions.set(session.sessionId, prepared.entry);
	if (preparingEntries.get(session.sessionId) === prepared.entry)
		preparingEntries.delete(session.sessionId);
	applySubagentTools(prepared.entry);
	applyReviewTool(prepared.entry);
	applySpecTools(prepared.entry);
	activateRegistryTools(prepared.entry);
	applyExtensionTools(prepared.entry);
	restartMcpStatus(session.sessionId);
	commands.flushCompletions();
	subagents.flushCompletions();
	reconcileSubagentUsageInBackground(workspaceId, session.sessionId);
	log.debug(`session ${session.sessionId} attached (workspace ${workspaceId})`);
	if (announceCreation) {
		publishCreated(summaryOf(session.sessionId, prepared.entry));
	}
	publishEntryState(prepared.entry);
	void warnAnthropicExtraUsage(prepared.entry);
	if (session.settingsManager.isProjectTrusted() !== piResourceTrustFor(workspaceId))
		await requestSessionReload(session.sessionId);
	return unavailableModel ? { ...prepared.result, model: null } : prepared.result;
}

export async function createSession(input: CreateSessionInput): Promise<CreateSessionResult> {
	const lifecycleToken = captureWorkspaceLifecycle(input.workspaceId);
	const generation = await getPiRuntimeGeneration();
	const settingsManager = buildSessionSettings(
		input.cwd,
		skillAdmissionResolver(input.workspaceId).piResourceTrusted,
	);
	let model: Model<string> | undefined;
	if (input.model) {
		try {
			model = resolveWireModel(generation.runtime, input.model);
		} catch (err) {
			if (!input.modelOptional) throw err;
		}
	}
	return createParentSession(
		{
			cwd: input.cwd,
			sessionManager: sessionManagerFactory(input.cwd),
			settingsManager,
			...(model ? { model } : {}),
			...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
		},
		input.workspaceId,
		generation,
		lifecycleToken,
		true,
	);
}

type ParentSessionOptions = CreateAgentSessionOptions & {
	cwd: string;
	sessionManager: SessionManager;
	settingsManager: SettingsManager;
	unavailableSavedModel?: SavedModelRef;
};

function createParentSession(
	options: ParentSessionOptions,
	workspaceId: string,
	generation: PiRuntimeGeneration,
	lifecycleToken: WorkspaceLifecycleToken,
	announceCreation = false,
): Promise<CreateSessionResult> {
	const sessionId = options.sessionManager.getSessionId();
	if (sessionIsTearingDown(sessionId))
		return Promise.reject(new Error(`Unknown session: ${sessionId}`));
	return trackSessionPreparation(workspaceId, lifecycleToken, () =>
		createParentSessionInternal(options, workspaceId, generation, lifecycleToken, announceCreation),
	);
}

async function createParentSessionInternal(
	options: ParentSessionOptions,
	workspaceId: string,
	generation: PiRuntimeGeneration,
	lifecycleToken: WorkspaceLifecycleToken,
	announceCreation = false,
): Promise<CreateSessionResult> {
	const { unavailableSavedModel, ...agentOptions } = options;
	const { sessionManager, settingsManager, cwd } = agentOptions;
	const sessionId = sessionManager.getSessionId();
	const toolResponseWaiters = createToolResponseWaiters(() =>
		scheduleSessionStatePublish(sessionId),
	);
	const mcpHost = createMcpSessionHost({
		policy: () => mcpPolicyResolver(workspaceId),
		onCommandSettled: scheduleMcpStatusRefresh,
		askForToolCall: (toolCallId, input, title, choices, signal) =>
			selectForToolCall(
				sessionId,
				{
					toolCallId,
					toolInput: projectImages(input, sessionId) as Record<string, unknown>,
					answerAccess: "execute",
				},
				title,
				choices,
				signal ? { signal } : undefined,
			),
		allowedElsewhere: ownerApprovedCall,
		grantTool: (server, target, tool) => {
			try {
				mcpToolGrantWriter(workspaceId, server, target, tool);
			} catch (error) {
				log.warn(`could not save the MCP grant for ${tool}`, error);
			}
		},
	});
	const canDeliverCompletion = () =>
		canUseSessionResources(sessionId, workspaceId) &&
		!toolResponseWaiters.hasRecoverableCall() &&
		!sessions.get(sessionId)?.reloadRunning;
	let session: AgentSession | undefined;
	const subagents = subagentsFor(
		workspaceId,
		() => subagentsEnabled(workspaceId),
		() => sessions.get(sessionId)?.subagents === subagents && canDeliverCompletion(),
		subagentEnabled,
	);
	const commands = createBackgroundCommands({
		sessionId,
		getContext: () => {
			if (!session || hasDeletionTombstone(sessionId))
				throw new Error("Session resources unavailable");
			return {
				cwd: session.sessionManager.getCwd(),
				sessionFile: session.sessionManager.getSessionFile(),
				model: session.model,
				thinkingLevel: session.thinkingLevel,
				shellPath: settingsManager.getShellPath(),
				commandPrefix: settingsManager.getShellCommandPrefix(),
			};
		},
		canDeliverCompletion: () =>
			sessions.get(sessionId)?.commands === commands && canDeliverCompletion(),
	});
	try {
		const result = await createAgentSession({
			...agentOptions,
			modelRuntime: generation.runtime,
			resourceLoader: await buildResourceLoader(
				cwd,
				settingsManager,
				() => skillAdmissionResolver(workspaceId),
				generation.excludedSessionExtensionPaths,
				[
					subagents.extension,
					createBackgroundCommandsExtension({ service: commands }),
					resourceInterruptionExtension(() =>
						interruptedSessionResources(workspaceId, sessionId, commands),
					),
					...mcpHost.extensions,
					extraUsageModelSelectExtension(sessionId),
					withoutSpecRule(workspaceId),
				],
				{ ...toolResponseSessionServices(toolResponseWaiters), workspaceFiles },
			),
		});
		session = result.session;
		const chosenByPi = agentOptions.model ? undefined : session.model;
		const unavailableModel: UnavailableModel | undefined =
			unavailableSavedModel ??
			(chosenByPi &&
			generation.runtime.getModel(chosenByPi.provider, chosenByPi.id) &&
			!settledAvailableModels(generation.runtime).some((model) => sameModel(model, chosenByPi))
				? "unoffered"
				: undefined);
		return await registerSession(
			session,
			workspaceId,
			generation,
			commands,
			subagents,
			toolResponseWaiters,
			mcpHost,
			lifecycleToken,
			announceCreation,
			unavailableModel,
		);
	} catch (error) {
		if (sessions.get(sessionId)?.commands === commands) {
			try {
				await disposeSession(sessionId);
			} catch {}
		} else if (!session) {
			subagents.dispose();
			void trackCascade(
				workspaceId,
				commands.dispose().catch(() => {}),
			);
			toolResponseWaiters.abandon();
		}
		throw error;
	}
}

export function canUseSessionResources(sessionId: string, workspaceId: string): boolean {
	const entry = sessions.get(sessionId);
	return (
		!!entry &&
		entry.registered &&
		!entry.resourcesClosing &&
		entry.workspaceId === workspaceId &&
		sessionCanAttach(sessionId, workspaceId) &&
		!hasDeletionTombstone(sessionId)
	);
}

export async function withSessionResources<T>(
	workspaceId: string,
	sessionId: string,
	cwd: string,
	operation: (commands: BackgroundCommands) => T | Promise<T>,
): Promise<T> {
	if (!sessions.has(sessionId) && !hasDeletionTombstone(sessionId)) {
		try {
			await ensureSessionAttached(sessionId, workspaceId, cwd);
		} catch {
			throw new CodedError("RESOURCE_UNAVAILABLE", "Session resources unavailable");
		}
	}
	const entry = sessions.get(sessionId);
	if (
		!entry ||
		!canUseSessionResources(sessionId, workspaceId) ||
		entry.session.sessionManager.getCwd() !== cwd
	)
		throw new CodedError("RESOURCE_UNAVAILABLE", "Session resources unavailable");
	return operation(entry.commands);
}

function summaryOf(sessionId: string, entry: Entry): SessionSummary {
	const { session } = entry;
	const state = stateFromEntry(entry);
	return {
		sessionId,
		workspaceId: entry.workspaceId,
		title: displayedSessionTitle(session.sessionName),
		...entryFirstPrompt(entry),
		model:
			session.model && !entry.unavailableModel
				? sessionWireModel(session.model, entry.generation)
				: null,
		thinkingLevel: session.thinkingLevel,
		isStreaming: state.execution === "running",
		messageCount: session.messages.length,
		updatedAt: Date.now(),
		live: true,
		state,
		...(entry.lastSettlement !== undefined ? { lastSettlement: entry.lastSettlement } : {}),
		...(state.queuedCount > 0 ? { queue: queueStateOf(entry) } : {}),
	};
}

interface SessionFileIdentity {
	id: string;
	cwd: string;
}

type ScannedSessionFile =
	| { path: string; ok: true; identity: SessionFileIdentity }
	| { path: string; ok: false; error: Error };

function defaultSessionDirectory(cwd: string): string {
	const resolvedCwd = resolve(cwd);
	const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	return join(resolve(getAgentDir()), "sessions", safePath);
}

/** The ids of the sessions whose transcripts a workspace's pi session folder holds, by pi's file names. */
export function diskSessionIds(cwd: string): string[] {
	let names: string[];
	try {
		names = readdirSync(defaultSessionDirectory(cwd));
	} catch {
		return [];
	}
	return names.flatMap((name) => {
		const match = /_([^_]+)\.jsonl$/.exec(name);
		return match?.[1] ? [match[1]] : [];
	});
}

function hasErrorCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && Reflect.get(error, "code") === code;
}

/** Null when the file is not a pi session: pi's own listing skips those too. */
async function readSessionFileIdentity(path: string): Promise<SessionFileIdentity | null> {
	const input = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
	try {
		for await (const line of lines) {
			if (!line.trim()) continue;
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (typeof entry !== "object" || entry === null) {
				throw new Error("first parsed entry is not an object");
			}
			const id = Reflect.get(entry, "id");
			if (Reflect.get(entry, "type") !== "session" || typeof id !== "string") {
				return null;
			}
			const headerCwd = Reflect.get(entry, "cwd");
			return { id, cwd: typeof headerCwd === "string" ? headerCwd : "" };
		}
		throw new Error("session header is missing");
	} catch (error) {
		throw new Error(`Session transcript is unreadable or malformed: ${path}`, { cause: error });
	} finally {
		lines.close();
		input.destroy();
	}
}

async function scanSessionFiles(
	cwd: string,
	excludedPaths: ReadonlySet<string> = new Set(),
): Promise<ScannedSessionFile[]> {
	const dir = defaultSessionDirectory(cwd);
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (error) {
		if (hasErrorCode(error, "ENOENT")) return [];
		throw new Error(`Session directory is unreadable: ${dir}`, { cause: error });
	}
	const scanned: ScannedSessionFile[] = [];
	for (const name of names) {
		if (!name.endsWith(".jsonl")) continue;
		const path = join(dir, name);
		if (excludedPaths.has(resolve(path))) continue;
		try {
			const identity = await readSessionFileIdentity(path);
			if (identity) scanned.push({ path, ok: true, identity });
		} catch (error) {
			scanned.push({
				path,
				ok: false,
				error: error instanceof Error ? error : new Error(String(error)),
			});
		}
	}
	return scanned;
}

async function listSessionInfosStrict(
	cwd: string,
	excludedPaths: ReadonlySet<string> = new Set(),
): Promise<SessionInfo[]> {
	const scanned = await scanSessionFiles(cwd, excludedPaths);
	const broken = scanned.find((file) => !file.ok);
	if (broken && !broken.ok) throw broken.error;
	const infos = await SessionManager.list(cwd);
	const listedByPath = new Map(infos.map((info) => [resolve(info.path), info]));
	const omitted = scanned.find((file) => {
		if (!file.ok) return false;
		const listed = listedByPath.get(resolve(file.path));
		return !listed || listed.id !== file.identity.id || listed.cwd !== file.identity.cwd;
	});
	if (omitted) throw new Error(`Session transcript could not be listed: ${omitted.path}`);
	diskSessionCache.retainDirectory(
		defaultSessionDirectory(cwd),
		new Set(infos.map((info) => resolve(info.path))),
	);
	return infos;
}

async function listSessionsInternal(workspaceId: string, cwd: string): Promise<SessionSummary[]> {
	const live: SessionSummary[] = [];
	const liveIds = new Set<string>();
	const liveFiles = new Set<string>();
	for (const [sessionId, entry] of sessions) {
		if (entry.workspaceId !== workspaceId || isSessionDeleted(sessionId, workspaceId)) continue;
		const sessionFile = entry.session.sessionManager.getSessionFile();
		if (sessionFile) liveFiles.add(resolve(sessionFile));
		live.push(summaryOf(sessionId, entry));
		liveIds.add(sessionId);
	}
	const infos = await listSessionInfosStrict(cwd, liveFiles);
	const disk: SessionSummary[] = infos
		.filter(
			(info) =>
				info.cwd === cwd && !liveIds.has(info.id) && !isSessionDeleted(info.id, workspaceId),
		)
		.map((info) => {
			const snapshot = readDiskSnapshot(info.path);
			return {
				sessionId: info.id,
				workspaceId,
				title: displayedSessionTitle(info.name),
				...(snapshot.firstPrompt ? { firstPrompt: snapshot.firstPrompt } : {}),
				model: null,
				thinkingLevel: "medium",
				isStreaming: false,
				messageCount: info.messageCount,
				updatedAt: info.modified.getTime(),
				live: false,
				state: stateFromDisk(info.id, snapshot),
			};
		});
	return [...live, ...disk];
}

export function listSessions(workspaceId: string, cwd: string): Promise<SessionSummary[]> {
	return listSessionsInternal(workspaceId, cwd);
}

export interface SessionStateWorkspace {
	id: string;
	projectId: string;
	cwd: string;
}

async function listBaselineSessionInfos(cwd: string): Promise<SessionInfo[]> {
	try {
		return await listSessionInfosStrict(cwd);
	} catch (error) {
		log.warn(`session baseline is skipping unreadable transcripts for ${cwd}`, error);
		return SessionManager.list(cwd);
	}
}

interface CollectedSessionState {
	record: SessionStateRecord;
	lastActivityAt: () => number;
	publish: () => SessionStateRecord;
}

async function collectSessionStates(
	workspaces: readonly SessionStateWorkspace[],
	baseline: boolean,
): Promise<SessionStateRecord[]> {
	return (await collectSessionStateSources(workspaces, baseline)).map(({ record }) => record);
}

async function collectSessionStateSources(
	workspaces: readonly SessionStateWorkspace[],
	baseline: boolean,
): Promise<CollectedSessionState[]> {
	const discovered: { workspace: SessionStateWorkspace; infos: SessionInfo[] }[] = [];
	for (const workspace of workspaces) {
		discovered.push({
			workspace,
			infos: baseline
				? await listBaselineSessionInfos(workspace.cwd)
				: await listSessionInfosStrict(workspace.cwd),
		});
	}
	const records: CollectedSessionState[] = [];
	for (const [sessionId, entry] of sessions) {
		if (isSessionDeleted(sessionId, entry.workspaceId)) continue;
		const workspace = workspaces.find((candidate) => candidate.id === entry.workspaceId);
		if (!workspace) continue;
		records.push({
			record: {
				sessionId,
				workspaceId: entry.workspaceId,
				projectId: workspace.projectId,
				state: stateFromEntry(entry),
				title: entryTitle(entry),
				...entryFirstPrompt(entry),
			},
			lastActivityAt: () => {
				const last = entry.session.sessionManager.getBranch().at(-1);
				return last ? Date.parse(last.timestamp) || 0 : 0;
			},
			publish: () => {
				publishEntryState(entry);
				return stateRecordForEntry(entry);
			},
		});
	}
	for (const { workspace, infos } of discovered) {
		for (const info of infos) {
			if (
				info.cwd !== workspace.cwd ||
				sessions.has(info.id) ||
				isSessionDeleted(info.id, workspace.id)
			) {
				continue;
			}
			const snapshot = readDiskSnapshot(info.path);
			const record = diskStateRecord(info.id, workspace, snapshot, baseline);
			records.push({
				record,
				lastActivityAt: () => snapshot.lastActivityAt,
				publish: () => {
					const current = {
						...record,
						state: stateFromDisk(info.id, snapshot),
					};
					publishState(current);
					return current;
				},
			});
		}
	}
	return records;
}

export function isSessionStateInitialized(): boolean {
	return receipts()?.baselineComplete === true;
}

function initializedReceipts(): SessionReceipts {
	const current = receipts();
	if (!current?.baselineComplete) throw new Error("Session state is not initialized");
	return current;
}

export async function markWorkspaceUnread(
	workspace: SessionStateWorkspace,
): Promise<SessionStateRecord | null> {
	initializedReceipts();
	const sources = await collectSessionStateSources([workspace], false);
	const ranked = sources
		.map((source) => ({ source, at: source.lastActivityAt() }))
		.sort((a, b) => b.at - a.at);
	for (const { source } of ranked) {
		if (!canMarkCompletionUnread(source.record.state)) continue;
		const currentReceipts = initializedReceipts();
		const nextReceipts: SessionReceipts = {
			...currentReceipts,
			handledCompletionBySession: omitMetadataKey(
				currentReceipts.handledCompletionBySession,
				source.record.sessionId,
			),
		};
		saveSessionReceipts(nextReceipts);
		sessionReceipts = nextReceipts;
		return source.publish();
	}
	return null;
}

interface WorkspaceReadGuard extends WorkspaceSettleObservations {
	shouldCommit: () => boolean;
}

function hasUnobservedAttention(
	{ sessionId, state }: SessionStateRecord,
	observed: WorkspaceSettleObservations,
): boolean {
	if (state.needsInput) {
		const question = observed.observedQuestions[sessionId];
		return (
			question?.interactionId !== state.needsInput.interactionId || question.runId !== state.runId
		);
	}
	return (
		state.completionUnread && observed.observedUnread[sessionId] !== state.completion?.completionId
	);
}

export function markWorkspaceRead(workspace: SessionStateWorkspace): Promise<SessionStateRecord[]>;
export function markWorkspaceRead(
	workspace: SessionStateWorkspace,
	guard: WorkspaceReadGuard,
): Promise<WorkspaceSettleObservations["observedQuestions"] | null>;
export async function markWorkspaceRead(
	workspace: SessionStateWorkspace,
	guard?: WorkspaceReadGuard,
): Promise<SessionStateRecord[] | WorkspaceSettleObservations["observedQuestions"] | null> {
	initializedReceipts();
	const sources = await collectSessionStateSources([workspace], false);
	if (guard) {
		if (!guard.shouldCommit()) return null;
		const unseen = sources.filter(({ record }) => hasUnobservedAttention(record, guard));
		if (unseen.length > 0) {
			for (const { record } of unseen) publishState(record);
			return null;
		}
	}
	const unread = sources.flatMap((source) => {
		const { state } = source.record;
		return state.completionUnread && state.completion
			? [{ source, completionId: state.completion.completionId }]
			: [];
	});
	const questions: WorkspaceSettleObservations["observedQuestions"] = {};
	if (guard) {
		for (const {
			record: { sessionId, state },
		} of sources) {
			if (state.needsInput?.kind === "tool-response")
				questions[sessionId] = {
					runId: state.runId,
					interactionId: state.needsInput.interactionId,
				};
		}
	}
	if (unread.length === 0) return guard ? questions : [];
	const currentReceipts = initializedReceipts();
	const handledCompletionBySession = { ...currentReceipts.handledCompletionBySession };
	for (const { source, completionId } of unread) {
		handledCompletionBySession[source.record.sessionId] = completionId;
	}
	const nextReceipts: SessionReceipts = { ...currentReceipts, handledCompletionBySession };
	saveSessionReceipts(nextReceipts);
	sessionReceipts = nextReceipts;
	const records = unread.map(({ source }) => source.publish());
	return guard ? questions : records;
}

export async function initializeSessionStates(
	workspaces: readonly SessionStateWorkspace[],
): Promise<void> {
	ensureSessionMetadata();
	const currentReceipts = receipts();
	if (currentReceipts?.baselineComplete) return;
	const records = await collectSessionStates(workspaces, true);
	const currentLifecycle = lifecycle();
	const completionBySession = { ...currentLifecycle.completionBySession };
	const handledCompletionBySession = {
		...(currentReceipts?.handledCompletionBySession ?? {}),
	};
	for (const record of records) {
		const { completion, runId } = record.state;
		if (!completion || !runId) continue;
		completionBySession[record.sessionId] = { runId, completion };
		if (completion.outcome !== "cancelled") {
			handledCompletionBySession[record.sessionId] = completion.completionId;
		}
	}
	const nextLifecycle: SessionLifecycle = { ...currentLifecycle, completionBySession };
	const nextReceipts: SessionReceipts = {
		version: 1,
		baselineComplete: true,
		handledCompletionBySession,
	};
	saveSessionLifecycle(nextLifecycle);
	saveSessionReceipts(nextReceipts);
	sessionLifecycle = nextLifecycle;
	sessionReceipts = nextReceipts;
}

export async function listSessionStates(
	workspaces: readonly SessionStateWorkspace[],
): Promise<SessionStateRecord[]> {
	if (!receipts()?.baselineComplete) throw new Error("Session state is not initialized");
	return collectSessionStates(workspaces, false);
}

const sessionFileOperations = new Map<string, Promise<void>>();

function serializeSessionFileOperation<T>(
	sessionId: string,
	operation: () => Promise<T> | T,
): Promise<T> {
	const previous = sessionFileOperations.get(sessionId) ?? Promise.resolve();
	const result = previous.catch(() => {}).then(operation);
	const settled = result.then(
		() => undefined,
		() => undefined,
	);
	sessionFileOperations.set(sessionId, settled);
	return result.finally(() => {
		if (sessionFileOperations.get(sessionId) === settled) sessionFileOperations.delete(sessionId);
	});
}

export interface RenameSessionOptions {
	onlyIfUnnamed?: boolean;
}

export function renameSession(
	sessionId: string,
	workspaceId: string,
	cwd: string,
	title: string,
	options: RenameSessionOptions = {},
): Promise<boolean> {
	const normalized = normalizeSessionTitle(title);
	if (!normalized) return Promise.reject(new Error("Invalid session title"));
	return serializeSessionFileOperation(sessionId, async () => {
		if (hasDeletionTombstone(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
		const live = sessions.get(sessionId);
		if (live) {
			if (live.workspaceId !== workspaceId) throw new Error(`Unknown session: ${sessionId}`);
			const current = live.session.sessionName;
			if ((options.onlyIfUnnamed && current !== undefined) || current === normalized) return false;
			live.session.setSessionName(normalized);
			return true;
		}

		const info = (await listSessionInfosStrict(cwd)).find(
			(candidate) => candidate.id === sessionId && candidate.cwd === cwd,
		);
		if (!info || hasDeletionTombstone(sessionId)) {
			throw new Error(`Unknown session: ${sessionId}`);
		}
		const manager = SessionManager.open(info.path);
		const current = manager.getSessionName();
		if ((options.onlyIfUnnamed && current !== undefined) || current === normalized) return false;
		manager.appendSessionInfo(normalized);
		publish({ sessionId, event: { type: "session_info_changed", name: normalized } }, workspaceId);
		const projectId = resolveProjectId(workspaceId);
		if (projectId)
			publishState(
				diskStateRecord(sessionId, { id: workspaceId, projectId }, diskSnapshot(manager)),
			);
		return true;
	});
}

const attaching = new Map<string, Promise<void>>();

function attachDiskSession(
	sessionId: string,
	workspaceId: string,
	cwd: string,
	lifecycleToken: WorkspaceLifecycleToken,
): Promise<void> {
	if (
		!workspaceAcceptsSessions(workspaceId, lifecycleToken) ||
		!sessionCanAttach(sessionId, workspaceId)
	)
		return Promise.reject(new Error(`Unknown session: ${sessionId}`));
	if (sessions.has(sessionId)) return Promise.resolve();
	let pending = attaching.get(sessionId);
	if (!pending) {
		pending = serializeSessionFileOperation(sessionId, () =>
			openDiskSession(sessionId, workspaceId, cwd, lifecycleToken),
		).finally(() => attaching.delete(sessionId));
		attaching.set(sessionId, pending);
	}
	return pending;
}

const PI_VIRTUAL_MODEL_API = "pi-virtual";

export function piBranchSelection(
	branch: readonly SessionEntry[],
	getModel: (provider: string, modelId: string) => Pick<Model<string>, "api"> | undefined,
): { provider: string; modelId: string } | undefined {
	let response: { provider: string; modelId: string } | undefined;
	for (const entry of [...branch].reverse()) {
		if (entry.type === "model_change") {
			const change = { provider: entry.provider, modelId: entry.modelId };
			const virtual = getModel(change.provider, change.modelId)?.api === PI_VIRTUAL_MODEL_API;
			return !response || virtual ? change : response;
		}
		if (
			!response &&
			entry.type === "message" &&
			entry.message.role === "assistant" &&
			entry.message.api !== PI_VIRTUAL_MODEL_API
		)
			response = { provider: entry.message.provider, modelId: entry.message.model };
	}
	return response;
}

function persistedSessionModelRef(model: unknown): { provider: string; id: string } | undefined {
	if (typeof model !== "object" || model === null) return undefined;
	const provider = Reflect.get(model, "provider");
	const id = Reflect.get(model, "modelId");
	if (provider === undefined && id === undefined) return undefined;
	if (typeof provider !== "string" || !provider || typeof id !== "string" || !id) {
		throw new Error("The chat's saved model is unavailable.");
	}
	return { provider, id };
}

async function openDiskSession(
	sessionId: string,
	workspaceId: string,
	cwd: string,
	lifecycleToken: WorkspaceLifecycleToken,
): Promise<void> {
	if (
		!workspaceAcceptsSessions(workspaceId, lifecycleToken) ||
		!sessionCanAttach(sessionId, workspaceId)
	)
		throw new Error(`Unknown session: ${sessionId}`);
	const info = (await listSessionInfosStrict(cwd)).find(
		(candidate) => candidate.id === sessionId && candidate.cwd === cwd,
	);
	if (!info) throw new Error(`Unknown session: ${sessionId}`);
	if (sessions.has(sessionId)) return;
	const generation = await getPiRuntimeGeneration();
	const settingsManager = buildSessionSettings(
		cwd,
		skillAdmissionResolver(workspaceId).piResourceTrusted,
	);
	const sessionManager = SessionManager.open(info.path);
	const persistedModel = persistedSessionModelRef(
		piBranchSelection(sessionManager.getBranch(), (provider, id) =>
			generation.runtime.getModel(provider, id),
		),
	);
	let exactModel: Model<string> | undefined;
	let unavailableSavedModel: SavedModelRef | undefined;
	if (persistedModel) {
		try {
			exactModel = resolvePersistedModel(generation.runtime, persistedModel);
		} catch {
			unavailableSavedModel = persistedModel;
			log.warn(
				`session ${sessionId}: saved model ${persistedModel.provider}/${persistedModel.id} is unavailable; waiting for an explicit model choice`,
			);
		}
	}
	repairDanglingToolCalls(sessionManager, enabledInteractiveTools());
	await createParentSession(
		{
			cwd,
			sessionManager,
			settingsManager,
			...(exactModel ? { model: exactModel } : {}),
			...(unavailableSavedModel ? { unavailableSavedModel } : {}),
		},
		workspaceId,
		generation,
		lifecycleToken,
	);
}

async function ensureSessionAttachedInternal(
	sessionId: string,
	workspaceId: string,
	cwd: string,
): Promise<boolean> {
	const lifecycleToken = captureWorkspaceLifecycle(workspaceId);
	if (
		!workspaceAcceptsSessions(workspaceId, lifecycleToken) ||
		!sessionCanAttach(sessionId, workspaceId)
	)
		return false;
	const live = sessions.get(sessionId);
	if (live) {
		if (live.workspaceId !== workspaceId) throw new Error(`Unknown session: ${sessionId}`);
		return true;
	}
	const known = (await listSessionInfosStrict(cwd)).some(
		(candidate) => candidate.id === sessionId && candidate.cwd === cwd,
	);
	if (!known || !workspaceAcceptsSessions(workspaceId, lifecycleToken)) return false;
	await attachDiskSession(sessionId, workspaceId, cwd, lifecycleToken);
	if (!sessions.has(sessionId))
		throw new Error(`Session ${sessionId} was re-opened but did not register.`);
	return true;
}

export function ensureSessionAttached(
	sessionId: string,
	workspaceId: string,
	cwd: string,
): Promise<boolean> {
	return ensureSessionAttachedInternal(sessionId, workspaceId, cwd);
}

async function getSessionMessagesInternal(
	sessionId: string,
	workspaceId: string,
	cwd: string,
): Promise<{ summary: SessionSummary; messages: TranscriptMessage[] }> {
	const lifecycleToken = captureWorkspaceLifecycle(workspaceId);
	if (
		!workspaceAcceptsSessions(workspaceId, lifecycleToken) ||
		!sessionCanAttach(sessionId, workspaceId)
	)
		throw new Error(`Unknown session: ${sessionId}`);
	let entry = sessions.get(sessionId);
	if (entry && entry.workspaceId !== workspaceId) throw new Error(`Unknown session: ${sessionId}`);
	if (!entry) {
		await attachDiskSession(sessionId, workspaceId, cwd, lifecycleToken);
		if (!sessionCanAttach(sessionId, workspaceId)) throw new Error(`Unknown session: ${sessionId}`);
		entry = sessions.get(sessionId);
		if (!entry) throw new Error(`Unknown session: ${sessionId}`);
	}
	return {
		summary: summaryOf(sessionId, entry),
		messages: attributeMessages(
			projectImages(transcriptMessages(entry.session), sessionId) as TranscriptMessage[],
			chatAuthors(entry.session.sessionManager.getEntries()),
		),
	};
}

function findMessageImage(messages: Iterable<unknown>, hash: string): ImageBlock | null {
	for (const message of messages) {
		if (typeof message !== "object" || message === null || !("content" in message)) continue;
		const found = findImageBlock(message.content, hash);
		if (found) return found;
	}
	return null;
}

export const sessionImageSource: ImageSource = {
	isServable: (sessionId) => sessions.has(sessionId) && !hasDeletionTombstone(sessionId),
	find: (sessionId, hash) => {
		const entry = sessions.get(sessionId);
		if (!entry || hasDeletionTombstone(sessionId)) return null;
		const persisted = entry.session.sessionManager
			.getEntries()
			.flatMap((candidate) => (candidate.type === "message" ? [candidate.message] : []));
		return findMessageImage(entry.session.messages, hash) ?? findMessageImage(persisted, hash);
	},
};

export function getSessionMessages(
	sessionId: string,
	workspaceId: string,
	cwd: string,
): Promise<{ summary: SessionSummary; messages: TranscriptMessage[] }> {
	return getSessionMessagesInternal(sessionId, workspaceId, cwd);
}

export async function readFinalAssistantTexts(
	workspaceId: string,
	cwd: string,
	sessionIds: readonly string[],
): Promise<Map<string, string | null>> {
	const texts = new Map<string, string | null>();
	const onDisk: string[] = [];
	for (const sessionId of sessionIds) {
		const entry = sessions.get(sessionId);
		if (isSessionDeleted(sessionId, workspaceId)) texts.set(sessionId, null);
		else if (!entry) onDisk.push(sessionId);
		else {
			texts.set(
				sessionId,
				entry.workspaceId === workspaceId ? finalAssistantText(entry.session.messages) : null,
			);
		}
	}
	if (onDisk.length === 0) return texts;
	const wanted = new Set(onDisk);
	for (const info of await SessionManager.list(cwd)) {
		if (info.cwd !== cwd || !wanted.has(info.id) || texts.has(info.id)) continue;
		texts.set(
			info.id,
			finalAssistantText(SessionManager.open(info.path).buildSessionContext().messages),
		);
	}
	for (const sessionId of onDisk) if (!texts.has(sessionId)) texts.set(sessionId, null);
	return texts;
}

function finalAssistantText(messages: readonly AgentSession["messages"][number][]): string | null {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		const text = message.content
			.flatMap((part) => (part.type === "text" ? [part.text] : []))
			.join("\n")
			.trim();
		if (text) return text;
	}
	return null;
}

export async function respondToTool(
	sessionId: string,
	toolCallId: string,
	response: unknown,
	sender: TurnSender,
): Promise<void> {
	const entry = mustGetEntry(sessionId);
	const live = entry.toolResponseWaiters.respond(toolCallId, response);
	if (live.handled) {
		recordAnswer(entry, toolCallId, sender);
		publishEntryState(entry);
		await live.persisted;
		return;
	}
	const interactive = enabledInteractiveTools();
	const verdict = assessRespondability(entry.session.messages, toolCallId, interactive);
	if (!verdict.ok) throw new Error(`${RESPONDABILITY_ERRORS[verdict.reason]}: ${toolCallId}`);
	if (!hasPendingToolResult(entry.session.messages, toolCallId)) {
		throw new Error(`${RESPONDABILITY_ERRORS.not_awaiting}: ${toolCallId}`);
	}
	const content = describeToolResponse(verdict.toolName, verdict.args, response, interactive);
	if (entry.unavailableModel) {
		if (entry.reloadRunning) {
			throw new Error("The chat is reloading its resources — try again in a moment.");
		}
		recordAnswer(entry, toolCallId, sender);
		await entry.session.sendCustomMessage(buildToolResponseMessage(content, toolCallId, response), {
			triggerTurn: false,
		});
		publishEntryState(entry);
		return;
	}
	recordAnswer(entry, toolCallId, sender);
	const release = admitPreflight(entry);
	try {
		await entry.session.sendCustomMessage(buildToolResponseMessage(content, toolCallId, response), {
			triggerTurn: true,
		});
	} finally {
		release();
	}
}

function trackQueueInput(
	entry: Entry,
	stageInput: StageInput | undefined,
	sender: TurnSender | undefined,
	stopped: SendCapture["stopped"] = () => false,
): NonNullable<AgentSession["onQueueInput"]> {
	return (kind, text, images) => {
		entry.queuedMessages[kind].push({
			id: entry.nextQueuedMessageId++,
			text,
			stageInput: stageInput ?? entry.queueExtension?.(),
			sender,
			...(images?.length ? { images: [...images] } : {}),
			...(stopped() ? { stopped: true as const } : {}),
		});
	};
}

/** Matches the host's tracked lane to pi's texts, returning the tracked messages pi no longer holds. */
function synchronizeQueuedLane(
	entry: Entry,
	kind: QueueLane,
	texts: readonly string[],
): TrackedQueuedMessage[] {
	const current = entry.queuedMessages[kind];
	if (texts.length >= current.length) {
		entry.queuedMessages[kind] = texts.map((text, index) => {
			const tracked = current[index];
			return tracked ? { ...tracked, text } : { id: entry.nextQueuedMessageId++, text };
		});
		return [];
	}

	const reconciled: TrackedQueuedMessage[] = [];
	let currentIndex = current.length - 1;
	for (let textIndex = texts.length - 1; textIndex >= 0; textIndex--) {
		const text = texts[textIndex];
		if (text === undefined) continue;
		while (currentIndex >= 0 && current[currentIndex]?.text !== text) currentIndex--;
		const tracked = currentIndex >= 0 ? current[currentIndex] : undefined;
		reconciled.unshift(tracked ? { ...tracked, text } : { id: entry.nextQueuedMessageId++, text });
		currentIndex--;
	}
	entry.queuedMessages[kind] = reconciled;
	const kept = new Set(reconciled.map((message) => message.id));
	return current.filter((message) => !kept.has(message.id));
}

function synchronizeQueueFromSession(entry: Entry): void {
	synchronizeQueuedLane(entry, "steering", laneMessages(entry, "steering"));
	synchronizeQueuedLane(entry, "followUp", laneMessages(entry, "followUp"));
}

function laneMessages(entry: Entry, kind: QueueLane): readonly string[] {
	return kind === "steering"
		? entry.session.getSteeringMessages()
		: entry.session.getFollowUpMessages();
}

function hasQueuedImages(entry: Entry): boolean {
	if (entry.settlementInputs.some((input) => "content" in input && input.content.images?.length))
		return true;
	return (["steering", "followUp"] as const).some((kind) =>
		entry.queuedMessages[kind].some((message) => (message.images?.length ?? 0) > 0),
	);
}

function queueContentOf(
	entry: Entry,
	stages: Map<QueuedMessageContent, StageInput>,
	senders: Map<QueuedMessageContent, TurnSender>,
): Record<QueueLane, QueuedMessageContent[]> {
	synchronizeQueueFromSession(entry);
	const project = (message: TrackedQueuedMessage): QueuedMessageContent => {
		const content = {
			text: message.text,
			...(message.images?.length ? { images: [...message.images] } : {}),
		};
		if (message.stageInput) stages.set(content, message.stageInput);
		if (message.sender) senders.set(content, message.sender);
		return content;
	};
	return {
		steering: entry.queuedMessages.steering.map(project),
		followUp: entry.queuedMessages.followUp.map(project),
	};
}

function mergeQueueContent(
	before: SessionQueueContent,
	after: SessionQueueContent,
): SessionQueueContent {
	return {
		steering: [...before.steering, ...after.steering],
		followUp: [...before.followUp, ...after.followUp],
	};
}

function publishQueue(entry: Entry): void {
	const { sessionId } = entry.session;
	if (sessions.get(sessionId) !== entry) return;
	publish(
		{ sessionId, event: { type: "queue_update", ...queueStateOf(entry) } },
		entry.workspaceId,
	);
	publishEntryState(entry);
}

function cancelStagedInput(input: SettlementInput): QueuedMessageContent | null {
	if (input.preparation) {
		input.preparation.withdrawn = true;
		input.preparation.held.length = 0;
	}
	if (!input.onPreflightFailure) return input.content;
	input.onPreflightFailure(new Error("The message left the queue before delivery"));
	return null;
}

function withdrawSettlementInput(entry: Entry, input: SettlementInput): void {
	const index = entry.settlementInputs.indexOf(input);
	if (index < 0) return;
	entry.settlementInputs.splice(index, 1);
	if (input.stage !== "preparing") input.release();
	publishQueue(entry);
}

function runInputScope<T>(
	entry: Entry,
	observation: ReturnType<StageInput> | undefined,
	submit: () => Promise<T>,
): Promise<T> {
	if (!observation) return submit();
	entry.bindExtensionSend ??= observation.bindExtensionSend;
	entry.queueExtension ??= observation.queueExtension;
	return observation.run(submit);
}

function forwardBlocked(entry: Entry, input: InputPreparation): boolean {
	const parent = entry.settlementInputs.find(
		(item) => "preparation" in item && item.preparation === input,
	);
	return (
		!!parent &&
		(settlementInputBlocked(entry) || entry.settlementInputs.find(eligibleForDelivery) !== parent)
	);
}

function bindStagedForward(entry: Entry, send: () => Promise<void>): () => Promise<void> {
	const bound = entry.bindExtensionSend?.(send) ?? send;
	const input = preparingInput.getStore()?.input;
	if (input?.sessionId !== entry.session.sessionId) return bound;
	return async function dispatch() {
		if (input.withdrawn || entry.disposed || entry.resourcesClosing) return;
		if (forwardBlocked(entry, input)) {
			input.held.push(dispatch);
			return;
		}
		const release = admitPreflight(entry, true);
		input.pending++;
		const scope: InputScope = { input, finish };
		function finish() {
			if (!scope.input) return;
			scope.input.pending--;
			delete scope.input;
			delete scope.finish;
			release();
			scheduleSettlementInputs(entry);
		}
		try {
			await preparingInput.run(scope, bound);
		} finally {
			finish();
		}
	};
}

function hasUnclaimedForwards(input: SettlementInput): boolean {
	return !!(input.preparation?.pending || input.preparation?.held.length);
}

function finishHandledInput(entry: Entry, input: SettlementInput): void {
	if (hasUnclaimedForwards(input)) input.stage = "forwarded";
	else withdrawSettlementInput(entry, input);
}

function prepareStagedInput<T>(
	entry: Entry,
	input: SettlementInput,
	submit: () => Promise<T>,
): Promise<T> {
	input.preparation ??= {
		sessionId: entry.session.sessionId,
		lane: input.kind,
		withdrawn: false,
		pending: 0,
		held: [],
	};
	return preparingInput.run({ input: input.preparation }, () =>
		runInputScope(entry, input.observation, submit),
	);
}

async function deferSettlementInput(
	entry: Entry,
	kind: QueueLane,
	text: string,
	images: ImageContent[] | undefined,
	{
		stage: onStage,
		onPreflight,
		onPreflightFailure,
		sender,
		mode = "composer",
	}: Submission & { mode?: "composer" | "interrupt" | "nudge" },
): Promise<void> {
	const { session } = entry;
	const capture = captureSend(entry, kind, mode !== "nudge");
	const dialog = mode === "nudge" ? null : pendingExtUiDialog(session.sessionId);
	const input: SettlementInput = {
		kind,
		capture,
		stage: dialog ? "preparing" : "raw",
		content: { text, ...(images?.length ? { images: [...images] } : {}) },
		release: admitPreflight(entry, true),
		...(onStage ? { stageInput: onStage, observation: onStage() } : {}),
		...(onPreflight ? { onPreflight } : {}),
		...(onPreflightFailure ? { onPreflightFailure } : {}),
		sender,
	};
	if (mode === "interrupt") {
		clearInterrupt(entry);
		input.interrupt = true;
		entry.settlementInputs.unshift(input);
		scheduleSettlementInputs(entry);
	} else entry.settlementInputs.push(input);
	publishQueue(entry);
	if (!dialog) return;
	try {
		const prepared = await prepareStagedInput(entry, input, () =>
			session.prepareQueuedInput(text, images),
		);
		if (!entry.settlementInputs.includes(input)) return;
		if (!prepared) {
			finishHandledInput(entry, input);
			onPreflight?.();
			return;
		}
		input.content = prepared;
		input.stage = "prepared";
		capture.dismissDialogs();
		publishQueue(entry);
	} catch (error) {
		withdrawSettlementInput(entry, input);
		throw error;
	} finally {
		if (input.stage === "preparing") input.release();
		scheduleSettlementInputs(entry);
	}
}

function settlementInputBlocked(entry: Entry): boolean {
	return (
		hasDeletionTombstone(entry.session.sessionId) ||
		entry.stopsAwaitingAnswer > 0 ||
		!!entry.interruptPending ||
		!!settlingRun(entry) ||
		entry.manualCompactionInProgress ||
		(!entry.session.isStreaming && isCompacting(entry))
	);
}

function scheduleSettlementInputs(entry: Entry): void {
	if (entry.settlementInputs.length) queueMicrotask(() => void deliverSettlementInputs(entry));
}

async function deliverSettlementInputs(entry: Entry): Promise<void> {
	if (entry.deliveringInputs) return;
	entry.deliveringInputs = true;
	try {
		const firstEligible = () => entry.settlementInputs.findIndex(eligibleForDelivery);
		while (!settlementInputBlocked(entry) && !entry.disposed && !entry.resourcesClosing) {
			const index = firstEligible();
			const next = entry.settlementInputs[index];
			if (!next) break;
			if (
				!entry.session.isStreaming &&
				(!("content" in next) || !next.interrupt) &&
				(entry.session.pendingMessageCount ||
					entry.queuedExtensions.length ||
					entry.hostMessages.some((message) => message.queued))
			) {
				await requeueKeepers(entry, drainEntryQueue(entry, false, false));
				continue;
			}
			if (next.kind === "host" && !hasHostReceiver(entry)) {
				dropIdleHostMessages(entry);
				continue;
			}
			if (next.kind === "host" || next.kind === "extension") {
				entry.settlementInputs.splice(index, 1);
				if (next.kind === "extension") requeueExtension(entry, next);
				else requeueHostMessage(entry, next.host);
				continue;
			}
			if (next.stage === "preparing") break;
			if (next.preparation?.pending) break;
			const resume = next.preparation?.held.shift();
			if (resume) {
				void resume().catch((error: unknown) => log.warn("forwarded input failed", error));
				continue;
			}
			if (next.stage === "forwarded") {
				withdrawSettlementInput(entry, next);
				continue;
			}
			const { content, kind, release, stage } = next;
			next.stage = "preparing";
			noteSender(entry, next.sender, next);
			const admitted = Promise.withResolvers<void>();
			let claimed = false;
			let queued = false;
			let paused = false;
			let admittedDone = false;
			const finish = () => {
				if (admittedDone) return;
				admittedDone = true;
				if (!paused && next.stage !== "forwarded") release();
				admitted.resolve();
			};
			const submit = () =>
				promptAs(entry, next.sender, content.text, {
					onQueueInput: trackQueueInput(entry, next.stageInput, next.sender),
					...(content.images ? { images: [...content.images] } : {}),
					claimInput: (text, images, command) => {
						const position = entry.settlementInputs.indexOf(next);
						if (position < 0) return false;
						if (
							settlementInputBlocked(entry) ||
							position !== firstEligible() ||
							hasUnclaimedForwards(next)
						) {
							paused = true;
							next.stage = command ? "raw" : "prepared";
							next.content = { text, ...(images?.length ? { images } : {}) };
							publishQueue(entry);
							return false;
						}
						entry.settlementInputs.splice(position, 1);
						const scope = preparingInput.getStore();
						if (scope && scope.input === next.preparation) delete scope.input;
						claimed = true;
						next.observation?.claim(command === true);
						if (command || !entry.session.isStreaming) publishQueue(entry);
						return true;
					},
					preflightResult: (disposition) => {
						queued = disposition === "queued";
						if (disposition !== "handled" && next.capture) {
							if (!next.capture.stopped()) resumeStoppedInputs(entry);
							next.capture.admitted();
						}
						if (claimed || entry.settlementInputs.includes(next)) next.onPreflight?.();
						if (disposition === "handled" && !claimed && entry.settlementInputs.includes(next))
							finishHandledInput(entry, next);
						finish();
					},
					preparedInput: stage === "prepared",
					streamingBehavior: kind === "steering" ? "steer" : "followUp",
				});
			void prepareStagedInput(entry, next, submit)
				.catch((error: unknown) => {
					if (
						!admittedDone &&
						!entry.disposed &&
						!entry.resourcesClosing &&
						(claimed || entry.settlementInputs.includes(next))
					) {
						if (next.onPreflightFailure) {
							withdrawSettlementInput(entry, next);
							next.onPreflightFailure(error);
							return;
						}
						next.stage = "rejected";
						if (claimed) entry.settlementInputs.splice(index, 0, next);
						publishQueue(entry);
					}
					log.warn(`deferred input failed for ${entry.session.sessionId}`, error);
					notifyExtUi(entry.session.sessionId, String(error), "error");
				})
				.finally(() => {
					if (!paused) {
						next.observation?.finish(queued);
						delete next.observation;
					}
					finish();
				});
			await admitted.promise;
		}
	} finally {
		entry.deliveringInputs = false;
	}
}

/** Runs what pi queued too late for the run that was to take it, unless a Stop holds it. */
async function deliverParkedInputs(entry: Entry): Promise<void> {
	if (entry.disposed || entry.resourcesClosing || entry.stop) return;
	if (entry.session.isStreaming || entry.session.pendingMessageCount === 0) return;
	await requeueKeepers(entry, drainEntryQueue(entry, false, false));
	scheduleSettlementInputs(entry);
}

function captureSend(entry: Entry, lane: QueueLane, fromPerson: boolean): SendCapture {
	const { stop } = entry;
	const dismissDialogs = captureExtUiDialogs(entry.session.sessionId);
	const supersede = entry.toolResponseWaiters.captureOpen();
	return {
		stopped: () => entry.stop !== null && entry.stop !== stop,
		dismissDialogs,
		admitted: () => {
			if (!fromPerson) return;
			dismissDialogs();
			if (lane === "steering" && supersede()) publishEntryState(entry);
		},
	};
}

function holdStoppedInput(
	entry: Entry,
	kind: QueueLane,
	content: QueuedMessageContent,
	{
		stage,
		onPreflight,
		onPreflightFailure,
		sender,
	}: SendOptions & { sender: TurnSender | undefined },
): void {
	entry.settlementInputs.push({
		kind,
		content,
		stage: "stopped",
		release: () => {},
		sender,
		...(stage ? { stageInput: stage } : {}),
		...(onPreflight ? { onPreflight } : {}),
		...(onPreflightFailure ? { onPreflightFailure } : {}),
	});
	publishQueue(entry);
}

/** Takes the messages a Stop overtook out of pi's queues, which any later run would drain. */
async function holdStoppedInputs(entry: Entry): Promise<void> {
	synchronizeQueueFromSession(entry);
	const { steering, followUp } = entry.queuedMessages;
	const stopped = new Set([...steering, ...followUp].filter((m) => m.stopped).map((m) => m.id));
	if (stopped.size === 0) return;
	const drained = drainEntryQueue(entry, false, false);
	const { extensions, hostMessages, stages, senders } = drained;
	const content: Record<QueueLane, QueuedMessageContent[]> = { steering: [], followUp: [] };
	const ids: DrainedQueue["ids"] = { steering: [], followUp: [] };
	for (const lane of ["steering", "followUp"] as const) {
		for (const [index, message] of drained.content[lane].entries()) {
			const id = drained.ids[lane][index] ?? Number.MAX_SAFE_INTEGER;
			if (stopped.has(id)) {
				const [stage, sender] = [stages.get(message), senders.get(message)];
				holdStoppedInput(entry, lane, message, { stage, sender });
				continue;
			}
			content[lane].push(message);
			ids[lane].push(id);
		}
	}
	const kept = [...content.steering, ...content.followUp, ...extensions, ...hostMessages];
	if (kept.length) await requeueKeepers(entry, { ...drained, content, ids });
}

/** A person's send ends the last Stop: the messages it held follow that send. */
function resumeStoppedInputs(entry: Entry): void {
	entry.stop = null;
	for (const input of entry.settlementInputs) {
		if (!("stage" in input) || input.stage !== "stopped") continue;
		input.stage = "prepared";
		input.release = admitPreflight(entry, true);
		if (input.stageInput) input.observation = input.stageInput();
	}
	scheduleSettlementInputs(entry);
}

async function queueNativeInput(
	entry: Entry,
	lane: QueueLane,
	text: string,
	images: ImageContent[] | undefined,
	fromPerson: boolean,
	{ stage, onPreflight, sender }: Submission,
): Promise<void> {
	const release = admitPreflight(entry, true);
	const joinsRun = entry.session.isStreaming;
	const { stopped, admitted } = captureSend(entry, lane, fromPerson);
	try {
		const disposition = await runInputScope(entry, stage?.("scope"), () =>
			entry.session[lane === "steering" ? "steer" : lane](text, images, {
				onQueueInput: trackQueueInput(entry, stage, sender, stopped),
			}),
		);
		if (disposition === "handled") stage?.().finish(false);
		else if (stopped()) await holdStoppedInputs(entry);
		else {
			resumeStoppedInputs(entry);
			if (joinsRun) await deliverParkedInputs(entry);
			admitted();
		}
	} finally {
		release();
	}
	onPreflight?.();
}

export async function promptSession(
	sessionId: string,
	sender: TurnSender,
	text: string,
	images?: ImageContent[],
	options: SendOptions = {},
): Promise<void> {
	const opts = { ...options, sender };
	const entry = mustGetEntry(sessionId);
	admitRun(entry);
	admitText(entry, sender, text);
	if (entry.interruptPending && !entry.settlementInputs.length && !hasActiveRun(entry))
		clearInterrupt(entry);
	if (settlingRun(entry) || hasStagedPredecessor(entry, "steering")) {
		await deferSettlementInput(entry, "steering", text, images, {
			...opts,
			mode: entry.interruptPending ? "interrupt" : "composer",
		});
		return;
	}
	await steerOrPrompt(entry, text, images, opts);
}

async function steerOrPrompt(
	entry: Entry,
	text: string,
	images: ImageContent[] | undefined,
	opts: Submission,
): Promise<void> {
	const submit = entry.session.isStreaming ? queueNativeInput : submitIdlePrompt;
	await submit(entry, "steering", text, images, true, opts);
}

/** Holds a prompt's sender until its user message starts; the returned call drops it if it never did. */
function trackPromptSender(entry: Entry, sender: SessionSender): () => void {
	entry.promptSenders.push(sender);
	return () => {
		entry.promptSenders = entry.promptSenders.filter((candidate) => candidate !== sender);
	};
}

/** Hands a prompt to pi; one that starts a run while the chat is idle is its sender's user message. */
async function promptAs(
	entry: Entry,
	sender: TurnSender | undefined,
	text: string,
	options: PromptOptions,
): Promise<void> {
	const pending =
		sender && sender !== "host" && !entry.session.isStreaming
			? trackPromptSender(entry, sender)
			: undefined;
	try {
		await entry.session.prompt(text, {
			...options,
			preflightResult: (disposition) => {
				if (disposition !== "started") pending?.();
				options.preflightResult?.(disposition);
			},
		});
	} finally {
		pending?.();
	}
}

function entryIsWorking(entry: Entry, delivering?: SettlementInput): boolean {
	return (
		hasActiveRun(entry) ||
		entry.session.pendingMessageCount > 0 ||
		entry.settlementInputs.some((input) => input !== delivering && eligibleForDelivery(input)) ||
		[...entry.promptSenders, ...entry.hostMessages.map((message) => message.sender)].some(
			(sender) => sender !== "host" && sender.guests.length > 0,
		) ||
		backgroundWorkActive(entry)
	);
}

/** A send was accepted: it starts an idle chat afresh, and its guests drive the work that follows. */
function noteSender(
	entry: Entry,
	sender: TurnSender | undefined,
	delivering?: SettlementInput,
): void {
	if (!sender || sender === "host") return;
	if (!entryIsWorking(entry, delivering)) clearGuestDrivers(entry.session.sessionId);
	addGuestDrivers(entry, sender.guests);
}

/** Takes a person's text for the chat, unless pi would run it as a command and a guest behind it may not. */
function admitText(entry: Entry, sender: TurnSender, text: string): void {
	const guests = sender === "host" ? [] : sender.guests;
	if (
		extensionCommandOf(entry.session, text) &&
		guestsNotAllowed(entry.session.sessionId, guests).length > 0
	) {
		throw new CodedError(
			"COMMAND_NEEDS_OWNER",
			"This command runs on the host, outside this chat. Ask the host's owner to run it.",
		);
	}
	noteSender(entry, sender);
}

/** The extension command pi runs for this text instead of sending it to the agent (pi's own split). */
function extensionCommandOf(session: AgentSession, text: string) {
	if (!text.startsWith("/")) return undefined;
	const space = text.indexOf(" ");
	return session.extensionRunner.getCommand(text.slice(1, space === -1 ? undefined : space));
}

/** An answer was accepted: it carries on the work that asked, so that work's guests stay. */
function noteAnswer(entry: Entry, sender: TurnSender): void {
	if (sender !== "host") addGuestDrivers(entry, sender.guests);
}

/** Adds the drivers and records the chat's in its transcript when they changed. */
function addGuestDrivers(entry: Entry, guests: readonly GuestDriver[]): void {
	const { sessionId, sessionManager } = entry.session;
	for (const guest of guests) noteGuestDriver(sessionId, guest);
	const drivers = guestDriversOf(sessionId);
	const recorded = chatGuests(sessionManager.getEntries());
	if (
		drivers.length === recorded.length &&
		drivers.every(({ personId }) => recorded.some((guest) => guest.personId === personId))
	)
		return;
	try {
		sessionManager.appendCustomEntry(GUESTS_ENTRY, drivers);
	} catch (error) {
		log.warn("a chat's guest drivers were not recorded", error);
	}
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((part: unknown) =>
			typeof part === "object" &&
			part !== null &&
			Reflect.get(part, "type") === "text" &&
			typeof Reflect.get(part, "text") === "string"
				? [Reflect.get(part, "text") as string]
				: [],
		)
		.join("");
}

/** A user message started: its sender's author entry goes in right before pi persists the message. */
function attributeStartedMessage(entry: Entry, message: { content: unknown; timestamp: number }) {
	const text = messageText(message.content);
	const delivered = entry.deliveredSenders.findIndex((candidate) => candidate.text === text);
	const sender =
		delivered >= 0
			? entry.deliveredSenders.splice(delivered, 1)[0]?.sender
			: entry.promptSenders.shift();
	const author = sender?.author;
	if (!author) return;
	entry.messageAuthors.set(message, author);
	try {
		entry.session.sessionManager.appendCustomEntry(
			AUTHOR_ENTRY,
			messageAuthorEntry(author, message.timestamp),
		);
	} catch (error) {
		log.warn("a message's author was not recorded", error);
	}
}

/** Records who answered a tool call: in the chat, and for the live result that carries the answer. */
function recordAnswer(entry: Entry, toolCallId: string, sender: TurnSender): void {
	noteAnswer(entry, sender);
	const author = sender === "host" ? undefined : sender.author;
	if (!author) return;
	entry.answerAuthors.set(toolCallId, author);
	try {
		entry.session.sessionManager.appendCustomEntry(
			AUTHOR_ENTRY,
			answerAuthorEntry(author, toolCallId),
		);
	} catch (error) {
		log.warn("an answer's author was not recorded", error);
	}
}

/** The live event with its user message's `author`, or `answeredBy` on what carries an answer. */
function withAuthors(entry: Entry, projected: PiEvent, event: AgentSessionEvent): PiEvent {
	if (
		(projected.type !== "message_start" && projected.type !== "message_end") ||
		(event.type !== "message_start" && event.type !== "message_end")
	) {
		return projected;
	}
	const { message } = projected;
	if (message.role === "user") {
		const author = entry.messageAuthors.get(event.message);
		return author ? { ...projected, message: { ...message, author } } : projected;
	}
	if (message.role === "toolResult") {
		const answeredBy = entry.answerAuthors.get(message.toolCallId);
		return answeredBy ? { ...projected, message: { ...message, answeredBy } } : projected;
	}
	if (message.role === "custom") {
		const response = readToolResponseMessage(message);
		const answeredBy = response && entry.answerAuthors.get(response.toolCallId);
		return answeredBy ? { ...projected, message: { ...message, answeredBy } } : projected;
	}
	return projected;
}

/** A person answered the extension dialog `dialogId`: the answer is theirs, on its tool call when it has one. */
export function noteDialogAnswer(
	sessionId: string,
	toolCallId: string | undefined,
	sender: TurnSender,
): void {
	const entry = sessions.get(sessionId);
	if (!entry) return;
	if (toolCallId) recordAnswer(entry, toolCallId, sender);
	else noteAnswer(entry, sender);
}

/** Starts an idle chat's run, or joins on `lane` one that another send started during preparation. */
async function submitIdlePrompt(
	entry: Entry,
	lane: QueueLane,
	text: string,
	images: ImageContent[] | undefined,
	fromPerson: boolean,
	submission: Submission,
): Promise<void> {
	const { stage, onPreflight, sender } = submission;
	const release = admitPreflight(entry, true);
	const { stopped, admitted } = captureSend(entry, lane, fromPerson);
	try {
		await runInputScope(entry, stage?.("scope"), () =>
			promptAs(entry, sender, text, {
				onQueueInput: trackQueueInput(entry, stage, sender),
				streamingBehavior: lane === "steering" ? "steer" : lane,
				...(images ? { images } : {}),
				claimInput: (prepared, attachments) => {
					if (!stopped()) return true;
					const content = {
						text: prepared,
						...(attachments?.length ? { images: [...attachments] } : {}),
					};
					holdStoppedInput(entry, lane, content, submission);
					return false;
				},
				preflightResult: (disposition) => {
					if (disposition === "handled") stage?.().finish(false);
					else {
						if (!stopped()) resumeStoppedInputs(entry);
						admitted();
					}
					release();
					onPreflight?.();
				},
			}),
		);
	} finally {
		release();
	}
}

export async function steerSession(
	sessionId: string,
	sender: TurnSender,
	text: string,
	images?: ImageContent[],
	options: SendOptions = {},
): Promise<void> {
	const opts = { ...options, sender };
	const entry = mustGetEntry(sessionId);
	admitRun(entry);
	admitText(entry, sender, text);
	if (settlingRun(entry) || hasStagedPredecessor(entry, "steering"))
		return deferSettlementInput(entry, "steering", text, images, opts);
	await steerOrPrompt(entry, text, images, opts);
}

export async function followUpSession(
	sessionId: string,
	sender: TurnSender,
	text: string,
	images?: ImageContent[],
	options: SendOptions = {},
): Promise<void> {
	await followUpEntry(mustGetEntry(sessionId), text, images, "composer", { ...options, sender });
}

async function followUpEntry(
	entry: Entry,
	text: string,
	images: ImageContent[] | undefined,
	source: "composer" | "nudge",
	opts: Submission,
): Promise<void> {
	admitRun(entry);
	admitText(entry, opts.sender, text);
	if (settlingRun(entry) || hasStagedPredecessor(entry, "followUp"))
		return deferSettlementInput(entry, "followUp", text, images, { ...opts, mode: source });
	const submit = entry.session.isStreaming ? queueNativeInput : submitIdlePrompt;
	await submit(entry, "followUp", text, images, source === "composer", opts);
}

type HostSendOptions = Pick<SendOptions, "stage"> & {
	onDropped?: () => void;
	onDelivered?: () => void;
};

export async function sendReviewFixToSession(
	sessionId: string,
	sender: TurnSender,
	content: string,
	details: ReviewFixDetails,
	options: HostSendOptions = {},
): Promise<void> {
	await sendHostMessageToSession(
		sessionId,
		sender,
		TODO_REVIEW_FIX_CUSTOM_TYPE,
		content,
		details,
		options,
	);
}

/** A host-authored custom message the agent answers: a card in the transcript, queued behind a running turn, never a steer. */
export async function sendHostMessageToSession(
	sessionId: string,
	sender: TurnSender,
	customType: string,
	content: string,
	details: unknown,
	options: HostSendOptions = {},
): Promise<void> {
	const entry = mustGetEntry(sessionId);
	const release = admitPreflight(entry);
	noteSender(entry, sender);
	const message: PendingHostMessage = {
		id: entry.nextQueuedMessageId++,
		sender,
		customType,
		content,
		details,
		onDropped: options.onDropped,
		onDelivered: options.onDelivered,
		stageInput: options.stage,
	};
	entry.hostMessages.push(message);
	try {
		if (hasStagedPredecessor(entry, "host") || (options.stage && settlingRun(entry))) {
			message.handoff = Promise.withResolvers<void>();
			entry.settlementInputs.push(stageHostMessage(message));
			await message.handoff.promise;
			return;
		}
		await deliverHostMessage(entry, message);
	} catch (error) {
		forgetHostMessage(entry, message);
		throw error;
	} finally {
		release();
	}
}

/** `true` while a message `sendHostMessageToSession` sent with these `details` has not reached the agent yet. */
export function isHostMessagePending(sessionId: string, details: unknown): boolean {
	return (
		sessions.get(sessionId)?.hostMessages.some((message) => message.details === details) ?? false
	);
}

function stageHostMessage(message: PendingHostMessage): StagedMessage {
	delete message.queued;
	if (message.stageInput) message.observation ??= message.stageInput();
	return { kind: "host", host: message };
}

async function deliverHostMessage(entry: Entry, message: PendingHostMessage): Promise<void> {
	noteSender(entry, message.sender);
	delete message.queued;
	const observation = message.observation;
	delete message.observation;
	observation?.claim(false);
	try {
		await entry.session.sendCustomMessage(
			{
				customType: message.customType,
				content: message.content,
				display: true,
				details: message.details,
			},
			{ deliverAs: "followUp", triggerTurn: true },
			(_lane, queued) => {
				message.queued = queued;
			},
		);
	} catch (error) {
		observation?.finish(false);
		throw error;
	}
	observation?.finish(message.queued !== undefined);
}

function forgetHostMessage(entry: Entry, message: PendingHostMessage): void {
	entry.hostMessages = entry.hostMessages.filter((candidate) => candidate !== message);
}

function dropHostMessage(entry: Entry, message: PendingHostMessage): void {
	forgetHostMessage(entry, message);
	message.stageInput?.().finish(false);
	message.handoff?.reject(new Error("The queued host message was cancelled before delivery"));
	message.onDropped?.();
}

export async function compactSession(sessionId: string, instructions?: string): Promise<void> {
	const entry = mustGetEntry(sessionId);
	admitRun(entry);
	if (isCompacting(entry)) {
		throw new Error("Compaction is already in progress for this session");
	}
	entry.manualCompactionInProgress = true;
	try {
		publishEntryState(entry);
		await entry.session.compact(instructions);
	} finally {
		entry.manualCompactionInProgress = false;
		publishEntryState(entry);
		scheduleSettlementInputs(entry);
		reconsiderPendingReload(entry);
	}
}

function queueStateOf(entry: Entry): SessionQueueState {
	synchronizeQueueFromSession(entry);
	const lanes = {
		steering: [...laneMessages(entry, "steering")],
		followUp: [...laneMessages(entry, "followUp")],
	};
	for (const input of entry.settlementInputs) {
		if ("content" in input) lanes[input.kind].push(input.content.text);
	}
	return hasQueuedImages(entry) ? { ...lanes, hasImages: true } : lanes;
}

export function clearQueueSession(sessionId: string, requireTextOnly = false): SessionQueueContent {
	const entry = mustGetEntry(sessionId);
	const drained = drainEntryQueue(entry, requireTextOnly);
	for (const stage of drained.stages.values()) stage().finish(false);
	if (settlementInputBlocked(entry)) {
		for (const message of drained.hostMessages)
			entry.settlementInputs.push(stageHostMessage(message));
	} else if (!hasHostReceiver(entry)) {
		dropHostMessages(entry, drained.hostMessages);
	} else {
		for (const message of drained.hostMessages) requeueHostMessage(entry, message);
	}
	return drained.content;
}

function clearEntryQueue(entry: Entry, includeHeld = true): SessionQueueContent {
	if (includeHeld) clearInterrupt(entry);
	const drained = drainEntryQueue(entry, false, includeHeld);
	dropHostMessages(entry, drained.hostMessages);
	return drained.content;
}

function dropIdleHostMessages(entry: Entry, native: PendingHostMessage[] = []): void {
	const dropped = [...native];
	entry.settlementInputs = entry.settlementInputs.filter((input) => {
		if (input.kind !== "host") return true;
		dropped.push(input.host);
		return false;
	});
	dropHostMessages(entry, dropped);
}

function dropHostMessages(entry: Entry, messages: PendingHostMessage[]): void {
	const dropped = new Set(messages);
	const fixes = entry.hostMessages.filter(
		(m) => m.customType === TODO_REVIEW_FIX_CUSTOM_TYPE && dropped.has(m),
	);
	for (const message of fixes.reverse()) {
		dropped.delete(message);
		dropHostMessage(entry, message);
	}
	for (const message of dropped) dropHostMessage(entry, message);
}

interface DrainedQueue {
	stages: Map<QueuedMessageContent, StageInput>;
	senders: Map<QueuedMessageContent, TurnSender>;
	content: SessionQueueContent;
	ids: Record<QueueLane, number[]>;
	extensions: QueuedExtension[];
	hostMessages: PendingHostMessage[];
}

function drainEntryQueue(entry: Entry, requireTextOnly: boolean, includeHeld = true): DrainedQueue {
	const stages = new Map<QueuedMessageContent, StageInput>();
	const senders = new Map<QueuedMessageContent, TurnSender>();
	const content = queueContentOf(entry, stages, senders);
	const ids = {
		steering: entry.queuedMessages.steering.map((m) => m.id),
		followUp: entry.queuedMessages.followUp.map((m) => m.id),
	};
	if (requireTextOnly && hasQueuedImages(entry)) {
		throw new Error("Cannot restore queued image messages as text");
	}
	const hostMessages = entry.hostMessages.filter((message) => message.queued);
	const extensions = entry.queuedExtensions.splice(0);
	if (includeHeld) {
		for (const pending of entry.settlementInputs.splice(0)) {
			if (pending.kind === "host") {
				hostMessages.push(pending.host);
				continue;
			}
			if (pending.kind === "extension") {
				extensions.push(pending);
				continue;
			}
			const restored = cancelStagedInput(pending);
			if (restored) content[pending.kind].push(restored);
			if (pending.stage !== "preparing") pending.release();
		}
	}
	for (const item of extensions) item.stageInput?.().finish(false);
	entry.queuedMessages = { steering: [], followUp: [] };
	entry.session.clearQueue();
	hostMessages.sort((a, b) => a.id - b.id);
	return { content, ids, extensions, hostMessages, stages, senders };
}

function hasHostReceiver(entry: Entry): boolean {
	return (
		entry.session.isStreaming ||
		entry.hostMessages.some((message) => message.handoff !== undefined) ||
		entry.settlementInputs.some((input) => input.kind !== "host" && eligibleForDelivery(input))
	);
}

function requeueHostMessage(entry: Entry, message: PendingHostMessage): void {
	if (message.handoff) {
		const { resolve } = message.handoff;
		delete message.handoff;
		message.id = entry.nextQueuedMessageId++;
		resolve(
			deliverHostMessage(entry, message).catch((error: unknown) => {
				if (entry.hostMessages.includes(message)) dropHostMessage(entry, message);
				throw error;
			}),
		);
		return;
	}
	message.id = entry.nextQueuedMessageId++;
	void deliverHostMessage(entry, message).catch((error: unknown) => {
		log.warn(`a queued host message was not queued again for ${entry.session.sessionId}`, error);
		dropHostMessage(entry, message);
	});
}

function requeueExtension(entry: Entry, item: QueuedExtension): void {
	const observation = item.stageInput?.();
	observation?.claim(false);
	void entry.session
		.sendCustomMessage(
			item.message,
			{ triggerTurn: true, deliverAs: item.lane === "steering" ? "steer" : "followUp" },
			(lane, message) => {
				entry.queuedExtensions.push({ ...item, id: entry.nextQueuedMessageId++, lane, message });
				observation?.finish(true);
			},
		)
		.catch((error: unknown) => {
			observation?.finish(false);
			log.warn("extension message delivery failed", error);
		});
}

async function requeueKeepers(
	entry: Entry,
	{ content, ids, extensions, hostMessages, stages, senders }: DrainedQueue,
): Promise<void> {
	const blocked = settlementInputBlocked(entry);
	const stage = !entry.session.isStreaming || blocked;
	const firstOrdinary = entry.settlementInputs.findIndex(
		(input) => !("content" in input) || !input.interrupt,
	);
	const insertAt = firstOrdinary < 0 ? entry.settlementInputs.length : firstOrdinary;
	const dropHosts = !blocked && extensions.length === 0 && !hasHostReceiver(entry);
	if (dropHosts) dropIdleHostMessages(entry, hostMessages);
	const batch: StagedMessage[] = [];
	const admissions: Promise<void>[] = [];
	const submit = (kind: QueueLane, content: QueuedMessageContent) => {
		const stageInput = stages.get(content);
		const sender = senders.get(content);
		if (stage) {
			batch.push({
				kind,
				content,
				stage: "prepared",
				release: admitPreflight(entry, true),
				sender,
				...(stageInput ? { stageInput, observation: stageInput() } : {}),
			});
			return;
		}
		admissions.push(
			promptAs(entry, sender, content.text, {
				onQueueInput: trackQueueInput(entry, stageInput, sender),
				...(content.images ? { images: [...content.images] } : {}),
				preparedInput: true,
				streamingBehavior: kind === "steering" ? "steer" : "followUp",
			}),
		);
	};
	for (const lane of ["steering", "followUp"] as const) {
		const items = [
			...content[lane].map((message, index) => ({
				id: ids[lane][index] ?? Number.MAX_SAFE_INTEGER,
				content: message,
			})),
			...extensions.filter((item) => item.lane === lane),
			...(lane === "followUp" && !dropHosts
				? hostMessages.map((host) => ({ id: host.id, host }))
				: []),
		].sort((a, b) => a.id - b.id);
		for (const item of items) {
			if ("content" in item) submit(lane, item.content);
			else if ("host" in item) {
				if (stage) batch.push(stageHostMessage(item.host));
				else requeueHostMessage(entry, item.host);
			} else if (stage) batch.push(item);
			else requeueExtension(entry, item);
		}
	}
	if (batch.length) {
		entry.settlementInputs.splice(insertAt, 0, ...batch);
		publishQueue(entry);
	}
	await Promise.all(admissions);
}

export async function removeQueuedSession(
	sessionId: string,
	kind: QueueLane,
	index: number,
): Promise<RemovedQueuedMessage> {
	const entry = mustGetEntry(sessionId);
	const release = admitPreflight(entry, true);
	try {
		const { session } = entry;
		const nativeCount = laneMessages(entry, kind).length;
		const held = entry.settlementInputs.filter((m): m is SettlementInput => m.kind === kind)[
			index - nativeCount
		];
		if (held) {
			const removed = cancelStagedInput(held);
			withdrawSettlementInput(entry, held);
			return { removed, queue: queueStateOf(entry) };
		}
		if (entry.settlementInputs.length && (index < 0 || index >= nativeCount))
			return { removed: null, queue: queueStateOf(entry) };
		const drained = drainEntryQueue(entry, false, false);
		const lane = [...drained.content[kind]];
		const removed = index >= 0 && index < lane.length ? (lane.splice(index, 1)[0] ?? null) : null;
		if (removed) drained.stages.get(removed)?.().finish(false);
		const keep = { ...drained.content, [kind]: lane };
		if (removed) drained.ids[kind].splice(index, 1);
		await requeueKeepers(entry, { ...drained, content: keep });
		if (!session.isStreaming && session.pendingMessageCount > 0)
			await requeueKeepers(entry, drainEntryQueue(entry, false, false));
		if (!session.isStreaming) await deliverSettlementInputs(entry);
		return { removed, queue: queueStateOf(entry) };
	} finally {
		release();
	}
}

const ACCEPTED_ANSWER_STOP_GRACE_MS = 1_000;
const INTERRUPT_PROMPT_GRACE_MS = 2_000;

function clearInterrupt(entry: Entry): void {
	clearTimeout(entry.interruptPending?.timer);
	entry.interruptPending = null;
}

async function waitForAcceptedAnswerGrace(
	acceptedResult: Promise<void> | null,
	timeoutMs: number,
): Promise<void> {
	if (!acceptedResult) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, Math.max(0, timeoutMs));
		timer.unref?.();
	});
	await Promise.race([acceptedResult.catch(() => {}), timeout]);
	if (timer) clearTimeout(timer);
}

export async function abortSession(
	sessionId: string,
	restoreQueue = false,
	acceptedAnswerGraceMs = ACCEPTED_ANSWER_STOP_GRACE_MS,
): Promise<SessionQueueContent | undefined> {
	const entry = mustGetEntry(sessionId);
	if (hasActiveRun(entry)) markCancelledRun(entry);
	if (restoreQueue) return abortEntry(entry, true, acceptedAnswerGraceMs);
	clearInterrupt(entry);
	const handoff: NonNullable<Entry["interruptPending"]> = {};
	entry.interruptPending = handoff;
	const resume = () => {
		if (entry.interruptPending !== handoff) return;
		clearInterrupt(entry);
		scheduleSettlementInputs(entry);
	};
	try {
		const result = await abortEntry(entry, false, acceptedAnswerGraceMs);
		if (entry.interruptPending === handoff) {
			handoff.timer = setTimeout(resume, INTERRUPT_PROMPT_GRACE_MS);
			handoff.timer.unref?.();
		}
		return result;
	} catch (error) {
		resume();
		throw error;
	}
}

async function abortEntry(
	entry: Entry,
	restoreQueue: boolean,
	acceptedAnswerGraceMs = ACCEPTED_ANSWER_STOP_GRACE_MS,
): Promise<SessionQueueContent | undefined> {
	if (restoreQueue) entry.stop = {};
	const includeHeld = !hasDeletionTombstone(entry.session.sessionId);
	let restoredQueue = restoreQueue ? clearEntryQueue(entry, includeHeld) : undefined;
	const acceptedResult = entry.toolResponseWaiters.prepareAbort();
	const holdInputs = restoreQueue && acceptedResult !== null;
	if (holdInputs) entry.stopsAwaitingAnswer++;
	try {
		await waitForAcceptedAnswerGrace(acceptedResult, acceptedAnswerGraceMs);
	} finally {
		if (holdInputs) entry.stopsAwaitingAnswer--;
	}
	if (sessions.get(entry.session.sessionId) !== entry) return restoredQueue;
	if (restoredQueue) {
		entry.stop = {};
		restoredQueue = mergeQueueContent(restoredQueue, clearEntryQueue(entry, includeHeld));
	}
	await entry.session.abort();
	return restoredQueue;
}

const modelWrites = new WeakMap<Entry, Promise<unknown>>();

function serializeModelWrite<T>(entry: Entry, run: () => Promise<T>): Promise<T> {
	const next = (modelWrites.get(entry) ?? Promise.resolve()).catch(() => undefined).then(run);
	modelWrites.set(entry, next);
	return next;
}

export async function setSessionModel(sessionId: string, model: WireModel): Promise<WireModel> {
	const entry = mustGetEntry(sessionId);
	return serializeModelWrite(entry, async () => {
		const resolved = resolveWireModel(entry.generation.runtime, model);
		await entry.session.setModel(resolved);
		entry.unavailableModel = undefined;
		return sessionWireModel(resolved, entry.generation);
	});
}

function failedRequestModel(entry: Entry): Model<string> | undefined {
	const last = entry.session.messages.findLast((message) => message.role === "assistant");
	if (last?.role !== "assistant" || last.stopReason !== "error") return undefined;
	const ref = { provider: last.provider, id: last.model };
	const live = entry.session.model;
	if (live && sameModel(live, ref)) return live;
	return settledAvailableModels(entry.generation.runtime).find((model) => sameModel(model, ref));
}

export async function disableSessionServerFallback(sessionId: string): Promise<WireModel> {
	const entry = mustGetEntry(sessionId);
	const failed = failedRequestModel(entry);
	if (!failed || !declaresServerFallback(failed))
		throw new CodedError(
			"SERVER_FALLBACK_NOT_USED",
			"The failed request's model sends no fallbacks",
		);
	const current = await getPiRuntimeGeneration();
	await disableModelFallback(failed, [current.runtime, entry.generation.runtime]);
	return serializeModelWrite(entry, async () => {
		if (mustGetEntry(sessionId) !== entry) throw new Error(`Unknown session: ${sessionId}`);
		const resolved = resolveWireModel(entry.generation.runtime, failed);
		if (declaresServerFallback(resolved))
			throw new CodedError("SERVER_FALLBACK_STILL_ON", "pi did not apply the fallback override");
		const live = entry.session.model ?? failed;
		if (!sameModel(live, failed)) return sessionWireModel(live, entry.generation);
		const thinkingLevel = entry.session.thinkingLevel;
		await entry.session.setModel(resolved);
		if (entry.session.thinkingLevel !== thinkingLevel)
			entry.session.setThinkingLevel(thinkingLevel);
		return sessionWireModel(resolved, entry.generation);
	});
}

function extraUsageModelSelectExtension(sessionId: string): ExtensionFactory {
	return (pi) => {
		pi.on("model_select", () => {
			const entry = sessions.get(sessionId);
			if (entry) void warnAnthropicExtraUsage(entry);
		});
	};
}

function extraUsageSubject(entry: Entry): ExtraUsageSubject {
	const { session } = entry;
	const provider = session.model?.provider;
	return {
		model: provider && !entry.generation.opaqueProviderIds.has(provider) ? { provider } : undefined,
		modelRuntime: session.modelRuntime,
		settingsManager: session.settingsManager,
	};
}

async function warnAnthropicExtraUsage(entry: Entry): Promise<void> {
	if (entry.extraUsageWarned) return;
	const subject = extraUsageSubject(entry);
	if (!(await shouldWarnAnthropicExtraUsage(subject))) return;
	if (entry.extraUsageWarned || entry.disposed || sessions.get(entry.session.sessionId) !== entry)
		return;
	if (entry.session.model?.provider !== subject.model?.provider) return;
	const { sessionManager, settingsManager } = entry.session;
	if (
		!anthropicExtraUsageWarningEnabledOnDisk(
			sessionManager.getCwd(),
			settingsManager.isProjectTrusted(),
		)
	)
		return;
	entry.extraUsageWarned = true;
	publishSessionNotice(entry.session.sessionId, "anthropicExtraUsage");
}

export function recheckAnthropicExtraUsage(): void {
	for (const entry of sessions.values()) void warnAnthropicExtraUsage(entry);
}

export function setSessionThinkingLevel(sessionId: string, level: ThinkingLevel): void {
	mustGet(sessionId).setThinkingLevel(level);
}

export function getSessionStats(sessionId: string): SessionStats {
	const entry = mustGetEntry(sessionId);
	const stats = entry.session.getSessionStats();
	const contextUsage = entry.unavailableModel ? undefined : stats.contextUsage;
	return {
		sessionId: stats.sessionId,
		totalMessages: stats.totalMessages,
		tokens: {
			input: stats.tokens.input,
			output: stats.tokens.output,
			cacheRead: stats.tokens.cacheRead,
			cacheWrite: stats.tokens.cacheWrite,
			total: stats.tokens.total,
		},
		cost: stats.cost,
		...(contextUsage ? { contextUsage } : {}),
	};
}

export function getContextBreakdown(sessionId: string): ContextBreakdown {
	const entry = mustGetEntry(sessionId);
	return contextBreakdownOf(sessionId, entry.session, {
		hideModel: entry.unavailableModel !== undefined,
	});
}

function reconcileSubagentUsageInBackground(workspaceId: string, sessionId: string): void {
	void reconcileSessionSubagentUsage(workspaceId, sessionId, () =>
		usageWritableEntry(sessionId)?.session.sessionManager.getEntries(),
	).catch((error: unknown) =>
		log.warn(`subagent usage was not reconciled for ${sessionId}`, error),
	);
}

function usageWritableEntry(sessionId: string): Entry | undefined {
	if (hasDeletionTombstone(sessionId)) return undefined;
	return sessions.get(sessionId) ?? tearingDownEntries.get(sessionId);
}

function sessionFileSize(file: string | undefined): number | undefined {
	if (!file) return undefined;
	try {
		return statSync(file).size;
	} catch {
		return undefined;
	}
}

function cutTornUsageAppend(
	sessionId: string,
	file: string | undefined,
	size: number | undefined,
): void {
	try {
		if (file && size !== undefined && statSync(file).size > size) truncateSync(file, size);
	} catch (error) {
		log.warn(`a failed usage append was not cut back for ${sessionId}`, error);
	}
}

/** Returns whether pi took the usage into its session totals; persisting it is best-effort. */
export function recordSessionUsage(
	sessionId: string,
	record: { kind: string; provider: string; model: string; usage: Usage; note?: string },
): boolean {
	const entry = usageWritableEntry(sessionId);
	if (!entry) return false;
	const { sessionManager } = entry.session;
	const { kind, provider, model, usage, note } = record;
	const file = sessionManager.getSessionFile();
	const size = sessionFileSize(file);
	try {
		sessionManager.appendUsage(kind, provider, model, usage, note);
	} catch (error) {
		cutTornUsageAppend(sessionId, file, size);
		log.warn(`${kind} usage was not persisted for ${sessionId}`, error);
		return false;
	}
	try {
		publish(
			{ sessionId, event: { type: "entry_appended", entryType: "usage" } },
			entry.workspaceId,
		);
	} catch (error) {
		log.warn(`usage invalidation was not published for ${sessionId}`, error);
	}
	return true;
}

export interface McpSessionView {
	workspaceId: string;
	cwd: string;
	projectTrusted: boolean;
	policy: McpProjectPolicy;
	disabledInChat: ReadonlySet<string>;
	loaded: ReadonlyMap<string, McpServerConfig> | null;
	registered: readonly RegisteredMcpServer[];
	commandOwner: string | null;
}

export function mcpSessionView(sessionId: string): McpSessionView | undefined {
	const entry = sessions.get(sessionId);
	if (
		!entry?.registered ||
		entry.disposed ||
		entry.resourcesClosing ||
		hasDeletionTombstone(sessionId)
	)
		return undefined;
	return {
		workspaceId: entry.workspaceId,
		cwd: entry.session.sessionManager.getCwd(),
		projectTrusted: entry.session.settingsManager.isProjectTrusted(),
		policy: mcpPolicyResolver(entry.workspaceId),
		disabledInChat: entry.mcpHost.disabledInChat,
		loaded: entry.mcpHost.loaded(),
		registered: entry.mcpHost.registered(),
		commandOwner: entry.session.extensionRunner.getCommand("mcp")?.sourceInfo.path ?? null,
	};
}

export function liveSessionIdsOf(workspaceId?: string): string[] {
	return [...sessions]
		.filter(
			([sessionId, entry]) =>
				(workspaceId === undefined || entry.workspaceId === workspaceId) &&
				mcpSessionView(sessionId),
		)
		.map(([sessionId]) => sessionId);
}

type McpCommandNotify = (message: string, level: "info" | "warning" | "error") => void;

function notifyingCommandContext(
	context: ExtensionCommandContext,
	notify: McpCommandNotify,
): ExtensionCommandContext {
	const ui = Object.getOwnPropertyDescriptor(context, "ui");
	const capture: ExtensionUIContext["notify"] = (message, type) => notify(message, type ?? "info");
	return Object.defineProperty(context, "ui", {
		get: (): ExtensionUIContext =>
			new Proxy<ExtensionUIContext>(ui?.get ? ui.get.call(context) : ui?.value, {
				get: (target, key) => (key === "notify" ? capture : Reflect.get(target, key)),
			}),
	});
}

export function dispatchSessionMcpCommand(
	sessionId: string,
	args: string,
	notify?: McpCommandNotify,
): Promise<void> | null {
	const entry = sessions.get(sessionId);
	const command = entry?.session.extensionRunner.getCommand("mcp");
	if (!entry || !command) return null;
	const context = entry.session.extensionRunner.createCommandContext();
	return Promise.resolve(
		command.handler(args, notify ? notifyingCommandContext(context, notify) : context),
	);
}

export async function setSessionMcpServerEnabled(
	sessionId: string,
	name: string,
	enabled: boolean,
): Promise<SessionReloadDisposition | "unchanged"> {
	const entry = mustGetEntry(sessionId);
	const disabled = entry.mcpHost.disabledInChat;
	assertMcpServerDisablableInChat(sessionId, name);
	if (disabled.has(name) === !enabled && !hasFailedMcpReload(sessionId)) return "unchanged";
	if (enabled) disabled.delete(name);
	else disabled.add(name);
	const disposition = await requestSessionReload(sessionId);
	if (disposition === "deferred") showPendingMcpReload(sessionId);
	return disposition;
}

export function getSessionCommands(sessionId: string): SlashCommandInfo[] {
	const session = mustGet(sessionId);
	const extension = session.extensionRunner.getRegisteredCommands().map((command) => ({
		name: command.invocationName,
		source: "extension" as const,
		sourceInfo: command.sourceInfo,
		...(command.description !== undefined ? { description: command.description } : {}),
	}));
	const prompt = session.promptTemplates.map((template) => ({
		name: template.name,
		description: template.description,
		source: "prompt" as const,
		sourceInfo: template.sourceInfo,
	}));
	const skill = toSkillCommands(session.resourceLoader.getSkills().skills);
	return [...extension, ...prompt, ...skill];
}

export async function listAvailableModels(): Promise<WireModel[]> {
	const generation = await getPiRuntimeGeneration();
	void refreshCatalogs(generation.runtime);
	void refreshModelListings(generation.runtime, generation.opaqueProviderIds);
	return readAvailableWireModels(generation);
}

export async function listSettledModels(): Promise<WireModel[]> {
	return readAvailableWireModels(await getPiRuntimeGeneration());
}

export async function refreshAvailableModels(force = false): Promise<RefreshedModels> {
	const generation = await getPiRuntimeGeneration();
	const [{ completed }] = await Promise.all([
		refreshCatalogs(generation.runtime, { force }),
		refreshModelListings(generation.runtime, generation.opaqueProviderIds, { force }),
	]);
	return { models: readAvailableWireModels(generation), complete: completed };
}

function readAvailableWireModels(generation: PiRuntimeGeneration): WireModel[] {
	const authByProvider = new Map<string, WireModelAuth>();
	return settledAvailableModels(generation.runtime).map((m) => {
		const model: Model<string> = m;
		let auth = authByProvider.get(model.provider);
		if (!auth) {
			auth = catalogProviderAuth(generation, model.provider);
			authByProvider.set(model.provider, auth);
		}
		return toWireModel(model, auth);
	});
}

export async function clampThinkingForModel(
	ref: Pick<WireModel, "provider" | "id">,
	level: ThinkingLevel,
): Promise<ThinkingLevel> {
	const generation = await getPiRuntimeGeneration();
	return clampThinkingLevel(resolveWireModel(generation.runtime, ref), level);
}

export function isSessionStreaming(sessionId: string): boolean {
	return mustGet(sessionId).isStreaming;
}

export function liveParentContext(sessionId: string): ParentContext | undefined {
	const entry = sessions.get(sessionId);
	if (!entry || !canUseSessionResources(sessionId, entry.workspaceId)) return undefined;
	const { session, workspaceId } = entry;
	const isProjectTrusted = () =>
		session.settingsManager.isProjectTrusted() && piResourceTrustFor(workspaceId);
	return {
		cwd: session.sessionManager.getCwd(),
		model: session.model,
		thinkingLevel: session.thinkingLevel,
		modelRuntime: session.modelRuntime,
		isProjectTrusted,
		providerExtensionPaths: (provider) =>
			providerExtensionPaths(session.resourceLoader, provider, isProjectTrusted()),
	};
}

const pendingCascades = new Map<string, Set<Promise<void>>>();

function trackCascade(workspaceId: string, cascade: Promise<void>): Promise<void> {
	let pending = pendingCascades.get(workspaceId);
	if (!pending) {
		pending = new Set();
		pendingCascades.set(workspaceId, pending);
	}
	const scope = pending;
	const tracked: Promise<void> = cascade.then(() => {
		scope.delete(tracked);
		if (scope.size === 0 && pendingCascades.get(workspaceId) === scope) {
			pendingCascades.delete(workspaceId);
		}
	});
	scope.add(tracked);
	return tracked;
}

const SESSION_SHUTDOWN_BUDGET_MS = 3000;

function settleShutdownStep(entry: Entry, step: () => Promise<unknown>): Promise<void> {
	let running: Promise<unknown>;
	try {
		running = step();
	} catch (error) {
		running = Promise.reject(error);
	}
	return running.then(
		() => {},
		(error) => {
			log.debug(`session ${entry.session.sessionId} shutdown handlers failed`, error);
		},
	);
}

function emitSessionShutdown(entry: Entry, timeoutMs = SESSION_SHUTDOWN_BUDGET_MS): Promise<void> {
	const runner = entry.session.extensionRunner;
	if (entry.shutdown?.runner === runner) return entry.shutdown.settled;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const event = { type: "session_shutdown", reason: "quit" } as const;
	const steps = [
		settleShutdownStep(entry, () => entry.mcpHost.shutdownEngine(event, runner.createContext())),
		settleShutdownStep(entry, () => runner.emit(event)),
	];
	const settled = Promise.race([
		Promise.all(steps).then(() => {}),
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, timeoutMs);
		}),
	]).finally(() => clearTimeout(timer));
	entry.shutdown = { runner, settled };
	return settled;
}

function closeSessionResources(entry: Entry, timeoutMs?: number): Promise<void> {
	if (entry.resourceCascade) return entry.resourceCascade;
	entry.resourcesClosing = true;
	entry.subagents.dispose();
	const closing = entry.commands
		.dispose(timeoutMs === undefined ? undefined : { timeoutMs })
		.finally(() => entry.commandHistory.finish());
	const children = disposeSessionChildren(entry.workspaceId, entry.session.sessionId);
	const shutdown = emitSessionShutdown(entry, timeoutMs);
	entry.resourceCascade = trackCascade(
		entry.workspaceId,
		Promise.allSettled([closing, children, shutdown]).then(() => {}),
	);
	return entry.resourceCascade;
}

// `dispose()` invalidates the extension context the session_shutdown handlers are still using.
function disposePiSessionAfterShutdown(entry: Entry): void {
	const shutdown = entry.shutdown;
	if (!shutdown) return;
	void shutdown.settled.then(() => {
		if (entry.session.extensionRunner === shutdown.runner) entry.session.dispose();
	});
}

function trackSessionTeardown(sessionId: string, cascade: Promise<void>): Promise<void> {
	const current = sessionTeardowns.get(sessionId);
	if (current) return current;
	let done: Promise<void>;
	done = cascade.finally(() => {
		if (sessionTeardowns.get(sessionId) === done) sessionTeardowns.delete(sessionId);
	});
	sessionTeardowns.set(sessionId, done);
	return done;
}

function disposeSession(sessionId: string): Promise<void> {
	const pending = sessionTeardowns.get(sessionId);
	if (pending) return pending;
	const entry = sessions.get(sessionId);
	if (!entry) return Promise.resolve();
	entry.disposed = true;
	const cascade = trackSessionTeardown(sessionId, closeSessionResources(entry));
	tearingDownEntries.set(sessionId, entry);
	void cascade.finally(() => {
		if (tearingDownEntries.get(sessionId) === entry) tearingDownEntries.delete(sessionId);
	});
	cancelExtUiForSession(sessionId);
	forgetMcpStatus(sessionId);
	entry.toolResponseWaiters.abandon();
	entry.unsubscribe();
	entry.unsubscribeCommands();
	clearEntryQueue(entry);
	sessions.delete(sessionId);
	disposePiSessionAfterShutdown(entry);
	publishSessionResourcesChanged(entry.workspaceId, sessionId);
	log.debug(`session ${sessionId} disposed`);
	return cascade;
}

export function removeSession(sessionId: string): Promise<void> {
	if (hasDeletionTombstone(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
	const pending = sessionTeardowns.get(sessionId);
	if (pending) return pending;
	const entry = sessions.get(sessionId);
	if (!entry) return Promise.resolve();
	void closeSessionResources(entry);
	if (entry.session.isStreaming)
		return abortEntry(entry, true)
			.catch(() => {})
			.then(() => disposeSession(sessionId));
	return disposeSession(sessionId);
}

export function disposeAllSessions(): void {
	diskSessionCache.clear();
	sessionLifecycleGeneration++;
	workspaceLifecycleGenerations.clear();
	closingWorkspaces.clear();
	for (const [sessionId, entry] of sessions) {
		void trackSessionTeardown(sessionId, closeSessionResources(entry));
	}
	for (const [sessionId, entry] of sessions) {
		cancelExtUiForSession(sessionId);
		forgetMcpStatus(sessionId);
		entry.toolResponseWaiters.abandon();
		entry.unsubscribe();
		entry.unsubscribeCommands();
		entry.disposed = true;
		clearEntryQueue(entry);
		disposePiSessionAfterShutdown(entry);
	}
	sessions.clear();
	tearingDownEntries.clear();
	deletedSessions.clear();
}

/** Settle pending credential writes on every runtime a live chat still uses, plus the active one. */
export async function settleCredentialWritesForShutdown(): Promise<void> {
	await settlePiCredentialWrites([...sessions.values()].map((entry) => entry.generation.runtime));
}

export async function settleSessionsForShutdown(
	timeoutMs = SESSION_SHUTDOWN_BUDGET_MS,
): Promise<void> {
	const settling = new Set<Promise<unknown>>();
	for (const entry of sessions.values()) settling.add(closeSessionResources(entry, timeoutMs));
	for (const [sessionId, entry] of sessions) {
		clearEntryQueue(entry);
		const acceptedResult = entry.toolResponseWaiters.prepareShutdown();
		if (acceptedResult) {
			settling.add(
				acceptedResult
					.catch(() => {})
					.then(async () => {
						if (sessions.get(sessionId) === entry && entry.session.isStreaming) {
							clearEntryQueue(entry);
							await entry.session.abort();
						}
					}),
			);
		}
		if (entry.session.isStreaming && !entry.toolResponseWaiters.hasRecoverableCall()) {
			settling.add(entry.session.abort());
		}
	}
	for (const pending of pendingCascades.values()) {
		for (const cascade of pending) settling.add(cascade);
	}
	if (settling.size === 0) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			Promise.allSettled(settling),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Closes the workspace's session admission, drains in-flight preparations, stops and disposes its live
 * sessions and awaits their child cascades, then runs `teardown` before admission reopens.
 */
export async function closeWorkspaceSessions<T>(
	workspaceId: string,
	teardown: () => Promise<T>,
): Promise<T> {
	workspaceLifecycleGenerations.set(
		workspaceId,
		(workspaceLifecycleGenerations.get(workspaceId) ?? 0) + 1,
	);
	closingWorkspaces.set(workspaceId, (closingWorkspaces.get(workspaceId) ?? 0) + 1);
	try {
		const entries = [...sessions].filter(([, entry]) => entry.workspaceId === workspaceId);
		for (const [, entry] of entries) void closeSessionResources(entry);
		const removals = entries.map(async ([sessionId, entry]) => {
			if (entry.session.isStreaming) await abortEntry(entry, true).catch(() => {});
			await disposeSession(sessionId);
		});
		await Promise.all([
			Promise.allSettled([...(pendingSessionPreparations.get(workspaceId) ?? [])]),
			Promise.all(removals),
		]);
		await Promise.all([...(pendingCascades.get(workspaceId) ?? [])]);
		return await teardown();
	} finally {
		const remainingClosures = (closingWorkspaces.get(workspaceId) ?? 1) - 1;
		if (remainingClosures === 0) closingWorkspaces.delete(workspaceId);
		else closingWorkspaces.set(workspaceId, remainingClosures);
	}
}

export function removeWorkspaceSessions(workspaceId: string, cwd?: string): Promise<void> {
	return closeWorkspaceSessions(workspaceId, async () => {
		removeWorkspaceDelegation(workspaceId);
		removeWorkspaceResourceHistory(workspaceId);
		if (cwd) await purgeDiskSessions(cwd);
	});
}

async function purgeDiskSessions(cwd: string): Promise<void> {
	let infos: Awaited<ReturnType<typeof SessionManager.list>>;
	try {
		infos = await SessionManager.list(cwd);
	} catch {
		return;
	}
	for (const info of infos) {
		if (info.cwd !== cwd) continue;
		rmSync(info.path, { force: true });
		diskSessionCache.forget(info.path);
		try {
			removeSessionStateMetadata(info.id);
		} catch (error) {
			log.warn(`session state metadata was not pruned for ${info.id}`, error);
		}
		forgetGuestChat(info.id);
	}
}

export function deleteSession(sessionId: string, workspaceId: string, cwd: string): Promise<void> {
	const inFlight = deletingSessions.get(sessionId);
	if (inFlight) {
		if (inFlight.workspaceId !== workspaceId)
			return Promise.reject(new Error(`Unknown session: ${sessionId}`));
		return inFlight.done;
	}

	const transaction = runDeleteTransaction(sessionId, workspaceId, cwd);
	const done = transaction.then(
		() => {
			deletingSessions.delete(sessionId);
		},
		(error: unknown) => {
			deletingSessions.delete(sessionId);
			throw error;
		},
	);
	deletingSessions.set(sessionId, { workspaceId, done });
	return done;
}

async function runDeleteTransaction(
	sessionId: string,
	workspaceId: string,
	cwd: string,
): Promise<void> {
	const installedTombstone = !deletedSessions.has(sessionId);
	deletedSessions.set(sessionId, workspaceId);
	let liveEntry: Entry | undefined;
	try {
		await attaching.get(sessionId)?.catch(() => {});
		const entry = sessions.get(sessionId);
		if (entry && entry.workspaceId !== workspaceId) {
			throw new Error(`Unknown session: ${sessionId}`);
		}
		let path: string | undefined;
		if (entry) {
			liveEntry = entry;
			if (entry.session.isStreaming) await abortEntry(entry, true);
			const manager = entry.session.sessionManager;
			if (manager.getSessionId() !== sessionId || manager.getCwd() !== cwd) {
				throw new Error(`Session transcript scope mismatch: ${sessionId}`);
			}
			path = manager.getSessionFile();
			if (manager.isPersisted() && !path) {
				throw new Error(`Persisted session has no transcript path: ${sessionId}`);
			}
		} else {
			path = (await listSessionInfosStrict(cwd)).find(
				(candidate) => candidate.id === sessionId && candidate.cwd === cwd,
			)?.path;
		}
		if (path && existsSync(path)) await trashFile(path);
		if (path) diskSessionCache.forget(path);
	} catch (error) {
		if (installedTombstone) {
			deletedSessions.delete(sessionId);
			const restored = sessions.get(sessionId);
			if (restored) {
				restored.commands.flushCompletions();
				restored.subagents.flushCompletions();
				scheduleSettlementInputs(restored);
				reconcileSubagentUsageInBackground(workspaceId, sessionId);
			}
			publishSessionResourcesChanged(workspaceId, sessionId);
		}
		throw error;
	}
	if (liveEntry && sessions.get(sessionId) === liveEntry) await disposeSession(sessionId);
	try {
		removeSessionStateMetadata(sessionId);
	} catch (error) {
		log.warn(`session state metadata was not pruned for ${sessionId}`, error);
	}
	forgetGuestChat(sessionId);
	publishDeleted({ workspaceId, sessionId });
}
