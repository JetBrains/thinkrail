import type {
	BreakdownEdit,
	ChatContinuation,
	ChatHandoffDetails,
	ContinueInWorkspaceRequestDetails,
	DelegateParallelArgs,
	McpReadOutputResult,
	ParallelBreakdown,
	WireModel,
} from "@thinkrail/contracts";
import { type ComponentType, createContext, useContext } from "react";
import type { ResourceTarget } from "./resources";

export interface ChatRevealOptions {
	block: "start" | "nearest";
	provenance: "automatic-attention" | "user-navigation";
	runway: "preserve" | "release";
	stability: "none" | "bounded";
	topInset?: number;
}

export type ResultTarget = ResourceTarget;

export interface WorkspaceChatTarget {
	workspaceId: string;
	projectId: string;
	sessionId?: string | undefined;
}

export interface ChatActions {
	cancelAutomaticReveal: () => void;
	focusComposer: () => void;
	focusToolCall: (toolCallId: string) => void;
	mayClaimFocus: (toolCallId: string) => boolean;
	landingChord: string;
	openSubagentTranscript: (childSessionId: string, roleName?: string) => void;
	/** Opens a batch's tab (Compare or Integration); `name` names it before the batch is read. */
	openBatch?: ((batchId: string, name?: string) => void) | undefined;
	/** v160: the host's evaluation of a `delegate_parallel` breakdown with the user's edits. */
	checkBreakdown?:
		| ((args: DelegateParallelArgs, edits?: BreakdownEdit[]) => Promise<ParallelBreakdown>)
		| undefined;
	/** v160: opens the Integration tab of the batch a `delegate_parallel` call started. */
	openParallelBatch?: ((toolCallId: string) => void) | undefined;
	prefillComposer?: ((text: string) => void) | undefined;
	respondToTool: (toolCallId: string, response: unknown) => Promise<void>;
	resultOpener: (target: ResultTarget) => (() => void) | undefined;
	revealChatElement: (element: HTMLElement, options: ChatRevealOptions) => void;
	readMcpOutput?: ((toolCallId: string) => Promise<McpReadOutputResult>) | undefined;
	openMcpSettings?: (() => void) | undefined;
	openProviderSettings?: (() => void) | undefined;
	openWorkspacesSettings?: (() => void) | undefined;
	disableServerFallback?: (() => Promise<void>) | undefined;
	findModel?: ((ref: string) => WireModel | null) | undefined;
	/** Continue in workspace: the host-owned phase of an operation, where it went, and how to ask again. */
	continuationOf?: ((operationId: string) => ChatContinuation | undefined) | undefined;
	retryContinuation?: ((details: ContinueInWorkspaceRequestDetails) => void) | undefined;
	openHandoffSource?: ((details: ChatHandoffDetails) => void) | undefined;
	openWorkspace?: ((target: WorkspaceChatTarget) => void) | undefined;
	/** Opens another chat of this workspace, such as a peer chat or the chat that started this peer. */
	openChat?: ((sessionId: string) => void) | undefined;
	WorkspaceName?: ComponentType<{ workspaceId: string; fallback: string }> | undefined;
}

export const ChatActionsContext = createContext<ChatActions | null>(null);

export function useChatActions(): ChatActions | null {
	return useContext(ChatActionsContext);
}
