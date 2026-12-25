export type { AgentEvent, AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
export type {
	AssistantMessage,
	AssistantMessageEvent,
	ImageContent,
	Message,
	Model,
	StopReason,
	TextContent,
	ThinkingContent,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "@earendil-works/pi-ai";

import type { AgentEvent, AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
	AssistantMessage,
	ImageContent,
	Model,
	StopReason,
	SystemMessage,
	TextContent,
	ToolResultMessage,
	UserMessage,
} from "@earendil-works/pi-ai";
import type { ProviderAuthKind, ProviderWarning } from "./domain";
import type { GuestApproval } from "./share";

const NON_EXECUTABLE_TOOL_CALL_STOP_REASONS: ReadonlySet<string> = new Set([
	"error",
	"aborted",
	"length",
]);

export function assistantToolCallsAreExecutable(stopReason: string | undefined): boolean {
	return stopReason === undefined || !NON_EXECUTABLE_TOOL_CALL_STOP_REASONS.has(stopReason);
}

export type WireModel = Pick<
	Model<string>,
	"id" | "name" | "provider" | "contextWindow" | "reasoning"
> & {
	thinkingLevels: ThinkingLevel[];
	/** Per-million-token list prices; absent from hosts older than the picker-metadata protocol. */
	cost?: { input: number; output: number };
	/** Accepted input modalities; absent from hosts older than the picker-metadata protocol. */
	input?: Model<string>["input"];
	/** How the model's provider is connected — decides whether `cost` is what the user pays. */
	auth?: WireModelAuth;
};

export interface WireModelAuth {
	kind: ProviderAuthKind;
	/** Account, plan, or variable name behind the connection (e.g. `ANTHROPIC_API_KEY`), when pi knows it. */
	detail?: string;
}

/** `WireModel` identity is `{provider, id}`; every other field is a catalog snapshot that may lag. */
export function sameModel(
	a: Pick<WireModel, "provider" | "id"> | null | undefined,
	b: Pick<WireModel, "provider" | "id"> | null | undefined,
): boolean {
	return !!a && !!b && a.provider === b.provider && a.id === b.id;
}

export interface RefreshedModels {
	models: WireModel[];
	complete: boolean;
}

export interface AgentSettlement {
	stopReason: StopReason;
	errorMessage?: string;
}

export type SessionInputKind = "tool-response" | "dialog";

export type SessionInputState =
	| { interactionId: string; kind: "tool-response"; toolCallId: string; blocksTurn?: true }
	| {
			interactionId: string;
			kind: "dialog";
			request: Extract<ExtUiRequest, { kind: "select" | "confirm" | "input" | "editor" }>;
	  };

export type SessionCompletion =
	| { completionId: string; outcome: "succeeded" | "interrupted" | "cancelled" }
	| { completionId: string; outcome: "failed"; failure: "error" | "length" };

export interface SessionState {
	execution: "idle" | "running";
	runId: string | null;
	needsInput: SessionInputState | null;
	completion: SessionCompletion | null;
	completionUnread: boolean;
	queuedCount: number;
	backgroundWork: boolean;
	settleBusy?: true;
	/** The session waits for a dialog this connection may not answer, e.g. the owner's approval of a guest's command. */
	awaitingOther?: true;
}

export function isSessionWorking(state: SessionState): boolean {
	return state.execution === "running" || state.backgroundWork === true;
}

export function isSessionActivelyWorking(state: SessionState): boolean {
	if (state.backgroundWork || state.awaitingOther || state.needsInput?.kind === "dialog")
		return true;
	return state.execution === "running" && state.needsInput?.blocksTurn !== true;
}

export function blocksWorkspaceSettle(state: SessionState): boolean {
	return state.settleBusy === true || isSessionActivelyWorking(state);
}

export function canMarkCompletionUnread(state: SessionState): boolean {
	return (
		!isSessionWorking(state) &&
		state.needsInput === null &&
		state.completion !== null &&
		state.completion.outcome !== "cancelled" &&
		!state.completionUnread
	);
}

type WithWireMessage<E> = E extends { message: AgentMessage }
	? Omit<E, "message" | "toolResults"> & { message: WireAgentMessage } & (E extends {
				toolResults: unknown;
			}
				? { toolResults: WireToolResultMessage[] }
				: unknown)
	: E;

export type PiEvent =
	| WithWireMessage<Exclude<AgentEvent, { type: "agent_end" }>>
	| { type: "agent_end"; messages: WireAgentMessage[]; willRetry: boolean }
	| { type: "agent_settled"; terminal: AgentSettlement | null }
	| {
			type: "queue_update";
			steering: readonly string[];
			followUp: readonly string[];
			hasImages?: true;
	  }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "session_info_changed"; name: string | undefined }
	| { type: "entry_appended"; entryType: string }
	| { type: "thinking_level_changed"; level: ThinkingLevel }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionEndResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| {
			type: "auto_retry_start";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "summarization_retry_scheduled";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" }
	| {
			type: "summarization_retry_attempt_start";
			source: "compaction";
			reason: "manual" | "threshold" | "overflow";
	  }
	| { type: "summarization_retry_finished" }
	| { type: "bash_execution_update"; id?: string; delta: string };

export interface CompactionEndResult {
	tokensBefore: number;
	estimatedTokensAfter?: number;
}

export interface SessionEventPayload {
	sessionId: string;
	event: PiEvent;
}

export interface ContextUsage {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

export interface SessionStats {
	sessionId: string;
	totalMessages: number;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
	cost: number;
	contextUsage?: ContextUsage;
}

export type ContextCategoryId =
	| "system"
	| "tools"
	| "skills"
	| "projectContext"
	| "user"
	| "assistant"
	| "toolResults"
	| "summary";

export interface ContextBreakdownItem {
	label: string;
	tokens: number;
}

export interface ContextBreakdownCategory {
	id: ContextCategoryId;
	tokens: number;
	count: number;
	items: ContextBreakdownItem[];
}

export interface ContextBreakdown {
	sessionId: string;
	model: { provider: string; id: string; name: string } | null;
	contextWindow: number | null;
	usedTokens: number;
	exact: boolean;
	autoCompact: { reserveTokens: number; thresholdTokens: number } | null;
	freeTokens: number | null;
	bufferTokens: number | null;
	categories: ContextBreakdownCategory[];
}

export type QueueLane = "steering" | "followUp";

export interface SessionQueueState {
	steering: readonly string[];
	followUp: readonly string[];
	hasImages?: true;
}

export interface QueuedMessageContent {
	text: string;
	images?: readonly ImageContent[];
}

export interface SessionQueueContent {
	steering: readonly QueuedMessageContent[];
	followUp: readonly QueuedMessageContent[];
}

export interface RemovedQueuedMessage {
	removed: QueuedMessageContent | null;
	queue: SessionQueueState;
}

export interface SessionSummary {
	sessionId: string;
	workspaceId: string;
	title: string;
	firstPrompt?: string;
	model: WireModel | null;
	thinkingLevel: ThinkingLevel;
	isStreaming: boolean;
	messageCount: number;
	updatedAt: number;
	live: boolean;
	openTodos?: number;
	lastSettlement?: AgentSettlement | null;
	queue?: SessionQueueState;
	state?: SessionState;
}

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandSourceInfo {
	path: string;
	source: string;
	scope: "user" | "project" | "temporary";
	origin: "package" | "top-level";
	baseDir?: string;
}

export type SlashArgumentCompletion = "pull-request";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SlashCommandSourceInfo;
	/** v133: what the argument after the command is, so a prompt can offer candidates for it. */
	argumentCompletion?: SlashArgumentCompletion;
}

export type SkillDecision = "load" | "untrusted" | "pending-ack" | "disabled";

export interface SkillCatalogEntry {
	name: string;
	description?: string;
	sourceInfo: SlashCommandSourceInfo;
	gated: boolean;
	plugin?: string;
	group: string;
	decision: SkillDecision;
	/** pi's `disable-model-invocation`: callable only as `/skill:`, never listed in the prompt. */
	manualOnly?: boolean;
}

/** The tool call a dialog is about; absent when it is not tied to one (a command, startup, parallel calls). */
interface ExtUiDialogAnchor {
	toolCallId?: string;
	/** The input that call will run with, as the asking host saw it — shown in full inside the prompt. */
	toolInput?: Record<string, unknown>;
	/** What a connection needs on the chat to see and answer it; absent, `write` (anyone who may prompt). */
	answerAccess?: "execute" | "admin";
	/** The guest tool approval: a select over `GUEST_APPROVAL_OPTIONS`. */
	guestApproval?: GuestApproval;
}

export type ExtUiRequest =
	| ({
			id: string;
			sessionId: string;
			kind: "select";
			title: string;
			options: string[];
	  } & ExtUiDialogAnchor)
	| ({
			id: string;
			sessionId: string;
			kind: "confirm";
			title: string;
			message: string;
	  } & ExtUiDialogAnchor)
	| ({
			id: string;
			sessionId: string;
			kind: "input";
			title: string;
			placeholder?: string;
	  } & ExtUiDialogAnchor)
	| ({
			id: string;
			sessionId: string;
			kind: "editor";
			title: string;
			prefill?: string;
	  } & ExtUiDialogAnchor)
	| {
			id: string;
			sessionId: string;
			kind: "notify";
			message: string;
			level: "info" | "warning" | "error";
	  }
	| { id: string; sessionId: string; kind: "setStatus"; key: string; text: string | null }
	| { id: string; sessionId: string; kind: "setWidget"; key: string; content: string[] | null }
	| { id: string; sessionId: string; kind: "setTitle"; title: string }
	| { id: string; sessionId: string; kind: "setEditorText" | "pasteToEditor"; text: string }
	| { id: string; sessionId: string; kind: "notice"; notice: ProviderWarning }
	| { id: string; sessionId: string; kind: "dismiss" };

export interface ExtUiResponse {
	id: string;
	value: string | boolean | null;
}

export interface ToolResponsePendingDetails {
	kind: "ack";
}

export interface ToolResponseDetails {
	toolCallId: string;
	response: unknown;
}

export interface RefImage {
	type: "image";
	mimeType: string;
	ref: string;
	width?: number;
	height?: number;
}

export type WireImage = RefImage | ImageContent;

/** Who sent a message or answered a question, from the chat's `thinkrail-author` entries. */
export interface MessageAuthor {
	personId: string;
	name: string;
	deviceId?: string;
	/** The device's name when the message was sent. */
	device?: string;
}

export type WireUserMessage = Omit<UserMessage, "content"> & {
	content: string | (TextContent | WireImage)[];
	/** The person who sent it, when the host knows one. */
	author?: MessageAuthor;
};

export type WireToolResultMessage = Omit<ToolResultMessage, "content"> & {
	content: (TextContent | WireImage)[];
	/** The person whose answer (to a question or a dialog on this call) the result carries. */
	answeredBy?: MessageAuthor;
};

export type WireMessage =
	| SystemMessage
	| WireUserMessage
	| AssistantMessage
	| WireToolResultMessage;

export function isRefImage(image: WireImage): image is RefImage {
	return "ref" in image && typeof image.ref === "string";
}

export interface WireCustomMessage<T = unknown> {
	role: "custom";
	customType: string;
	content: string | (TextContent | WireImage)[];
	display: boolean;
	details?: T;
	/** On a tool response: the person who answered. */
	answeredBy?: MessageAuthor;
	timestamp: number;
}

export interface WireCompactionSummary {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

export type TranscriptMessage = WireMessage | WireCustomMessage | WireCompactionSummary;

export interface WireBranchSummary {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

export interface WireBashExecution {
	role: "bashExecution";
	command: string;
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	truncated: boolean;
	fullOutputPath?: string;
	timestamp: number;
	excludeFromContext?: boolean;
}

export type WireAgentMessage = TranscriptMessage | WireBranchSummary | WireBashExecution;

const TRANSCRIPT_MESSAGE_ROLES: ReadonlySet<string> = new Set([
	"user",
	"assistant",
	"toolResult",
	"custom",
	"compactionSummary",
]);

export function isTranscriptMessageRole(role: string): boolean {
	return TRANSCRIPT_MESSAGE_ROLES.has(role);
}
