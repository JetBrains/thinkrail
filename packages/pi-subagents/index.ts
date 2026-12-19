import { createSubagentsExtension } from "./src/extension";

export { BUILTIN_AGENTS } from "./src/builtins";
export {
	type CloneRepoToolOptions,
	cloneRepoUrlViolation,
	createCloneRepoTool,
} from "./src/cloneRepo";
export {
	type AgentDefinition,
	type DiscoverOptions,
	discoverAgentDefinitions,
	parseAgentDefinition,
} from "./src/definitions";
export {
	type CompletionDelivery,
	createSubagents,
	createSubagentsExtension,
	type FindingsContract,
	type FindingsReport,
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
	type UserRunRequest,
} from "./src/extension";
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
	createPlanTool,
	type PlanToolOptions,
	type PlanWrite,
	type SubagentPlan,
} from "./src/planArtifact";
export {
	type Access,
	type AgentNames,
	type Allowance,
	type Ask,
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
} from "./src/profile";
export { createReadOnlyBashGuard, readOnlyCommandViolation } from "./src/readOnlyBash";
export type { SubagentReviewLoop } from "./src/reviewLoop";

export default createSubagentsExtension();
