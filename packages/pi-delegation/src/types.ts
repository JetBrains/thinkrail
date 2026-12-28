import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionContext,
	ExtensionError,
	ExtensionUIContext,
	InlineExtension,
	ModelRegistry,
	ModelRuntime,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

export type RunStatus = "completed" | "error" | "aborted";

export type RunLifecycleStatus = "queued" | "running" | RunStatus;

export interface ChildInfo {
	createdBy: string;
	roleName?: string;
	roleSource?: string;
	detached?: boolean;
	/** Consumer-owned capability record; the core stores it with the frozen info and never reads it. */
	profile?: unknown;
	/** Consumer-owned grouping of sibling runs (a best-of batch); stored with the info, never read. */
	batch?: { id: string; kind: string; label: string };
}

export interface SessionOptions {
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
	tools?: string[];
	excludeTools?: string[];
	systemPrompt?: string;
	contextFiles?: boolean;
	skills?: string[];
	extensions?: boolean;
}

/** Where a child works instead of its parent's cwd: an absolute, existing directory the embedder prepared. */
export interface ChildWorkspace {
	cwd: string;
}

export interface CreateChildSpec {
	parent: string;
	info: ChildInfo;
	origin?:
		| { kind: "fresh" }
		| { kind: "fork"; sourceSessionId: string; entryId?: string }
		| { kind: "fork-captured"; history: CapturedHistory }
		| { kind: "seeded"; digest: string };
	visibility: "hidden" | "listed";
	interactive?: boolean;
	workspace?: ChildWorkspace;
	session?: SessionOptions;
}

export interface RunOptions {
	maxTurns?: number;
	signal?: AbortSignal;
	onUpdate?: (details: DelegationRunDetails) => void;
}

export interface RunOutcome {
	readonly historyEntryId: string | null;
	stopReason?: AssistantMessage["stopReason"];
	status: RunStatus;
	finalText?: string;
	details: DelegationRunDetails;
	errorMessage?: string;
}

export interface SpawnRecord {
	readonly sessionId: string;
	readonly parentSessionId: string;
	readonly scope: string;
	readonly originKind: "fresh" | "fork" | "seeded";
	readonly entryId?: string;
	readonly info: Readonly<ChildInfo>;
	readonly interactive: boolean;
	readonly visibility: "hidden" | "listed";
	readonly createdAt: string;
	readonly sessionFile: string;
	/** 1 = a child of a session this service does not own; a grandchild is 2. */
	readonly depth: number;
	/** The session at the top of this child's lineage (its own parent at depth 1). */
	readonly rootSessionId: string;
}

export interface RunSnapshot {
	status: RunLifecycleStatus;
	task: string;
	details: DelegationRunDetails;
	finalText?: string;
	errorMessage?: string;
	collected: boolean;
}

export interface DelegationRunDetails {
	childSessionId: string;
	roleName?: string;
	roleSource?: string;
	task: string;
	status: RunLifecycleStatus;
	model?: string;
	thinkingLevel?: ThinkingLevel;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		cost: number;
		turns: number;
		contextTokens: number;
	};
	durationMs: number;
	activity?: string;
	abortReason?: string;
}

export interface LineageIds {
	sessionId: string;
	parentSessionId: string;
	rootSessionId: string;
}

export type LifecycleEvent =
	| { type: "child-created"; record: SpawnRecord }
	| ({ type: "run-queued" | "run-started" } & LineageIds)
	| ({ type: "run-progress"; details: DelegationRunDetails } & LineageIds)
	| ({ type: "run-terminal"; outcome: RunOutcome } & LineageIds)
	| ({ type: "child-disposed" } & LineageIds);

export type DelegationErrorCode =
	| "not-implemented"
	| "invalid-combination"
	| "unknown-parent"
	| "already-running"
	| "disposed"
	| "resource-exists"
	| "model-unavailable"
	| "unsupported-auth"
	| "history-unavailable"
	| "invalid-history"
	| "incomplete-history"
	| "source-busy"
	| "invalid-child-record"
	| "child-transcript-unavailable"
	| "invalid-child-transcript"
	| "not-running";

export class DelegationError extends Error {
	readonly code: DelegationErrorCode;

	constructor(code: DelegationErrorCode, message: string) {
		super(message);
		this.name = "DelegationError";
		this.code = code;
	}
}

export interface ChildHandle {
	readonly sessionId: string;
	readonly record: SpawnRecord;
	readonly snapshot: RunSnapshot | undefined;
	runQueued(task: string, opts?: RunOptions): Promise<RunOutcome>;
	runNow(task: string, opts?: RunOptions): Promise<RunOutcome>;
	steer(text: string): Promise<void>;
	/** Cancels this child's descendants first, then its own run, synchronously; the promise may await settlement. */
	abort(reason?: string): Promise<void>;
	dispose(): Promise<void>;
	onEvent(l: (e: LifecycleEvent) => void): () => void;
	collectResult(): RunSnapshot | undefined;
}

export interface DelegationService {
	captureHistory(source: HistoryCaptureSource): Promise<CapturedHistory>;
	registerResource(
		resourceId: string,
		context: ResourceContextInput,
		options?: ResourceDelegationOptions,
	): Promise<ResourceDelegation>;
	createChild(spec: CreateChildSpec): Promise<ChildHandle>;
	/** Live per-parent limit: queued runs start at once on growth; shrinking never stops running ones. */
	setMaxConcurrentPerParent(slots: number): void;
	findChild(sessionId: string): ChildHandle | undefined;
	childrenOf(parentSessionId: string): ChildHandle[];
	onLifecycle(l: (e: LifecycleEvent) => void): () => void;
	disposeChildrenOf(parentSessionId: string): Promise<void>;
}

export type ParentContext = Pick<ExtensionContext, "cwd" | "model" | "thinkingLevel"> &
	Partial<Pick<ExtensionContext, "isProjectTrusted">> & {
		modelRuntime?: ModelRuntime;
		modelRegistry?: ExtensionContext["modelRegistry"];
		/**
		 * Loaded extension files, within the child's trust, that every child loads too: their hooks run, a tool
		 * the child already has or its `tools` name is theirs, any other tool stays out.
		 */
		extensionPaths?: readonly string[];
	};

/** What a host-supplied service needs to act like the child's own session, read at call time. */
export interface ChildView {
	cwd: string;
	sessionFile?: string | undefined;
	model?: { provider: string; id: string } | undefined;
	thinkingLevel?: ThinkingLevel | undefined;
	shellPath?: string | undefined;
	commandPrefix?: string | undefined;
}

export interface ChildAttachmentContext {
	readonly sessionId: string;
	readonly parentSessionId: string;
	readonly rootSessionId: string;
	readonly depth: number;
	readonly info: Readonly<ChildInfo>;
	/** Undefined until the child session is built. */
	view(): ChildView | undefined;
	/** The child's current run signal; undefined while it has no run. */
	runSignal(): AbortSignal | undefined;
}

/** Host extensions for one child: loaded after the curated set, closed after its descendants, before disposal. */
export interface ChildAttachment {
	factories: InlineExtension[];
	close?(): void | Promise<void>;
}

/** Host-wide run slots shared by services: depth 1 waits FIFO, deeper runs start only on a free slot. */
export interface RunLimiter {
	readonly slots: number;
	readonly running: number;
	resize(slots: number): void;
	acquire(): Promise<() => void>;
	tryAcquire(): (() => void) | undefined;
}

export interface ChildUiRequest {
	/** The chat at the top of the tree, at any depth. */
	readonly rootSessionId: string;
	readonly info: Readonly<ChildInfo>;
	/** Aborts once the child's current run is cancelled or the child is disposed; aborted until `createChild` has the child. */
	signal(): AbortSignal;
}

export interface ChildUi {
	context: ExtensionUIContext;
	/** Whether a question would reach somebody now: the child's `ctx.hasUI`. */
	isAvailable(): boolean;
}

export interface DelegationBindings {
	resolveParent?: (sessionId: string) => ParentContext | undefined;
	delegationRoot?: string;
	scope?: string;
	modelRuntime?: ModelRuntime | (() => ModelRuntime | Promise<ModelRuntime>);
	maxConcurrentPerParent?: number;
	childBaseExtensionFactories?: InlineExtension[];
	childExtensionFactories?: InlineExtension[];
	/** Third-party factories an opted-in child loads after the host and resource factories, so those keep their names. */
	childInstalledExtensionFactories?: InlineExtension[];
	buildChildSettings?: (cwd: string, projectTrusted: boolean) => SettingsManager;
	/** Optional host model-admission predicate; defaults to allowing every runtime model. */
	isModelAllowed?: (model: { provider: string; id: string }) => boolean;
	attachChild?: (ctx: ChildAttachmentContext) => readonly ChildAttachment[];
	runLimiter?: RunLimiter;
	/** An extension failed to load or run in a child, at any depth below this session. */
	onExtensionError?: (rootSessionId: string, error: ExtensionError) => void;
	/** Where the hooks of the children ask; absent, they run without a UI. */
	childUi?: (child: ChildUiRequest) => ChildUi;
}

export type HistoryCaptureSource =
	| {
			kind: "session";
			sessionId: string;
			sessionManager: ExtensionContext["sessionManager"];
			cut:
				| { kind: "before-tool-call"; toolCallId: string }
				| { kind: "at-entry"; entryId: string | null };
	  }
	| { kind: "resource-child"; resourceId: string; sessionId: string; entryId: string | null };

export interface CapturedHistory {
	readonly format: "pi-session-branch-v1";
	readonly sourceSessionId: string;
	readonly entryId: string | null;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly jsonl: string;
}

export type ResourceContextInput = {
	cwd: string;
	model?: SessionOptions["model"];
	thinkingLevel?: SessionOptions["thinkingLevel"];
	isProjectTrusted?: () => boolean;
} & (
	| { kind: "runtime"; modelRuntime: ModelRuntime }
	| { kind: "registry"; modelRegistry: ModelRegistry }
);

export interface ResourceDelegationOptions {
	maxConcurrent?: number;
	childExtensionFactories?: InlineExtension[];
}

export type ResourceSpawnRecord = Omit<
	SpawnRecord,
	"parentSessionId" | "depth" | "rootSessionId"
> & {
	readonly resourceId: string;
};
export type ResourceChildBirth = Readonly<Omit<ResourceSpawnRecord, "sessionFile">>;
export type ResourceChildHandle = Pick<
	ChildHandle,
	"sessionId" | "runQueued" | "steer" | "abort" | "dispose"
> & {
	readonly record: ResourceSpawnRecord;
};

export interface ResourceDelegation {
	validateModels(models: Array<NonNullable<SessionOptions["model"]>>): Promise<void>;
	createChild(spec: Omit<CreateChildSpec, "parent">): Promise<ResourceChildHandle>;
	reopenChild(spec: {
		birth: ResourceChildBirth;
		session: SessionOptions;
	}): Promise<ResourceChildHandle>;
	release(): Promise<void>;
}
