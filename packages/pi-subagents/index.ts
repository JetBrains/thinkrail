import { createSubagentsExtension } from "./src/extension";

export {
	AGENT_NAME_PATTERN,
	type AgentAuthoring,
	type AgentDraft,
	agentNameProblem,
	authorAgentDefinition,
	describeAgentSchema,
	draftOf,
	formatAgentDefinition,
	normalizeDraft,
} from "./src/authoring";
export { BUILTIN_AGENTS } from "./src/builtins";
export {
	type ClaudeAgentImport,
	type DroppedField,
	translateClaudeAgent,
} from "./src/claudeImport";
export {
	type CloneRepoToolOptions,
	cloneRepoUrlViolation,
	createCloneRepoTool,
} from "./src/cloneRepo";
export {
	type AgentDefinition,
	type AgentDefinitionDir,
	type AgentFile,
	type AgentFileSource,
	type AgentInspection,
	type AgentListing,
	type AgentProblem,
	type AgentProblemCode,
	agentDefinitionDirs,
	type DiscoverOptions,
	discoverAgentDefinitions,
	inspectAgentDefinition,
	listAgentDefinitions,
	MAX_AGENT_FILE_BYTES,
	parseAgentDefinition,
	TOO_LARGE_PROBLEM,
} from "./src/definitions";
export {
	batchTreeBudget,
	type CompletionDelivery,
	createSubagents,
	createSubagentsExtension,
	type FindingsContract,
	type FindingsReport,
	type OwnerNotice,
	SUBAGENT_BUDGET_MESSAGE,
	SUBAGENT_COMPLETION_MESSAGE,
	SUBAGENT_USER_RUN_MESSAGE,
	type SubagentCompletionDetails,
	type SubagentNode,
	SubagentStartError,
	type SubagentStartErrorCode,
	type Subagents,
	type SubagentsExtensionOptions,
	type SubagentUserRunDetails,
	subagentsChildAttachment,
	USER_RUN_CREATED_BY,
	type UserRunAdmission,
	type UserRunBatch,
	type UserRunRequest,
} from "./src/extension";
export { globProblem, matchesGlob } from "./src/glob";
export {
	type AgentApplyRequest,
	APPLY_CHANGES_TOOL,
	createIsolationGuard,
	type IsolatedBatch,
	type IsolatedBatchHandle,
	type IsolatedWorkspace,
	type IsolationProvider,
	type IsolationRequest,
	writesInside,
} from "./src/isolation";
export type { LedgerState, TreeBudget } from "./src/ledger";
export {
	buildChildSystemPrompt,
	RECURSION_GUARD_TOOLS,
	resolveModelRef,
	type SpawnMapping,
	toSpawnMapping,
} from "./src/mapping";
export {
	type ModelTier,
	type ModelVendorPreference,
	modelVendor,
	pickTierModel,
	type TierCandidate,
	type TierChoice,
	type TierRequest,
} from "./src/modelTiers";
export {
	type BreakdownApprover,
	type BreakdownBudget,
	type BreakdownEdit,
	type BreakdownOutcome,
	type BreakdownOverlap,
	type BreakdownPart,
	type BreakdownResponse,
	DELEGATE_PARALLEL_TOOL,
	findOverlaps,
	outOfBounds,
	PARALLEL_LABELS,
	PARALLEL_PARTS,
	type ParallelBreakdown,
	type ParallelInput,
	type ParallelPartInput,
	parallelAvailable,
	readBreakdownResponse,
	readParallelInput,
} from "./src/parallel";
export {
	MAX_PEER_REPORT_CHARS,
	PEER_NOTIFY_POLICIES,
	PEER_REPORT_MESSAGE,
	type PeerHost,
	type PeerNode,
	type PeerNotify,
	type PeerOutcome,
	type PeerReport,
	type PeerReportDetails,
	type PeerStart,
	type PeerState,
	type PeerStatus,
	type PeerTask,
	peerReportText,
} from "./src/peers";
export {
	createPlanTool,
	type PlanToolOptions,
	type PlanWrite,
	type SubagentPlan,
} from "./src/planArtifact";
export {
	type LoweredField,
	type LoweredValue,
	type PreviewModel,
	type PreviewOptions,
	previewSubagent,
	type SubagentPreview,
} from "./src/preview";
export {
	ACCESS_LEVELS,
	type Access,
	type AgentNames,
	type Allowance,
	ANSWER_SUBAGENT_TOOL,
	ASK_TOOLS,
	type Ask,
	BACKGROUND_COMMAND_TOOL,
	type CapabilityProfile,
	type Ceiling,
	childAllowance,
	definitionProfile,
	deriveTools,
	isNodeProfile,
	type NodeProfile,
	READ_ONLY_TOOLS,
	type Relation,
	resolveProfile,
	rootAllowance,
	SUBAGENT_TOOLS,
	writes,
} from "./src/profile";
export {
	MAX_QUESTION_OPTIONS,
	NO_ANSWER_TEXT,
	type QuestionAnswerer,
	type QuestionAsk,
	type QuestionBook,
	type QuestionErrorCode,
	type QuestionOrigin,
	type QuestionRoute,
	type QuestionState,
	questionBookFor,
	SUBAGENT_QUESTION_MESSAGE,
	type SubagentQuestion,
	type SubagentQuestionDetails,
	SubagentQuestionError,
	type UserChannel,
	type UserReply,
} from "./src/questions";
export {
	createProfileBashGuard,
	createReadOnlyBashGuard,
	readOnlyCommandViolation,
} from "./src/readOnlyBash";
export type { SubagentReviewLoop } from "./src/reviewLoop";
export { AGENT_TEMPLATES } from "./src/templates";
export { armTimeLimit } from "./src/timeLimit";

export default createSubagentsExtension();
