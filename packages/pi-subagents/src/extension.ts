import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionFactory,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	type ChildAttachment,
	type ChildAttachmentContext,
	type ChildHandle,
	createDelegationService,
	DEFAULT_SCOPE,
	type DelegationRunDetails,
	type DelegationService,
	defaultDelegationRoot,
	deriveChildSessionFile,
	type RunOutcome,
	type RunSnapshot,
	type RunStatus,
} from "pi-delegation";
import { Type } from "typebox";
import { createCloneRepoTool } from "./cloneRepo";
import { type AgentDefinition, discoverAgentDefinitions, MAX_MINUTES_LIMIT } from "./definitions";
import {
	APPLY_CHANGES_TOOL,
	createIsolationGuard,
	type IsolatedBatchHandle,
	type IsolatedWorkspace,
	type IsolationProvider,
} from "./isolation";
import {
	budgetNotice,
	describeSpend,
	type LedgerBook,
	type LedgerState,
	ledgerBookFor,
	type TreeBudget,
} from "./ledger";
import { toSpawnMapping } from "./mapping";
import { pickTierModel, type TierCandidate, type TierChoice, type TierRequest } from "./modelTiers";
import {
	type BreakdownApprover,
	type BreakdownEdit,
	type BreakdownOutcome,
	type BreakdownPart,
	type BreakdownResponse,
	breakdownText,
	DELEGATE_PARALLEL_TOOL,
	editedParts,
	findOverlaps,
	listBaseFiles,
	ownedCount,
	PARALLEL_DESCRIPTION,
	PARALLEL_LABELS,
	PARALLEL_PARAMETERS,
	type ParallelBreakdown,
	parallelAvailable,
	partTask,
	readParallelInput,
} from "./parallel";
import {
	PEER_NOTIFY_POLICIES,
	PEER_REPORT_MESSAGE,
	type PeerHost,
	type PeerNode,
	type PeerNotify,
	type PeerReport,
	type PeerReportDetails,
	peerBrief,
	peerReportText,
	peerStatusText,
	peerTaskText,
	peerTitle,
} from "./peers";
import { createPlanTool, planWrittenBy, type SubagentPlan } from "./planArtifact";
import {
	type AgentNames,
	type Allowance,
	type AllowanceSource,
	ANSWER_SUBAGENT_TOOL,
	ASK_TOOLS,
	type CapabilityProfile,
	type Ceiling,
	childAllowance,
	type DeriveToolsOptions,
	definitionProfile,
	deriveTools,
	describeAgents,
	describeAllowance,
	isNodeProfile,
	isolationUnavailable,
	type NodeProfile,
	type ProfileRequest,
	PURE_PI_CEILING,
	resolveProfile,
	resumeRefusal,
	rootAllowance,
	SUBAGENT_TOOLS,
	scaleBudget,
	THOROUGHNESS_LEVELS,
	type Thoroughness,
	writes,
} from "./profile";
import {
	MAX_QUESTION_OPTIONS,
	overrideText,
	type QuestionBook,
	questionBookFor,
	questionDetails,
	questionText,
	SUBAGENT_QUESTION_MESSAGE,
	type SubagentQuestion,
	type UserReply,
} from "./questions";
import { createReadOnlyBashGuard } from "./readOnlyBash";
import {
	type ReviewLoopBook,
	type ReviewRound,
	reviewLoopsFor,
	roundsRefusal,
	type SubagentReviewLoop,
} from "./reviewLoop";
import { THINKING_LEVELS } from "./thinking";
import { armTimeLimit } from "./timeLimit";

export const SUBAGENT_COMPLETION_MESSAGE = "subagent-completion";

export const SUBAGENT_BUDGET_MESSAGE = "subagent-budget";

export const SUBAGENT_USER_RUN_MESSAGE = "subagent-user-run";

export const USER_RUN_CREATED_BY = "user";

export type CompletionDelivery = "wake" | "run" | "appended";

export type SubagentCompletionDetails = DelegationRunDetails & {
	delivery?: CompletionDelivery;
	startedBy?: "user";
	plan?: SubagentPlan;
	reviewLoop?: SubagentReviewLoop;
};

export interface FindingsReport {
	spawnerSessionId: string;
	topLevel: boolean;
	childSessionId: string;
	roleName: string;
	status: RunStatus;
	finalText: string | undefined;
	loop: SubagentReviewLoop;
	startedBy?: "user";
}

export interface FindingsContract {
	instruction: string;
	rounds(): number;
	onReport(report: FindingsReport): Promise<string | undefined>;
}

export interface SubagentUserRunDetails {
	childSessionId: string;
	roleName: string;
	task: string;
}

export interface UserRunRequest {
	agent: string;
	task: string;
	model?: string;
	/** A call value for the run's access, checked against the user's ceiling like a model's call. */
	access?: "isolated";
	/** A member of an embedder's batch: no launch notice, no delivered result, one shared ledger and base. */
	batch?: UserRunBatch;
}

export type UserRunAdmission = Pick<UserRunRequest, "agent" | "access">;

/**
 * The batch a user run belongs to (a best-of candidate). Its id is the isolated base key; its members
 * share one ledger whose turn budget is `size` × the preset's turns, capped at the tree maximum.
 */
export interface UserRunBatch {
	id: string;
	kind: string;
	label: string;
	size: number;
}

/** A batch's tree budget: `size` runs of `turns` each, never above what the user lets a tree raise to. */
export function batchTreeBudget(
	tree: TreeBudget,
	size: number,
	turns: number | undefined,
): TreeBudget {
	if (tree.turns === undefined || turns === undefined) return tree;
	return { ...tree, turns: Math.min(size * turns, Math.max(tree.turnsMax ?? 0, tree.turns)) };
}

export type SubagentStartErrorCode = "refused" | "not-ready";

export class SubagentStartError extends Error {
	readonly code: SubagentStartErrorCode;

	constructor(code: SubagentStartErrorCode, message: string) {
		super(message);
		this.name = "SubagentStartError";
		this.code = code;
	}
}

const NOT_READY = "This chat cannot start a subagent right now; try again once it has loaded.";

const PART_STOPPED = "The batch was stopped before this part started.";

const PARALLEL_BATCH_KIND = "parallel";

const CREATED_BY = {
	tool: "tool:Agent",
	user: USER_RUN_CREATED_BY,
	part: `tool:${DELEGATE_PARALLEL_TOOL}`,
} as const;

const BREAKDOWN_PENDING_TEXT =
	"The breakdown is shown to the user. This turn ends here; their decision (or their own reply) arrives as the next user message. Do not start any part until it arrives.";

function rejectedText(reason: string | undefined): string {
	const why = reason?.trim();
	return `The user rejected the breakdown${why ? `: ${why}` : "."} Nothing was started. Do not propose the same parts again; ${why ? "address what they said" : "ask the user how to proceed, or do the work another way"}.`;
}

function overlapPairs(breakdown: ParallelBreakdown): string {
	return breakdown.overlaps
		.map((overlap) => `${overlap.labels.join(" and ")} (${overlap.files.join(", ")})`)
		.join("; ");
}

function overlapText(breakdown: ParallelBreakdown): string {
	return `Nothing was started: parts still own the same files — ${overlapPairs(breakdown)}. Call ${DELEGATE_PARALLEL_TOOL} again so that no file belongs to two parts.`;
}

function startedText(
	breakdown: ParallelBreakdown,
	batchId: string,
	held: boolean,
	agentApplies: boolean,
	raisedTo: number | undefined,
): string {
	const parts = breakdown.parts.map((part) => `${part.label} "${part.title}"`).join(", ");
	const raised =
		raisedTo !== undefined ? ` The request's subagent turn budget is now ${raisedTo}.` : "";
	const reports = held
		? `Their reports do not arrive one by one: once every part has finished, the user applies them in order${agentApplies ? ` (or you do, with ${APPLY_CHANGES_TOOL} and session_id "${batchId}")` : ""}, and you then get one message with each part's report and the integration checks, to integrate the parts.`
		: "Each part's report is delivered to you when it finishes; its changes stay in its own worktree until they are applied.";
	return `The user approved ${breakdown.parts.length} parts as batch ${batchId}: ${parts}. They start one at a time, each in its own worktree.${raised} ${reports} Answer their questions when they ask; otherwise end your turn to wait.`;
}

const MAX_RESULT_CHARS = 50_000;

export interface SubagentsExtensionOptions {
	service?: DelegationService;
	delegationRoot?: string;
	scope?: string;
	isEnabled?: () => boolean;
	isAgentEnabled?: (name: string) => boolean;
	canDeliverCompletion?: () => boolean;
	availableModels?: (ctx: ExtensionContext) => readonly TierCandidate[];
	modelTier?: (ctx: ExtensionContext, request: TierRequest) => TierChoice | undefined;
	checks?: (ctx: ExtensionContext) => readonly string[];
	planDir?: (ctx: ExtensionContext) => string;
	ceiling?: () => Ceiling;
	readOnlyTools?: readonly string[];
	readOnlyBashGuard?: boolean;
	findingsContract?: () => FindingsContract | undefined;
	/** Set for the owner a child loads to spawn its own subagents. */
	node?: SubagentNode;
	/** The embedder's peer chats; absent = `relation: "peer"` is refused. */
	peerHost?: PeerHost;
	/** Set for the owner of a peer chat: its rights cap what it starts. */
	peer?: PeerNode;
	/** The embedder's isolated workspaces; absent = `access: "isolated"` is refused. */
	isolation?: IsolationProvider;
	/** The embedder's breakdown card for `delegate_parallel`; absent = the session's `ctx.ui.confirm`. */
	approveBreakdown?: BreakdownApprover;
}

export interface SubagentNode {
	sessionId: string;
	profile: CapabilityProfile;
	depth: number;
	ledgerId?: string;
	runSignal?: () => AbortSignal | undefined;
}

export interface Subagents {
	extension: ExtensionFactory;
	flushCompletions(options?: { atTurnEnd?: boolean }): void;
	startForUser(request: UserRunRequest): Promise<{ childSessionId: string }>;
	/** Refuses as `startForUser` would, before any child or workspace exists. */
	checkForUser(request: UserRunAdmission): Promise<void>;
	/** Evaluates a `delegate_parallel` breakdown (with the user's edits) as the tool would before approval. */
	checkBreakdown(input: unknown, edits?: readonly BreakdownEdit[]): Promise<ParallelBreakdown>;
	/** The embedder's non-waking notice to the parent, held and delivered with the owner's own notices. */
	notify(notice: OwnerNotice): void;
	dispose(): void;
}

function discoverFor(ctx: ExtensionContext): AgentDefinition[] {
	return discoverAgentDefinitions({
		cwd: ctx.cwd,
		agentDir: getAgentDir(),
		includeProject: ctx.isProjectTrusted(),
	});
}

const THOROUGHNESS_TASK: Record<Thoroughness, string> = {
	quick:
		"Thoroughness: quick. Make a fast, targeted pass: check the most likely places first and report as soon as you can answer.",
	medium: "Thoroughness: medium. Balance speed and coverage.",
	"very thorough":
		"Thoroughness: very thorough. Search broadly across locations and naming conventions, and confirm findings before reporting.",
};

function withThoroughness(task: string, thoroughness: Thoroughness | undefined): string {
	return thoroughness === undefined ? task : `${task}\n\n${THOROUGHNESS_TASK[thoroughness]}`;
}

function modelText(d: AgentDefinition): string {
	if (d.model !== undefined) return `pinned ${d.model}`;
	if (d.modelTier === undefined && d.modelVendor === undefined) return "parent unless set";
	const vendor = d.modelVendor === "other" ? ", another vendor" : "";
	return `${d.modelTier ?? "strongest"} tier${vendor} unless set`;
}

function relationText(d: AgentDefinition, relation: CapabilityProfile["relation"]): string {
	if (d.relation === "auto") return "; relation: auto (fork from a top-level chat, worker below)";
	const only = d.relations?.length === 1 ? ` only` : "";
	return relation === "fork" || only ? `; relation: ${relation}${only}` : "";
}

function agentLine(d: AgentDefinition, derive: DeriveToolsOptions): string {
	const profile = definitionProfile(d);
	const thinking = d.thinking === undefined ? "" : `; thinking: ${d.thinking} (overrides suffix)`;
	const { tools } = deriveTools(
		{ ...profile, spawn: { ...profile.spawn, depth: 0 }, backgroundCommands: false },
		d.tools,
		{ ...derive, keepBase: d.access === undefined },
	);
	const bashText =
		profile.access === "verify"
			? "bash (read-only commands and project checks)"
			: "bash (read-only commands)";
	const toolText =
		tools
			?.map((tool) => (tool === "bash" && !writes(profile.access) ? bashText : tool))
			.join(", ") ?? "pi defaults: read, bash, edit, write";
	const { depth, agents } = profile.spawn;
	const spawns =
		depth === 0 ? "none" : `${depth} level${depth === 1 ? "" : "s"} (${describeAgents(agents)})`;
	const background = profile.backgroundCommands ? "on" : "off";
	const cap = d.maxPerRequest === undefined ? "" : `; at most ${d.maxPerRequest} per request`;
	const asks =
		profile.ask === "none" ? "" : `; may ask ${profile.ask === "user" ? "the user" : "you"}`;
	return `- "${d.name}" (${d.source}): ${d.description} [model: ${modelText(d)}${thinking}${relationText(d, profile.relation)}; access: ${profile.access}; spawns: ${spawns}; background commands: ${background}${cap}${asks}; tools: ${toolText}]`;
}

function agentListLines(definitions: AgentDefinition[], derive: DeriveToolsOptions): string {
	return definitions.map((d) => agentLine(d, derive)).join("\n");
}

function userOnlyRefusal(name: string): string {
	return `Refused: "${name}" can only be started by the user; it is not available to the Agent tool. Do not retry; do the step yourself or ask the user to start it.`;
}

function userRunText(details: SubagentUserRunDetails): string {
	return `The user started the "${details.roleName}" subagent (${details.childSessionId}) in the background with this task:\n\n${details.task}\n\nIts report is delivered to you when it finishes; get_subagent_result reads its status before that.`;
}

function yieldText(roleName: string, childSessionId: string, question: SubagentQuestion): string {
	return `Subagent "${roleName}" (${childSessionId}) stopped to ask you a question. It keeps running in the background and waits for your reply; its report is delivered to you when it finishes.\n\n${questionText(question)}`;
}

const PEER_UNAVAILABLE =
	'Refused: relation "peer" is not available in this host. Do not retry with it; use relation "worker" or "fork".';
const PEER_FROM_SUBAGENT =
	'Refused: a subagent cannot start a peer chat; only a chat can. Do not retry with relation "peer"; use "worker" or do the step yourself.';
const PEER_ISOLATED =
	'Refused: a peer chat works in the user\'s workspace, so access "isolated" is not available for it. Do not retry with it; start a subagent for isolated work or use another access.';
const PEERS_OFF =
	'Refused: relation "peer" exceeds this agent\'s allowance (peer chats are off, set by the user\'s settings). Do not retry with it; use relation "worker" or "fork".';

function depthRefusal(
	what: "a subagent" | "a peer chat",
	depth: number,
	setBy: AllowanceSource,
): string {
	const by = setBy === "parent" ? "your parent" : "the user's settings";
	const retry = what === "a peer chat" ? ' with relation "peer"' : "";
	return `Refused: ${what} started here would sit ${depth} levels below the user's chat, beyond this agent's spawn depth (set by ${by}). Do not retry${retry}; do the step yourself.`;
}

function userAdmissionRefusal(
	name: string,
	limit: AllowanceSource | undefined,
	depth: number,
	ceilingDepth: number,
	agents: AgentNames,
): string | undefined {
	if (limit === "parent")
		return "This chat cannot start subagents: the chat that started it allowed it none.";
	if (limit === "settings")
		return `This chat cannot start subagents: a subagent here would sit ${depth} level${depth === 1 ? "" : "s"} below the main chat, deeper than your settings allow (${ceilingDepth}).`;
	if (agents === "all" || agents.includes(name)) return undefined;
	const allowed =
		agents.length === 0 ? "it none" : `only ${agents.map((a) => `"${a}"`).join(", ")}`;
	return `This chat cannot start "${name}": the chat that started it allowed ${allowed}.`;
}

const PEERS_DESCRIPTION = `relation "peer" starts a visible chat in the user's workspace instead of a hidden subagent; subagent_type
picks its role and rights, which stay within your allowance. It always runs in the background: you get
its chat id and title at once, it keeps working after your turn ends, and the user can talk to it in its
tab. It reports to you with a peer-report message by notify_parent: "auto" (default) after every run and
when it waits for the user, "stuck" only when it fails, is cut off or waits for the user, "off" never
(get_subagent_result reads its state and last message). Send it more work with resume set to its id.`;

const QUESTION_PARAMETERS = Type.Object({
	question: Type.String({
		description: "The complete, self-contained question, ending with a question mark",
	}),
	options: Type.Optional(
		Type.Array(Type.String(), {
			maxItems: MAX_QUESTION_OPTIONS,
			description: "Up to 4 short answers to choose from when the choice is closed",
		}),
	),
	context: Type.Optional(
		Type.String({
			description:
				"What the answerer needs to decide: what you found, what you tried, what each option implies",
		}),
	),
	approval: Type.Optional(
		Type.Boolean({
			description:
				"true when you ask permission for an action that needs the user's consent; only the user can grant it",
		}),
	),
});

function askDescription(whom: "your parent" | "the user"): string {
	return `Ask ${whom} a question and wait for the answer. Use it only when you cannot proceed responsibly without a decision ${whom === "the user" ? "the user" : "your parent (the agent that delegated your task)"} must make: a real ambiguity in the task, a choice with trade-offs, missing information, or an action that needs the user's approval (set approval). Make the question self-contained, offer up to 4 short options when the choice is closed, and put what you found in context. The answer arrives as this tool's result; "No answer" means decide on your own and state your assumptions in your report.`;
}

const ANSWER_DESCRIPTION = `Reply to a question one of your subagents asked you (a subagent-question message, or the early result of a foreground Agent call). The subagent waits until you reply. Give exactly one of: answer (your answer, which reaches it at once), forward: true (pass the question on to whoever you would ask, ending with the user), or decline (a short reason; it continues on its own assumptions). You cannot answer a question that asks for the user's approval: forward or decline it.`;

function spawnRefusal(name: string, allowance: Allowance): string | undefined {
	const agents = allowance.agents;
	if (agents === "all" || agents.includes(name)) return undefined;
	const setBy = allowance.setBy.spawn_agents === "parent" ? "your parent" : "the user's settings";
	return `Refused: subagent_type "${name}" is outside this agent's spawn_agents (${describeAgents(agents)}, set by ${setBy}). Do not retry with another type; use one of them or do the step yourself.`;
}

export function boundedText(run: {
	status: RunStatus;
	finalText?: string | undefined;
	errorMessage?: string | undefined;
}): string {
	const text =
		run.status === "error"
			? `${run.errorMessage ?? "unknown error"}${run.finalText ? `\n\n${run.finalText}` : ""}`
			: (run.finalText ?? (run.status === "completed" ? "(no output)" : `Run ${run.status}.`));
	return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated]` : text;
}

interface RunReport {
	loop?: SubagentReviewLoop;
	note?: string;
}

function withExtras<T extends DelegationRunDetails>(
	details: T,
	report?: RunReport,
): T & { plan?: SubagentPlan; reviewLoop?: SubagentReviewLoop } {
	const plan = planWrittenBy(details.childSessionId);
	return {
		...details,
		...(plan ? { plan } : {}),
		...(report?.loop ? { reviewLoop: report.loop } : {}),
	};
}

function reportNote(report: RunReport | undefined): string {
	return report?.note ? `\n\n${report.note}` : "";
}

function planNote(plan: SubagentPlan): string {
	return `\n\nThe plan is in ${plan.path}. The user decides what happens to it: do not start implementing it until they tell you to.`;
}

function pulledReport(snapshot: RunSnapshot & { status: RunStatus }): string {
	const report = boundedText(snapshot);
	if (snapshot.status === "error") return `Run error: ${report}`;
	if (snapshot.status !== "aborted") return report;
	const reason = snapshot.details.abortReason ? ` (${snapshot.details.abortReason})` : "";
	return snapshot.finalText ? `Run aborted${reason}:\n\n${report}` : `Run aborted${reason}.`;
}

export function createSubagentsExtension(
	options: SubagentsExtensionOptions = {},
): ExtensionFactory {
	return (pi) => createOwner(options, false).extension(pi);
}

export function createSubagents(
	options: SubagentsExtensionOptions & { service: DelegationService },
): Subagents {
	return createOwner(options, true);
}

/** The owner a child loads to spawn its own subagents and to ask; delivery is open only during its runs. */
export function subagentsChildAttachment(
	options: Omit<SubagentsExtensionOptions, "node"> & { service: DelegationService },
): (ctx: ChildAttachmentContext) => ChildAttachment | undefined {
	return (ctx) => {
		const profile = ctx.info.profile;
		if (!isNodeProfile(profile) || (profile.spawn.depth <= 0 && profile.ask === "none"))
			return undefined;
		const runLive = () => {
			const signal = ctx.runSignal();
			return signal !== undefined && !signal.aborted;
		};
		const owner = createSubagents({
			...options,
			canDeliverCompletion: () => runLive() && (options.canDeliverCompletion?.() ?? true),
			node: {
				sessionId: ctx.sessionId,
				profile,
				depth: profile.depth,
				...(profile.ledgerId !== undefined ? { ledgerId: profile.ledgerId } : {}),
				runSignal: ctx.runSignal,
			},
		});
		return { factories: [owner.extension], close: () => owner.dispose() };
	};
}

interface HeldCompletion {
	outcome: RunOutcome;
	roleName: string;
	child: ChildHandle;
	stopped: boolean;
	startedBy: "user" | undefined;
	plan: SubagentPlan | undefined;
	report: RunReport | undefined;
}

export interface OwnerNotice {
	customType: string;
	content: string;
	details: unknown;
}

interface HeldMessage {
	kind: "question" | "override";
	question: SubagentQuestion;
}

interface ForegroundRun {
	childSessionId: string;
	yielded: boolean;
	yieldTo(question: SubagentQuestion): void;
}

type RunUpdate = (result: {
	content: { type: "text"; text: string }[];
	details: DelegationRunDetails;
}) => void;

type SpawnOrigin =
	| {
			kind: "tool";
			toolCallId: string;
			signal: AbortSignal | undefined;
			onUpdate: RunUpdate | undefined;
	  }
	| { kind: "user"; leaf: string | null; batch?: UserRunBatch | undefined }
	| {
			kind: "part";
			toolCallId: string;
			batch: { id: string; label: string };
			owns: readonly string[];
			delivered: boolean;
			signal: AbortSignal | undefined;
	  };

interface SpawnInput {
	ctx: ExtensionContext;
	definition: AgentDefinition;
	task: string;
	thoroughness?: Thoroughness | undefined;
	request: ProfileRequest;
	model?: string | undefined;
	ledgerId: string | undefined;
	allowance: Allowance;
	background: boolean;
	origin: SpawnOrigin;
}

type DeliveryMode = { idle: true } | { idle: false; runContinues: boolean };

interface Review {
	contract: FindingsContract;
	loops: ReviewLoopBook;
	round: ReviewRound;
}

interface Launched {
	run: Promise<RunOutcome>;
	report: Promise<RunReport | undefined>;
	yielded?: Promise<SubagentQuestion>;
	detach(): void;
}

function awaitsUser(completion: HeldCompletion): boolean {
	return completion.startedBy === "user" && completion.plan !== undefined;
}

function wakes(completion: HeldCompletion): boolean {
	return (
		!completion.stopped &&
		completion.outcome.details.abortReason !== "user" &&
		!awaitsUser(completion)
	);
}

function deliveryOf(mode: DeliveryMode, batchWakes: boolean, index: number): CompletionDelivery {
	if (mode.idle) return !batchWakes ? "appended" : index === 0 ? "wake" : "run";
	return mode.runContinues || batchWakes ? "run" : "appended";
}

function eligibleTurn(event: TurnEndEvent, ctx: ExtensionContext): boolean {
	const stopReason = event.message.role === "assistant" ? event.message.stopReason : undefined;
	return (stopReason === "stop" || stopReason === "toolUse") && ctx.signal?.aborted !== true;
}

function createOwner(options: SubagentsExtensionOptions, retained: boolean): Subagents {
	let parentSessionId: string | undefined;
	let sender: { send: ExtensionAPI["sendMessage"]; isIdle: () => boolean } | undefined;
	let closed = false;
	let flushing = false;
	let flushScheduled = false;
	let wakeDeferred = false;
	let turnEnd: { runContinues: boolean } | undefined;
	let owedWake = false;
	const pending = new Set<HeldCompletion>();
	const heldMessages = new Map<string, HeldMessage>();
	const deliveredQuestions = new Set<string>();
	const foreground = new Set<ForegroundRun>();
	const runReports = new Map<string, Promise<RunReport | undefined>>();
	const notices: OwnerNotice[] = [];
	const peerReports: PeerReport[] = [];
	let detachPeers: (() => void) | undefined;
	const liveBackground = new Set<Promise<void>>();
	let joinWake: (() => void) | undefined;
	let ledger: { book: LedgerBook; id: string } | undefined;
	let ledgerStale = true;
	let turnIndex = 0;
	const isolated = new Map<string, IsolatedWorkspace>();
	let questions: QuestionBook | undefined;
	let detachHolder: (() => void) | undefined;
	let dialogCtx: ExtensionContext | undefined;
	let userLauncher:
		| {
				launch(request: UserRunRequest): Promise<{ childSessionId: string }>;
				admit(request: UserRunAdmission): void;
				check(input: unknown, edits?: readonly BreakdownEdit[]): Promise<ParallelBreakdown>;
		  }
		| undefined;
	const batchLedgers = new Map<string, { id: string; live: number }>();

	function closeLedger(): void {
		if (ledger && !options.node) ledger.book.close(ledger.id);
		ledger = undefined;
	}

	function escalate(all: boolean): void {
		const book = questions;
		const holder = parentSessionId;
		if (!book || holder === undefined) return;
		const ids = new Set(deliveredQuestions);
		deliveredQuestions.clear();
		for (const [key, held] of heldMessages) {
			if (held.kind !== "question" || !all) continue;
			heldMessages.delete(key);
			ids.add(held.question.id);
		}
		for (const id of ids) book.forwardFrom(holder, id);
	}

	function dispose(): void {
		closed = true;
		sender = undefined;
		userLauncher = undefined;
		dialogCtx = undefined;
		detachHolder?.();
		detachHolder = undefined;
		detachPeers?.();
		detachPeers = undefined;
		peerReports.length = 0;
		escalate(true);
		pending.clear();
		heldMessages.clear();
		runReports.clear();
		isolated.clear();
		notices.length = 0;
		closeLedger();
	}

	function parentIdle(): boolean {
		try {
			return sender?.isIdle() ?? false;
		} catch {
			return false;
		}
	}

	function stillHeld(question: SubagentQuestion): boolean {
		const current = questions?.get(question.id);
		return (
			current?.state === "open" &&
			current.route === "parent" &&
			current.holderSessionId === parentSessionId
		);
	}

	async function askUser(
		question: SubagentQuestion,
		signal: AbortSignal,
	): Promise<UserReply | undefined> {
		const ctx = dialogCtx;
		if (!ctx?.hasUI) return undefined;
		const title = [
			`${question.path.join(" › ") || question.roleName} asks:`,
			question.question,
			...(question.context ? [question.context] : []),
		].join("\n");
		const answer = question.options
			? await ctx.ui.select(title, [...question.options], { signal })
			: await ctx.ui.input(title, undefined, { signal });
		return answer === undefined || answer.trim() === "" ? undefined : { answer };
	}

	function attachQuestions(service: DelegationService, sessionId: string): void {
		const book = questionBookFor(service);
		if (closed || (questions === book && detachHolder)) return;
		detachHolder?.();
		questions = book;
		detachHolder = book.attachHolder(sessionId, {
			receive: (question) => {
				if (closed) return false;
				for (const run of foreground)
					if (!run.yielded && book.inSubtree(question.id, run.childSessionId)) {
						run.yielded = true;
						run.yieldTo(question);
						return true;
					}
				heldMessages.set(`question:${question.id}`, { kind: "question", question });
				joinWake?.();
				flushCompletions();
				return true;
			},
			overridden: (question) => {
				if (closed) return;
				heldMessages.set(`override:${question.id}`, { kind: "override", question });
				joinWake?.();
				flushCompletions();
			},
			...(options.node ? {} : { askUser }),
		});
	}

	function dropPeerReports(peerSessionId: string): void {
		for (let index = peerReports.length - 1; index >= 0; index--)
			if (peerReports[index]?.peerSessionId === peerSessionId) peerReports.splice(index, 1);
	}

	function attachPeerReports(sessionId: string): void {
		const host = options.peerHost;
		if (!host || options.node || closed || detachPeers) return;
		detachPeers = host.onOutcome(sessionId, (report) => {
			if (closed) return;
			peerReports.push(report);
			flushCompletions();
		});
	}

	function sendPeerReport(
		report: PeerReport,
		delivery: CompletionDelivery,
		triggerTurn: boolean,
	): void {
		sender?.send(
			{
				customType: PEER_REPORT_MESSAGE,
				content: peerReportText(report),
				display: true,
				details: {
					peerSessionId: report.peerSessionId,
					roleName: report.roleName,
					title: report.title,
					outcome: report.outcome,
					delivery,
				} satisfies PeerReportDetails,
			},
			{ triggerTurn },
		);
	}

	function sendHeld(held: HeldMessage, delivery: CompletionDelivery, triggerTurn: boolean): void {
		const { question } = held;
		sender?.send(
			{
				customType: SUBAGENT_QUESTION_MESSAGE,
				content: held.kind === "question" ? questionText(question) : overrideText(question),
				display: true,
				details: { ...questionDetails(question, held.kind), delivery },
			},
			{ triggerTurn },
		);
		if (held.kind === "question") deliveredQuestions.add(question.id);
	}

	function deliver(mode: DeliveryMode): boolean {
		if (flushing || closed || !sender || !(options.canDeliverCompletion?.() ?? true)) return false;
		flushing = true;
		try {
			while (notices.length > 0 && !closed && sender) {
				const notice = notices[0];
				if (!notice) break;
				try {
					sender.send({ ...notice, display: true }, { triggerTurn: false });
				} catch {
					break;
				}
				notices.shift();
			}
			for (const completion of pending) {
				if (completion.child.snapshot?.collected) pending.delete(completion);
			}
			for (const [key, held] of heldMessages)
				if (held.kind === "question" && !stillHeld(held.question)) heldMessages.delete(key);
			type Item =
				| { completion: HeldCompletion }
				| { held: HeldMessage; key: string }
				| { report: PeerReport };
			const itemWakes = (item: Item) =>
				"completion" in item ? wakes(item.completion) : "report" in item ? item.report.wakes : true;
			const batch: Item[] = [
				...[...pending].map((completion) => ({ completion })),
				...[...heldMessages].map(([key, held]) => ({ held, key })),
				...peerReports.map((report) => ({ report })),
			];
			const batchWakes = batch.some(itemWakes);
			const carrier = mode.idle ? batch.findLast(itemWakes) : undefined;
			const ordered = carrier ? [...batch.filter((item) => item !== carrier), carrier] : batch;
			let deliveredWake = false;
			for (const [index, item] of ordered.entries()) {
				if (closed || !sender) break;
				const delivery = deliveryOf(mode, batchWakes, index);
				if ("held" in item) {
					heldMessages.delete(item.key);
					try {
						sendHeld(item.held, delivery, item === carrier);
					} catch {
						if (!closed) heldMessages.set(item.key, item.held);
						break;
					}
				} else if ("report" in item) {
					const at = peerReports.indexOf(item.report);
					if (at >= 0) peerReports.splice(at, 1);
					try {
						sendPeerReport(item.report, delivery, item === carrier);
					} catch {
						if (!closed) peerReports.unshift(item.report);
						break;
					}
				} else {
					const completion = item.completion;
					const { outcome, roleName, child, startedBy, plan, report } = completion;
					pending.delete(completion);
					try {
						sender.send(
							{
								customType: SUBAGENT_COMPLETION_MESSAGE,
								content: `Subagent "${roleName}" (${child.sessionId}) ${outcome.status}:\n\n${boundedText(outcome)}${startedBy && plan ? planNote(plan) : ""}${reportNote(report)}`,
								display: true,
								details: {
									...outcome.details,
									delivery,
									...(startedBy ? { startedBy } : {}),
									...(plan ? { plan } : {}),
									...(report?.loop ? { reviewLoop: report.loop } : {}),
								} satisfies SubagentCompletionDetails,
							},
							{ triggerTurn: item === carrier },
						);
					} catch {
						if (!closed) pending.add(completion);
						break;
					}
				}
				deliveredWake ||= itemWakes(item);
				if (item === carrier && parentIdle()) {
					wakeDeferred = true;
					scheduleFlush();
				}
			}
			return deliveredWake;
		} finally {
			flushing = false;
		}
	}

	async function joinBackground(signal: AbortSignal | undefined): Promise<boolean> {
		if (liveBackground.size === 0 || signal?.aborted) return false;
		let onAbort = () => {};
		const aborted = new Promise<void>((resolve) => {
			onAbort = resolve;
			signal?.addEventListener("abort", onAbort, { once: true });
		});
		try {
			while (liveBackground.size > 0 && !closed) {
				const asked = new Promise<void>((resolve) => {
					joinWake = resolve;
				});
				await Promise.race([...liveBackground, aborted, asked]);
				if (signal?.aborted) return false;
				if (deliver({ idle: false, runContinues: false })) return true;
			}
			return false;
		} finally {
			joinWake = undefined;
			signal?.removeEventListener("abort", onAbort);
		}
	}

	function flushCompletions(flush: { atTurnEnd?: boolean } = {}): void {
		if (closed) return;
		if (parentIdle()) {
			if (!wakeDeferred) deliver({ idle: true });
			return;
		}
		if (flush.atTurnEnd && turnEnd && deliver({ idle: false, ...turnEnd })) owedWake = true;
	}

	function scheduleFlush(): void {
		if (closed || flushScheduled) return;
		flushScheduled = true;
		setTimeout(() => {
			flushScheduled = false;
			wakeDeferred = false;
			flushCompletions();
		}, 0);
	}

	const extension: ExtensionFactory = (pi) => {
		const binding = { send: pi.sendMessage, isIdle: () => false };
		const delegationRoot = options.delegationRoot ?? defaultDelegationRoot();
		const scope = options.scope ?? DEFAULT_SCOPE;
		const isEnabled = () => !closed && (options.isEnabled?.() ?? true);
		const isAgentEnabled = (name: string) => options.isAgentEnabled?.(name) ?? true;
		const ceilingNow = () => options.ceiling?.() ?? PURE_PI_CEILING;
		const node = options.node;
		const peer = node ? undefined : options.peer;
		const baseDepth = node?.depth ?? peer?.profile.depth ?? 0;
		const allowanceNow = () =>
			node
				? childAllowance(node.profile, ceilingNow(), node.depth)
				: peer
					? childAllowance(peer.profile, ceilingNow(), peer.profile.depth)
					: rootAllowance(ceilingNow());
		const depthLimit = (): AllowanceSource | undefined => {
			const own = node?.profile ?? peer?.profile;
			if (own && own.spawn.depth <= 0) return "parent";
			return baseDepth + 1 > ceilingNow().depth ? "settings" : undefined;
		};
		const admissionRefusal = (name: string, allowance: Allowance, byUser: boolean) => {
			const limit = depthLimit();
			const depth = baseDepth + 1;
			if (byUser)
				return userAdmissionRefusal(name, limit, depth, ceilingNow().depth, allowance.agents);
			return limit ? depthRefusal("a subagent", depth, limit) : spawnRefusal(name, allowance);
		};
		const derive: DeriveToolsOptions = {
			...(options.readOnlyTools !== undefined ? { readOnlyTools: options.readOnlyTools } : {}),
			guardedBash: options.service === undefined || options.readOnlyBashGuard === true,
		};
		const agentDisabled = (name: string) => `Subagent "${name}" is disabled.`;
		const erroredRunDetails = new Map<string, DelegationRunDetails>();
		pi.on("tool_result", (event) => {
			const details = erroredRunDetails.get(event.toolCallId);
			if (details === undefined) return undefined;
			erroredRunDetails.delete(event.toolCallId);
			return event.isError ? { details } : undefined;
		});
		pi.on("turn_end", (event, ctx) => {
			erroredRunDetails.clear();
			registerAgentTool(ctx);
			syncApplyTool();
			syncParallelTool();
			const runContinues =
				event.message.role === "assistant" && event.message.stopReason === "toolUse";
			turnEnd = eligibleTurn(event, ctx) ? { runContinues } : undefined;
			if (turnEnd && deliver({ idle: false, ...turnEnd })) return { continue: true };
			return undefined;
		});
		pi.on("turn_start", () => {
			turnIndex++;
			turnEnd = undefined;
			owedWake = false;
			wakeDeferred = false;
		});
		pi.on("agent_end", () => {
			turnEnd = undefined;
		});
		pi.on("agent_before_settle", async () => {
			const wake = deliver({ idle: false, runContinues: owedWake }) || owedWake;
			owedWake = false;
			if (wake) return { continue: true };
			return node && (await joinBackground(node.runSignal?.())) ? { continue: true } : undefined;
		});
		pi.on("agent_settled", (event, ctx) => {
			rememberLeaf(ctx);
			turnEnd = undefined;
			owedWake = false;
			if (event.aborted) for (const completion of pending) completion.stopped = true;
			escalate(event.aborted || node !== undefined);
			scheduleFlush();
		});
		pi.on("session_compact", () => scheduleFlush());
		pi.on("session_compact_failed", () => scheduleFlush());
		pi.on("session_tree", () => scheduleFlush());
		pi.on("session_shutdown", async (event, ctx) => {
			if (sender === binding) sender = undefined;
			if (userLauncher === launcher) userLauncher = undefined;
			if (dialogCtx === liveCtx) dialogCtx = undefined;
			liveCtx = undefined;
			if (!retained || event.reason !== "reload") dispose();
			erroredRunDetails.clear();
			const service = fallbackService;
			if (!service) return;
			fallbackService = undefined;
			await service.disposeChildrenOf(ctx.sessionManager.getSessionId());
		});

		let latestCtx: ExtensionContext | undefined;
		let liveCtx: ExtensionContext | undefined;
		let settledLeaf: string | null = null;
		let fallbackService: DelegationService | undefined;
		function serviceFor(ctx: ExtensionContext): DelegationService {
			if (closed || parentSessionId !== ctx.sessionManager.getSessionId())
				throw new Error("Subagent session is unavailable");
			latestCtx = ctx;
			if (options.service) return options.service;
			fallbackService ??= createDelegationService({
				resolveParent: (sessionId) =>
					latestCtx && sessionId === latestCtx.sessionManager.getSessionId()
						? latestCtx
						: undefined,
				delegationRoot,
				scope,
				childBaseExtensionFactories: [
					createReadOnlyBashGuard((sessionId) => fallbackService?.findChild(sessionId)),
					createIsolationGuard((sessionId) => fallbackService?.findChild(sessionId)),
					createPlanTool({ planDir: options.planDir ?? (() => join(getAgentDir(), "plans")) }),
					createCloneRepoTool(),
				],
				attachChild: (childCtx) => {
					const service = fallbackService;
					if (!service) return [];
					const attachment = subagentsChildAttachment({
						...options,
						service,
						readOnlyBashGuard: true,
					})(childCtx);
					return attachment ? [attachment] : [];
				},
			});
			attachQuestions(fallbackService, parentSessionId);
			return fallbackService;
		}

		function ledgerFor(service: DelegationService): string | undefined {
			const book = ledgerBookFor(service);
			if (node) return book.ledgerOf(node.sessionId) ?? node.ledgerId;
			if (ledger && !ledgerStale && ledger.book === book) return ledger.id;
			closeLedger();
			ledgerStale = false;
			ledger = { book, id: book.open(() => ceilingNow().tree ?? {}, budgetReached) };
			return ledger.id;
		}

		function budgetReached(state: LedgerState): void {
			if (closed) return;
			notices.push({
				customType: SUBAGENT_BUDGET_MESSAGE,
				content: budgetNotice(state),
				details: state,
			});
			flushCompletions();
		}

		function budgetRefusal(service: DelegationService, ledgerId: string | undefined) {
			const state = ledgerId === undefined ? undefined : ledgerBookFor(service).state(ledgerId);
			if (!state?.reached) return undefined;
			const raisable =
				!node &&
				state.turnLimit !== undefined &&
				state.turnsMax !== undefined &&
				state.turnsMax > state.turnLimit &&
				(state.costLimit === undefined || state.cost < state.costLimit);
			return raisable
				? `Refused: this request's subagent budget is used up (${describeSpend(state)}). Do not retry as is: raise it with tree_budget_turns (at most ${state.turnsMax}) if the work must continue, or do the step yourself.`
				: `Refused: this request's subagent budget is used up (${describeSpend(state)}, set by the user's settings). Do not retry; do the step yourself or report what remains.`;
		}

		function raiseBudget(service: DelegationService, ledgerId: string | undefined, turns: number) {
			if (node)
				throw new Error(
					"Refused: only the top-level chat can raise the subagent budget (tree_budget_turns). Do not retry; finish with what this budget allows and report what remains.",
				);
			const state = ledgerId === undefined ? undefined : ledgerBookFor(service).state(ledgerId);
			if (!state || state.turnLimit === undefined) return;
			const max = state.turnsMax ?? state.turnLimit;
			if (turns > max)
				throw new Error(
					`Refused: tree_budget_turns ${turns} exceeds the maximum (${max}, set by the user's settings). Do not retry with a higher value; use ${max} or accept the partial results.`,
				);
			ledgerBookFor(service).raise(state.id, turns);
		}

		function reportRun(
			child: ChildHandle,
			roleName: string,
			startedBy: "user" | undefined,
			review: Review | undefined,
			run: Promise<RunOutcome>,
		): Promise<RunReport | undefined> {
			const workspace = isolated.get(child.sessionId);
			if (!review && !workspace) {
				runReports.delete(child.sessionId);
				return Promise.resolve(undefined);
			}
			const spawnerSessionId = parentSessionId ?? "";
			const report = (async (): Promise<RunReport | undefined> => {
				let outcome: RunOutcome;
				try {
					outcome = await run;
				} catch {
					return undefined;
				}
				const notes: string[] = [];
				try {
					const settled = await workspace?.settle(outcome);
					if (settled) notes.push(settled);
				} catch (error) {
					notes.push(
						`Its workspace could not be settled: ${error instanceof Error ? error.message : String(error)}`,
					);
				}
				let loop: SubagentReviewLoop | undefined;
				if (review) {
					loop = review.loops.settle(review.round, outcome.details.usage.cost);
					try {
						const note = await review.contract.onReport({
							spawnerSessionId,
							topLevel: !node,
							childSessionId: child.sessionId,
							roleName,
							status: outcome.status,
							finalText: outcome.finalText,
							loop,
							...(startedBy ? { startedBy } : {}),
						});
						if (note) notes.push(note);
					} catch {}
				}
				return {
					...(loop ? { loop } : {}),
					...(notes.length > 0 ? { note: notes.join("\n\n") } : {}),
				};
			})();
			runReports.set(child.sessionId, report);
			return report;
		}

		function claimReview(
			service: DelegationService,
			definition: AgentDefinition | undefined,
			loopId: string,
		): Review | undefined {
			const contract = definition?.report === "findings" ? options.findingsContract?.() : undefined;
			if (!definition || !contract) return undefined;
			const loops = reviewLoopsFor(service);
			const rounds = Math.max(1, Math.floor(contract.rounds()));
			const round = loops.claim(loopId, rounds);
			if (!round) throw new Error(roundsRefusal(definition.name, rounds));
			return { contract, loops, round };
		}

		function trackBackground(
			child: ChildHandle,
			roleName: string,
			run: Promise<RunOutcome>,
			report: Promise<RunReport | undefined>,
			startedBy: "user" | undefined,
		): void {
			const tracked: Promise<void> = run
				.then(async (outcome) => {
					const settled = await report;
					if (closed) return;
					pending.add({
						outcome,
						roleName,
						child,
						stopped: false,
						startedBy,
						plan: planWrittenBy(child.sessionId),
						report: settled,
					});
					flushCompletions();
				})
				.catch(() => {})
				.finally(() => liveBackground.delete(tracked));
			liveBackground.add(tracked);
		}

		function launch(
			child: ChildHandle,
			roleName: string,
			task: string,
			budget: CapabilityProfile["budget"],
			background: boolean,
			signal: AbortSignal | undefined,
			onUpdate: RunUpdate | undefined,
			startedBy?: "user",
			review?: Review,
			delivered = true,
		): Launched {
			let dequeued = false;
			let disarmTimeLimit: (() => void) | undefined;
			const linked = !background && signal !== undefined ? new AbortController() : undefined;
			const relay = () => linked?.abort(signal?.reason);
			if (signal?.aborted) relay();
			else if (linked) signal?.addEventListener("abort", relay, { once: true });
			const book = questions;
			const run = child.runQueued(task, {
				...(budget.turns !== undefined ? { maxTurns: budget.turns } : {}),
				...(linked ? { signal: linked.signal } : {}),
				onUpdate: (details) => {
					if (!dequeued) {
						dequeued = true;
						if (!isAgentEnabled(roleName))
							void child.abort(agentDisabled(roleName)).catch(() => {});
						else if (budget.minutes !== undefined)
							disarmTimeLimit = armTimeLimit(
								child,
								budget.minutes,
								book ? (onChange) => book.watchWaiting(child.sessionId, onChange) : undefined,
							);
					}
					onUpdate?.({ content: [{ type: "text", text: details.status }], details });
				},
			});
			const settleTimeLimit = () => disarmTimeLimit?.();
			void run.then(settleTimeLimit, settleTimeLimit);
			const report = reportRun(child, roleName, startedBy, review, run);
			if (background) {
				if (delivered) trackBackground(child, roleName, run, report, startedBy);
				return { run, report, detach: () => {} };
			}
			let yieldTo: (question: SubagentQuestion) => void = () => {};
			const yielded = new Promise<SubagentQuestion>((resolve) => {
				yieldTo = resolve;
			});
			const entry: ForegroundRun = { childSessionId: child.sessionId, yielded: false, yieldTo };
			foreground.add(entry);
			const leave = () => foreground.delete(entry);
			void run.then(leave, leave);
			return {
				run,
				report,
				yielded,
				detach: () => {
					leave();
					signal?.removeEventListener("abort", relay);
					trackBackground(child, roleName, run, report, startedBy);
				},
			};
		}

		async function finish(
			launched: Launched,
			child: ChildHandle,
			roleName: string,
			background: boolean,
			toolCallId: string,
			verb: string,
			note?: string,
		) {
			const { run, report } = launched;
			const noted = (text: string) => (note === undefined ? text : `${text}\n\nNote: ${note}`);
			if (background) {
				const details = child.snapshot?.details;
				if (details === undefined) {
					throw new Error("pi-delegation invariant violated: no run snapshot after runQueued");
				}
				return {
					content: [
						{
							type: "text" as const,
							text: noted(`${verb} "${roleName}" in the background: ${child.sessionId}`),
						},
					],
					details,
				};
			}
			const first = launched.yielded
				? await Promise.race([
						run.then((outcome) => ({ outcome })),
						launched.yielded.then((question) => ({ question })),
					])
				: { outcome: await run };
			if ("question" in first) {
				launched.detach();
				deliveredQuestions.add(first.question.id);
				const details = child.snapshot?.details;
				if (details === undefined)
					throw new Error("pi-delegation invariant violated: no run snapshot after runQueued");
				return {
					content: [
						{ type: "text" as const, text: yieldText(roleName, child.sessionId, first.question) },
					],
					details,
				};
			}
			const outcome = first.outcome;
			if (outcome.details.abortReason === agentDisabled(roleName)) {
				throw new Error(agentDisabled(roleName));
			}
			const settled = await report;
			if (outcome.status === "error") {
				erroredRunDetails.set(toolCallId, withExtras(outcome.details, settled));
				throw new Error(
					`Subagent "${roleName}" (${child.sessionId}) failed: ${boundedText(outcome)}${reportNote(settled)}`,
				);
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `${noted(boundedText(outcome))}${reportNote(settled)}`,
					},
				],
				details: withExtras(outcome.details, settled),
			};
		}

		function mapDefinition(
			ctx: ExtensionContext,
			definition: AgentDefinition,
			profile: NodeProfile,
			model: string | undefined,
			checks: readonly string[] | undefined,
			cwd = ctx.cwd,
		): { mapping: ReturnType<typeof toSpawnMapping>; note: string | undefined } {
			const available = options.availableModels
				? options.availableModels(ctx)
				: ctx.modelRegistry.getAvailable();
			const tierRequest: TierRequest | undefined =
				definition.modelTier !== undefined || definition.modelVendor !== undefined
					? {
							agent: definition.name,
							...(definition.modelTier !== undefined ? { tier: definition.modelTier } : {}),
							...(definition.modelVendor !== undefined ? { vendor: definition.modelVendor } : {}),
							...(ctx.model ? { parent: { provider: ctx.model.provider, id: ctx.model.id } } : {}),
						}
					: undefined;
			let note: string | undefined;
			const findings =
				definition.report === "findings" ? options.findingsContract?.()?.instruction : undefined;
			const mapping = toSpawnMapping(definition, {
				cwd,
				availableModels: available,
				...(model !== undefined ? { model } : {}),
				profile,
				...derive,
				...(checks !== undefined ? { checks } : {}),
				...(findings !== undefined ? { findings } : {}),
				...(tierRequest
					? {
							tierModel: () => {
								const choice = options.modelTier
									? options.modelTier(ctx, tierRequest)
									: pickTierModel(tierRequest, available);
								note = choice?.note;
								return choice?.model;
							},
						}
					: {}),
			});
			return { mapping, note };
		}

		function spawnerTitle(ctx: ExtensionContext): string | undefined {
			try {
				return ctx.sessionManager.getSessionName()?.trim() || undefined;
			} catch {
				return undefined;
			}
		}

		async function startPeer(
			host: PeerHost,
			ctx: ExtensionContext,
			definition: AgentDefinition,
			params: {
				task: string;
				model?: string | undefined;
				thoroughness?: Thoroughness | undefined;
				notify?: PeerNotify | undefined;
			},
			request: ProfileRequest,
			allowance: Allowance,
			service: DelegationService,
			ledgerId: string | undefined,
		) {
			if (ceilingNow().peers !== true) throw new Error(PEERS_OFF);
			const depth = baseDepth + 1;
			const limit = depthLimit();
			if (limit) throw new Error(depthRefusal("a peer chat", depth, limit));
			if (request.access === "isolated") throw new Error(PEER_ISOLATED);
			const resolved = resolveProfile(
				scaleBudget(definitionProfile(definition, baseDepth), params.thoroughness),
				request,
				allowance,
			);
			if ("refusal" in resolved) throw new Error(resolved.refusal);
			const effective: CapabilityProfile =
				resolved.effective.access === "isolated"
					? { ...resolved.effective, access: "verify", backgroundCommands: false }
					: resolved.effective;
			const checks =
				effective.access === "verify"
					? Object.freeze([...(options.checks?.(ctx) ?? [])])
					: undefined;
			const profile: NodeProfile = Object.freeze({
				...effective,
				relation: "worker" as const,
				depth,
				...(checks !== undefined ? { checks } : {}),
			});
			const { mapping } = mapDefinition(ctx, definition, profile, params.model, checks);
			const model = mapping.session.model;
			const thinkingLevel = mapping.session.thinkingLevel;
			const notify = params.notify ?? "auto";
			const from = spawnerTitle(ctx);
			const releaseRun = claimRun(service, ledgerId, definition);
			let started: { sessionId: string; title: string };
			try {
				started = await host.start({
					spawnerSessionId: ctx.sessionManager.getSessionId(),
					...(from ? { spawnerTitle: from } : {}),
					roleName: definition.name,
					title: peerTitle(definition.name, params.task),
					task: params.task,
					brief: peerBrief(from, definition.name, params.task, definition.systemPrompt),
					profile,
					notify,
					...(model ? { model: { provider: model.provider, id: model.id } } : {}),
					...(thinkingLevel ? { thinkingLevel } : {}),
				});
			} catch (error) {
				releaseRun();
				throw error;
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `Started peer chat "${started.title}" ("${definition.name}", ${started.sessionId}). It works in its own tab, where the user can talk to it, and reports to you with notify "${notify}". Send it more work with Agent({ resume: "${started.sessionId}", task }).`,
					},
				],
				details: {
					peer: {
						sessionId: started.sessionId,
						title: started.title,
						roleName: definition.name,
						notify,
					},
				},
			};
		}

		async function resumePeer(
			ctx: ExtensionContext,
			peerSessionId: string,
			params: { task: string; max_turns?: number | undefined; max_minutes?: number | undefined },
			service: DelegationService,
			ledgerId: string | undefined,
			definitions: readonly AgentDefinition[],
		) {
			const host = options.peerHost;
			const spawnerSessionId = ctx.sessionManager.getSessionId();
			const status = host ? await host.status(spawnerSessionId, peerSessionId) : undefined;
			if (!host || !status) return undefined;
			if (params.max_turns !== undefined || params.max_minutes !== undefined)
				throw new Error(
					"resume keeps a peer chat's own budget; drop max_turns and max_minutes and retry.",
				);
			const releaseRun = claimRun(
				service,
				ledgerId,
				definitions.find((d) => d.name === status.roleName),
			);
			dropPeerReports(peerSessionId);
			const from = spawnerTitle(ctx);
			let queued: boolean;
			try {
				({ queued } = await host.send(spawnerSessionId, peerSessionId, {
					task: params.task,
					text: peerTaskText(from, params.task),
					...(from ? { spawnerTitle: from } : {}),
				}));
			} catch (error) {
				releaseRun();
				throw error;
			}
			return {
				content: [
					{
						type: "text" as const,
						text: `Sent the task to peer chat "${status.title}" (${peerSessionId}); it ${queued ? "starts after its current run" : "is working on it now"} and reports to you with notify "${status.notify}".`,
					},
				],
				details: {
					peer: {
						sessionId: peerSessionId,
						title: status.title,
						roleName: status.roleName,
						notify: status.notify,
					},
				},
			};
		}

		function claimRun(
			service: DelegationService,
			ledgerId: string | undefined,
			definition: AgentDefinition | undefined,
		): () => void {
			const max = definition?.maxPerRequest;
			if (!definition || max === undefined || ledgerId === undefined) return () => {};
			const book = ledgerBookFor(service);
			if (!book.claimRun(ledgerId, definition.name, max))
				throw new Error(
					`Refused: "${definition.name}" may run at most ${max} time${max === 1 ? "" : "s"} per user request, and this request has used ${max === 1 ? "it" : "them all"}. Do not retry; continue without it or do the step yourself.`,
				);
			return () => book.releaseRun(ledgerId, definition.name);
		}

		function launchRefusal(
			service: DelegationService,
			name: string,
			ledgerId: string | undefined,
			origin: SpawnOrigin,
		): string | undefined {
			if (!isEnabled()) return "Subagents are disabled in this session.";
			if (!isAgentEnabled(name)) return agentDisabled(name);
			if (origin.kind === "part" && origin.signal?.aborted) return PART_STOPPED;
			return budgetRefusal(service, ledgerId);
		}

		function admittedProfile(
			definition: AgentDefinition,
			request: ProfileRequest,
			allowance: Allowance,
			byUser: boolean,
			thoroughness?: Thoroughness,
		): CapabilityProfile {
			const admission = admissionRefusal(definition.name, allowance, byUser);
			if (admission) throw new Error(admission);
			const resolved = resolveProfile(
				scaleBudget(definitionProfile(definition, node?.depth ?? 0), thoroughness),
				request,
				allowance,
				{
					name: definition.name,
					...(definition.relations !== undefined ? { relations: definition.relations } : {}),
				},
			);
			if ("refusal" in resolved) throw new Error(resolved.refusal);
			const ownWorkspace =
				resolved.effective.access === "isolated" && node?.profile.access !== "isolated";
			if (ownWorkspace && !options.isolation) throw new Error(isolationUnavailable(allowance));
			return resolved.effective;
		}

		async function spawnNode(
			input: SpawnInput,
		): Promise<{ child: ChildHandle; launched: Launched; note: string | undefined }> {
			const { ctx, definition, ledgerId, origin } = input;
			const service = serviceFor(ctx);
			const effective = admittedProfile(
				definition,
				input.request,
				input.allowance,
				origin.kind === "user",
				input.thoroughness,
			);
			const exhausted = budgetRefusal(service, ledgerId);
			if (exhausted) throw new Error(exhausted);
			const checks =
				effective.access === "verify"
					? Object.freeze([...(options.checks?.(ctx) ?? [])])
					: undefined;
			const asksUser =
				origin.kind === "user" && effective.ask === "parent" && input.allowance.ask === "user";
			const profile: NodeProfile = Object.freeze({
				...effective,
				...(asksUser ? { ask: "user" as const } : {}),
				depth: baseDepth + 1,
				...(ledgerId !== undefined ? { ledgerId } : {}),
				...(checks !== undefined ? { checks } : {}),
				...(origin.kind === "part" ? { owns: Object.freeze([...origin.owns]) } : {}),
			});
			let { mapping, note } = mapDefinition(ctx, definition, profile, input.model, checks);
			const review = claimReview(service, definition, ledgerId ?? randomUUID());
			let releaseRun: () => void;
			try {
				releaseRun = claimRun(service, ledgerId, definition);
			} catch (error) {
				if (review) review.loops.release(review.round);
				throw error;
			}
			const release = () => {
				releaseRun();
				if (review) review.loops.release(review.round);
			};
			const parentSessionId = ctx.sessionManager.getSessionId();
			const ownWorkspace = profile.access === "isolated" && node?.profile.access !== "isolated";
			let workspace: IsolatedWorkspace | undefined;
			let child: ChildHandle;
			try {
				workspace = ownWorkspace
					? await options.isolation?.prepare({
							parentSessionId,
							parentCwd: ctx.cwd,
							roleName: definition.name,
							...(origin.kind !== "user" && origin.signal ? { signal: origin.signal } : {}),
							...(origin.kind === "tool"
								? { baseKey: `${parentSessionId}:${turnIndex}` }
								: origin.batch
									? { baseKey: origin.batch.id }
									: {}),
							...(origin.kind === "part" ? { batch: origin.batch } : {}),
						})
					: undefined;
				if (workspace)
					({ mapping, note } = mapDefinition(
						ctx,
						definition,
						profile,
						input.model,
						checks,
						workspace.cwd,
					));
				const history =
					profile.relation === "fork"
						? await service.captureHistory({
								kind: "session",
								sessionId: parentSessionId,
								sessionManager: ctx.sessionManager,
								cut:
									origin.kind === "user"
										? { kind: "at-entry", entryId: origin.leaf }
										: { kind: "before-tool-call", toolCallId: origin.toolCallId },
							})
						: undefined;
				child = await service.createChild({
					parent: parentSessionId,
					visibility: "hidden",
					...(history ? { origin: { kind: "fork-captured", history } } : {}),
					info: {
						createdBy: CREATED_BY[origin.kind],
						roleName: definition.name,
						roleSource: definition.source,
						...(input.background ? { detached: true } : {}),
						profile,
						...(origin.kind === "user" && origin.batch
							? {
									batch: {
										id: origin.batch.id,
										kind: origin.batch.kind,
										label: origin.batch.label,
									},
								}
							: origin.kind === "part"
								? { batch: { ...origin.batch, kind: PARALLEL_BATCH_KIND } }
								: {}),
					},
					...(workspace ? { workspace: { cwd: workspace.cwd } } : {}),
					session: mapping.session,
				});
			} catch (error) {
				release();
				await workspace?.abandon().catch(() => {});
				throw error;
			}
			const refusal = launchRefusal(service, definition.name, ledgerId, origin);
			if (refusal) {
				release();
				await child.dispose();
				await workspace?.abandon().catch(() => {});
				throw new Error(refusal);
			}
			if (workspace) {
				workspace.bind(child.sessionId);
				isolated.set(child.sessionId, workspace);
			}
			if (ledgerId !== undefined) ledgerBookFor(service).assign(child.sessionId, ledgerId);
			if (review) review.loops.join(child.sessionId, review.round.loopId);

			const launched = launch(
				child,
				definition.name,
				withThoroughness(input.task, input.thoroughness),
				{
					...(mapping.maxTurns !== undefined ? { turns: mapping.maxTurns } : {}),
					...(profile.budget.minutes !== undefined ? { minutes: profile.budget.minutes } : {}),
				},
				input.background,
				origin.kind === "tool" ? origin.signal : undefined,
				origin.kind === "tool" ? origin.onUpdate : undefined,
				origin.kind === "user" ? "user" : undefined,
				review,
				origin.kind === "part"
					? origin.delivered
					: origin.kind !== "user" || origin.batch === undefined,
			);
			return { child, launched, note };
		}

		function rememberLeaf(ctx: ExtensionContext): void {
			try {
				settledLeaf = ctx.sessionManager.getLeafId();
			} catch {}
		}

		function settledLeafNow(ctx: ExtensionContext): string | null {
			return ctx.isIdle() ? ctx.sessionManager.getLeafId() : settledLeaf;
		}

		function openUserLedger(
			book: LedgerBook,
			definition: AgentDefinition,
			batch: UserRunBatch | undefined,
		): { ledgerId: string; release: () => void } {
			if (!batch) {
				const ledgerId = book.open(() => ceilingNow().tree ?? {}, budgetReached);
				return { ledgerId, release: () => book.close(ledgerId) };
			}
			let shared = batchLedgers.get(batch.id);
			if (!shared) {
				const turns = definitionProfile(definition).budget.turns;
				shared = {
					id: book.open(
						() => batchTreeBudget(ceilingNow().tree ?? {}, batch.size, turns),
						budgetReached,
					),
					live: 0,
				};
				batchLedgers.set(batch.id, shared);
			}
			const held = shared;
			held.live++;
			return {
				ledgerId: held.id,
				release: () => {
					if (--held.live > 0) return;
					if (batchLedgers.get(batch.id) === held) batchLedgers.delete(batch.id);
					book.close(held.id);
				},
			};
		}

		function userDefinition(ctx: ExtensionContext, agent: string): AgentDefinition {
			if (!isEnabled()) throw new Error("Subagents are disabled in this session.");
			if (!isAgentEnabled(agent)) throw new Error(agentDisabled(agent));
			const definition = discoverFor(ctx).find((d) => d.name === agent);
			if (!definition) throw new Error(`Unknown subagent type "${agent}".`);
			return definition;
		}

		function admitForUser(
			{ agent, access }: UserRunAdmission,
			ctx: ExtensionContext | undefined,
		): void {
			if (!ctx) throw new SubagentStartError("not-ready", NOT_READY);
			try {
				const definition = userDefinition(ctx, agent);
				admittedProfile(definition, access !== undefined ? { access } : {}, allowanceNow(), true);
			} catch (error) {
				throw new SubagentStartError(
					"refused",
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		async function launchForUser(
			{ agent, task, model, access, batch }: UserRunRequest,
			ctx: ExtensionContext | undefined,
		): Promise<{ childSessionId: string }> {
			let service: DelegationService;
			let leaf: string | null;
			try {
				if (!ctx) throw new Error(NOT_READY);
				service = serviceFor(ctx);
				leaf = settledLeafNow(ctx);
			} catch {
				throw new SubagentStartError("not-ready", NOT_READY);
			}
			try {
				const work = task.trim();
				if (!work) throw new Error("Write the task for the subagent after its name.");
				const definition = userDefinition(ctx, agent);
				if (batch && !(batch.id && batch.label && Number.isInteger(batch.size) && batch.size > 0))
					throw new Error("Invalid batch.");
				const { ledgerId, release: closeLedger } = openUserLedger(
					ledgerBookFor(service),
					definition,
					batch,
				);
				let spawned: Awaited<ReturnType<typeof spawnNode>>;
				try {
					spawned = await spawnNode({
						ctx,
						definition,
						task: work,
						request: access !== undefined ? { access } : {},
						model,
						ledgerId,
						allowance: allowanceNow(),
						background: true,
						origin: { kind: "user", leaf, batch },
					});
				} catch (error) {
					closeLedger();
					throw error;
				}
				void spawned.launched.run.then(closeLedger, closeLedger);
				if (batch) return { childSessionId: spawned.child.sessionId };
				const details: SubagentUserRunDetails = {
					childSessionId: spawned.child.sessionId,
					roleName: definition.name,
					task: work,
				};
				notices.push({
					customType: SUBAGENT_USER_RUN_MESSAGE,
					content: userRunText(details),
					details,
				});
				flushCompletions();
				return { childSessionId: spawned.child.sessionId };
			} catch (error) {
				if (error instanceof SubagentStartError) throw error;
				throw new SubagentStartError(
					"refused",
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		interface PartPlan {
			part: BreakdownPart;
			definition: AgentDefinition;
			model: string | undefined;
		}

		function breakdownBudget(parts: readonly BreakdownPart[]): ParallelBreakdown["budget"] {
			const turns = parts.reduce((sum, part) => sum + (part.turns ?? 0), 0);
			const book = ledger && !ledgerStale ? ledger.book : undefined;
			const state = book && ledger ? book.state(ledger.id) : undefined;
			if (state)
				return {
					turns,
					used: state.turns,
					...(state.turnLimit !== undefined ? { limit: state.turnLimit } : {}),
					...(state.turnsMax !== undefined ? { max: state.turnsMax } : {}),
				};
			const tree = ceilingNow().tree ?? {};
			return {
				turns,
				used: 0,
				...(tree.turns !== undefined ? { limit: tree.turns } : {}),
				...(tree.turns !== undefined && tree.turnsMax !== undefined
					? { max: Math.max(tree.turns, tree.turnsMax) }
					: {}),
			};
		}

		async function planBreakdown(
			ctx: ExtensionContext,
			value: unknown,
			edits?: readonly BreakdownEdit[],
		): Promise<{ breakdown: ParallelBreakdown; plans: PartPlan[] }> {
			if (!isEnabled()) throw new Error("Subagents are disabled in this session.");
			const allowance = allowanceNow();
			const provider = options.isolation;
			if (!provider) throw new Error(isolationUnavailable(allowance));
			const input = readParallelInput(value);
			if (typeof input === "string")
				throw new Error(
					`Refused: ${input}. Fix the breakdown and call ${DELEGATE_PARALLEL_TOOL} again.`,
				);
			const definitions = discoverFor(ctx);
			const proposed: PartPlan[] = input.parts.map((part, index) => {
				const name = part.subagent_type ?? "worker";
				if (!isAgentEnabled(name)) throw new Error(agentDisabled(name));
				const outside = spawnRefusal(name, allowance);
				if (outside) throw new Error(outside);
				const definition = definitions.find((d) => d.name === name);
				if (!definition) throw new Error(`Unknown subagent type "${name}".`);
				if (definition.modelInvocable === false) throw new Error(userOnlyRefusal(name));
				if (!writes(definitionProfile(definition, baseDepth).access))
					throw new Error(
						`Refused: "${name}" does not change files; a part needs an agent that edits, such as "worker". Do not retry with it.`,
					);
				const resolved = resolveProfile(
					definitionProfile(definition, baseDepth),
					{ relation: "worker", access: "isolated" },
					allowance,
					{
						name,
						...(definition.relations !== undefined ? { relations: definition.relations } : {}),
					},
				);
				if ("refusal" in resolved) throw new Error(resolved.refusal);
				const { mapping } = mapDefinition(
					ctx,
					definition,
					{ ...resolved.effective, depth: baseDepth + 1 },
					part.model,
					undefined,
				);
				const model = mapping.session.model;
				const label = PARALLEL_LABELS[index] ?? String(index + 1);
				return {
					definition,
					model: part.model,
					part: {
						label,
						title: part.title,
						agent: name,
						task: part.task,
						...(model ? { model: `${model.provider}/${model.id}` } : {}),
						owns: part.owns,
						files: 0,
						...(mapping.maxTurns !== undefined ? { turns: mapping.maxTurns } : {}),
					},
				};
			});
			const kept = editedParts(
				proposed.map((plan) => ({ ...plan, label: plan.part.label, owns: plan.part.owns })),
				edits,
			);
			if (typeof kept === "string") throw new Error(`Refused: ${kept}.`);
			const limit = provider.batchRefusal?.({
				parentSessionId: ctx.sessionManager.getSessionId(),
				size: kept.length,
			});
			if (limit) throw new Error(limit);
			const files = await listBaseFiles(ctx.cwd);
			const plans = kept.map(({ owns, label: _label, ...plan }) => ({
				...plan,
				part: { ...plan.part, owns, files: ownedCount(owns, files) },
			}));
			const parts = plans.map((plan) => plan.part);
			return {
				plans,
				breakdown: {
					goal: input.goal,
					contract: input.contract,
					parts,
					overlaps: findOverlaps(parts, files),
					budget: breakdownBudget(parts),
				},
			};
		}

		async function approveBreakdown(
			ctx: ExtensionContext,
			toolCallId: string,
			breakdown: ParallelBreakdown,
			signal: AbortSignal | undefined,
		): Promise<BreakdownOutcome> {
			if (options.approveBreakdown)
				return options.approveBreakdown(ctx, toolCallId, breakdown, signal);
			if (breakdown.overlaps.length > 0)
				throw new Error(
					`Refused: parts own the same files — ${overlapPairs(breakdown)}. Call ${DELEGATE_PARALLEL_TOOL} again so that no file belongs to two parts.`,
				);
			if (!ctx.hasUI)
				throw new Error(
					`Refused: nobody can approve a breakdown in this session (it has no UI). Do not retry; use Agent or do the work yourself.`,
				);
			const approved = await ctx.ui.confirm(
				`Run ${breakdown.parts.length} parts in parallel?`,
				breakdownText(breakdown),
				signal ? { signal } : undefined,
			);
			return { kind: "response", response: { decision: approved ? "approve" : "reject" } };
		}

		async function launchParts(
			ctx: ExtensionContext,
			plans: readonly PartPlan[],
			breakdown: ParallelBreakdown,
			batch: { id: string; toolCallId: string; ledgerId: string | undefined },
			handle: IsolatedBatchHandle | undefined,
		): Promise<void> {
			for (const { part, definition, model } of plans) {
				if (closed) return;
				if (handle?.signal.aborted) {
					handle.refused(part.label, PART_STOPPED);
					continue;
				}
				try {
					await spawnNode({
						ctx: liveCtx ?? ctx,
						definition,
						task: partTask(breakdown, part, breakdown.parts),
						request: { relation: "worker", access: "isolated" },
						model,
						ledgerId: batch.ledgerId,
						allowance: allowanceNow(),
						background: true,
						origin: {
							kind: "part",
							toolCallId: batch.toolCallId,
							batch: { id: batch.id, label: part.label },
							owns: part.owns,
							delivered: handle === undefined,
							signal: handle?.signal,
						},
					});
				} catch (error) {
					const reason = error instanceof Error ? error.message : String(error);
					handle?.refused(part.label, handle.signal.aborted ? PART_STOPPED : reason);
				}
			}
		}

		const offersParallel = !node && !peer && options.isolation !== undefined;

		function syncParallelTool(): void {
			if (!offersParallel) return;
			const on = isEnabled() && parallelAvailable(ceilingNow());
			const active = pi.getActiveTools();
			const has = active.includes(DELEGATE_PARALLEL_TOOL);
			if (on && !has) pi.setActiveTools([...active, DELEGATE_PARALLEL_TOOL]);
			else if (!on && has)
				pi.setActiveTools(active.filter((name) => name !== DELEGATE_PARALLEL_TOOL));
		}

		function registerParallelTool(): void {
			if (!offersParallel) return;
			pi.registerTool({
				name: DELEGATE_PARALLEL_TOOL,
				label: "Delegate in parallel",
				description: PARALLEL_DESCRIPTION,
				parameters: PARALLEL_PARAMETERS,
				async execute(toolCallId, params, signal, _onUpdate, ctx) {
					const service = serviceFor(ctx);
					const ledgerId = ledgerFor(service);
					const { breakdown } = await planBreakdown(ctx, params);
					const outcome = await approveBreakdown(ctx, toolCallId, breakdown, signal);
					if (outcome.kind === "deferred")
						return {
							content: [{ type: "text", text: BREAKDOWN_PENDING_TEXT }],
							details: { kind: "ack" },
							terminate: true,
						};
					if (outcome.kind === "abandoned")
						return {
							content: [
								{
									type: "text",
									text: "Nothing was started: the chat closed before the user decided.",
								},
							],
							details: { decision: "reject" } satisfies BreakdownResponse,
							terminate: true,
						};
					const response = outcome.response;
					const answer = (text: string) => ({
						content: [{ type: "text" as const, text }],
						details: response,
					});
					if (response.decision === "reject") return answer(rejectedText(response.reason));
					let approved: Awaited<ReturnType<typeof planBreakdown>>;
					try {
						approved = await planBreakdown(ctx, params, response.parts);
					} catch (error) {
						return answer(
							`The user approved the breakdown, but it cannot start: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
					if (approved.breakdown.overlaps.length > 0)
						return answer(overlapText(approved.breakdown));
					if (response.raiseTo !== undefined)
						try {
							raiseBudget(service, ledgerId, response.raiseTo);
						} catch (error) {
							return answer(error instanceof Error ? error.message : String(error));
						}
					const batchId = `p_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
					const provider = options.isolation;
					const handle = provider?.openBatch?.({
						id: batchId,
						parentSessionId: ctx.sessionManager.getSessionId(),
						toolCallId,
						goal: approved.breakdown.goal,
						contract: approved.breakdown.contract,
						parts: approved.plans.map(({ part }) => ({
							label: part.label,
							title: part.title,
							roleName: part.agent,
							owns: part.owns,
							...(part.model ? { model: part.model } : {}),
						})),
					});
					void launchParts(
						ctx,
						approved.plans,
						approved.breakdown,
						{ id: batchId, toolCallId, ledgerId },
						handle,
					);
					return answer(
						startedText(
							approved.breakdown,
							batchId,
							handle !== undefined,
							provider?.agentMayApply?.() === true,
							response.raiseTo,
						),
					);
				},
			});
		}

		async function checkBreakdownFor(
			input: unknown,
			edits?: readonly BreakdownEdit[],
		): Promise<ParallelBreakdown> {
			const ctx = liveCtx;
			if (!ctx || !offersParallel) throw new SubagentStartError("not-ready", NOT_READY);
			try {
				return (await planBreakdown(ctx, input, edits)).breakdown;
			} catch (error) {
				throw new SubagentStartError(
					"refused",
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		const launcher = {
			launch: (request: UserRunRequest) => launchForUser(request, liveCtx),
			admit: (request: UserRunAdmission) => admitForUser(request, liveCtx),
			check: checkBreakdownFor,
		};

		if (!node)
			pi.registerCommand("agent", {
				description: "Start a subagent in the background yourself: /agent <name> <task>",
				handler: async (args, ctx) => {
					const match = /^(\S+)\s+(\S[\s\S]*)$/.exec(args.trim());
					if (!match?.[1] || !match[2]) {
						ctx.ui.notify("Usage: /agent <name> <task>", "warning");
						return;
					}
					try {
						const { childSessionId } = await launchForUser(
							{ agent: match[1], task: match[2] },
							ctx,
						);
						ctx.ui.notify(`Started "${match[1]}" in the background: ${childSessionId}`, "info");
					} catch (error) {
						ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
					}
				},
			});

		const offersPeers = options.peerHost !== undefined && !node;

		function registerAgentTool(sessionCtx: ExtensionContext): void {
			const advertised = allowanceNow();
			const discovered = discoverFor(sessionCtx).filter(
				(d) =>
					isAgentEnabled(d.name) &&
					(advertised.agents === "all" || advertised.agents.includes(d.name)),
			);
			const definitions = discovered.filter((d) => d.modelInvocable !== false);
			const userOnly = new Set(
				discovered.filter((d) => d.modelInvocable === false).map((d) => d.name),
			);
			const known = agentListLines(definitions, derive);

			pi.registerTool({
				name: "Agent",
				label: "Agent",
				description: `Delegate a task to a specialized subagent with its own isolated context window.
The subagent works autonomously and non-interactively: give it one complete, self-contained task
(everything it must know goes in the task text) and it returns a final report. Issue several Agent
calls in ONE message to run subagents in parallel; sequence dependent steps yourself across turns.
Set run_in_background for long tasks: you get the session id immediately, and the subagent's report
is delivered to you automatically, before your next step while you work or as a new turn when you
are idle. Do not poll get_subagent_result or sleep to wait; to wait, end your turn. Use
get_subagent_result only to check a run's status or re-read a finished report. Leave model out to
run on your own model. Set model only to choose another available model for an unpinned agent; a
definition's pinned model always wins, ignoring the invocation model and its suffix. A model
reference with no whole-reference match may end in
:<thinking> (${THINKING_LEVELS.join(", ")}). Whole-reference matches keep their meaning.
An informal name such as "opus" or "anthropic/sonnet 4.5" resolves to the newest model of the one
family it names; a name matching several providers, families or sizes fails and lists the
candidates as provider/id, so retry with one of them or ask the user. Explicit
definition thinking overrides a suffix; without either, thinking inherits the parent. Pi clamps thinking to model capabilities.
Subagents cannot call MCP tools (mcp__*, tool_search, the MCP resource tools): call those yourself and put what the
subagent needs in the task.
Each type below lists its default capabilities. A call may override them: relation ("worker" starts
fresh; "fork" starts from a copy of this conversation up to this call, so the task needs only the new
instruction), access ("read-only", "verify" = read-only plus the project's check commands,
"isolated" = edits in its own git worktree, applied to your workspace only after review, or "edit"), spawn_depth and spawn_agents (whether and which subagents it may start),
background_commands, max_turns, and max_minutes (told to wrap up at the limit, stopped a minute
later). thoroughness ("quick", "medium", "very thorough") halves or doubles a type's default turn and
time budget and tells the subagent how deep to go. A call may grant more than a type's default but
never more than your allowance, the last line below:
a value above it is refused and must not be retried, while a default above it is lowered silently.
A type may allow only some relations or run at most a few times per user request; a call outside
that is refused. A read-only or verify subagent's bash runs only read-only commands (and, for
verify, the project's checks).
Set resume to the session id of one of your own finished or stopped subagents to send it back with a
new task: it keeps its conversation and capabilities, and max_turns or max_minutes may be raised
within your allowance. All subagents of one user request share a turn budget (and an optional cost
cap): when it runs out they are told to wrap up, the top-level chat is told how to continue, and they
are stopped at 125%. Only the top-level chat raises it, with tree_budget_turns up to its maximum.
A type that "may ask you" can stop to ask a question: it reaches you as a subagent-question message
(or as the early result of a foreground call, the subagent then continuing in the background) and the
subagent waits until you reply with answer_subagent.${offersPeers ? `\n${PEERS_DESCRIPTION}` : ""}

Available subagent types:
${known}

Your allowance for a subagent: ${describeAllowance(advertised, node ? false : ceilingNow().tree)}${offersPeers ? `; relation peer ${ceilingNow().peers === true ? "allowed" : "off"}` : ""}.`,
				parameters: Type.Object({
					subagent_type: Type.Optional(
						Type.String({
							description:
								'The agent definition to run, e.g. "scout"; required unless resume is set',
						}),
					),
					task: Type.String({
						description: "The complete, self-contained task for the subagent",
					}),
					model: Type.Optional(
						Type.String({
							description:
								'Leave out to use the parent model. Otherwise an available model for an unpinned agent: "provider/id" or "provider/id:thinking" (a bare id, id prefix or informal name like "opus" also works). Whole-reference matches win; a definition pin ignores this value, and definition thinking overrides a suffix.',
						}),
					),
					run_in_background: Type.Optional(
						Type.Boolean({
							description: "Do not wait: return the child session id immediately",
						}),
					),
					relation: Type.Optional(
						Type.Enum(["worker", "fork", "peer"], {
							type: "string",
							description:
								'"worker" starts with a fresh context; "fork" starts from a copy of this conversation up to this call; "peer" starts a visible chat the user can talk to, where this host offers it.',
						}),
					),
					notify_parent: Type.Optional(
						Type.Enum([...PEER_NOTIFY_POLICIES], {
							type: "string",
							description:
								'For relation "peer": when the peer chat reports to you. "auto" (default) after every run and when it waits for the user; "stuck" only when it fails, is cut off or waits for the user; "off" never',
						}),
					),
					access: Type.Optional(
						Type.Enum(["read-only", "verify", "edit", "isolated"], {
							type: "string",
							description:
								'"read-only" cannot change files; "verify" is read-only but may run the project\'s check commands; "isolated" changes files in its own git worktree, which reach your workspace only when applied; "edit" changes files in your workspace.',
						}),
					),
					spawn_depth: Type.Optional(
						Type.Integer({
							minimum: 0,
							description: "Levels of subagents this subagent may start below itself; 0 = none",
						}),
					),
					spawn_agents: Type.Optional(
						Type.Array(Type.String(), {
							description: "The agent types this subagent may start",
						}),
					),
					background_commands: Type.Optional(
						Type.Boolean({ description: "Whether this subagent may run background commands" }),
					),
					max_turns: Type.Optional(
						Type.Integer({ minimum: 1, description: "Stop this subagent after this many turns" }),
					),
					max_minutes: Type.Optional(
						Type.Number({
							exclusiveMinimum: 0,
							maximum: MAX_MINUTES_LIMIT,
							description: "Tell this subagent to wrap up after this many minutes",
						}),
					),
					thoroughness: Type.Optional(
						Type.Enum([...THOROUGHNESS_LEVELS], {
							type: "string",
							description:
								'How deep to go: "quick" halves the type\'s default turn and time budget, "very thorough" doubles it; max_turns and max_minutes still win',
						}),
					),
					resume: Type.Optional(
						Type.String({
							description:
								"Session id of one of your own finished or stopped subagents: run it again with this task, keeping its conversation and capabilities",
						}),
					),
					tree_budget_turns: Type.Optional(
						Type.Integer({
							minimum: 1,
							description:
								"Raise this request's subagent turn budget to this many turns (top-level chat only, up to the maximum in your allowance)",
						}),
					),
				}),
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					if (!isEnabled()) throw new Error("Subagents are disabled in this session.");
					const service = serviceFor(ctx);
					const ledgerId = ledgerFor(service);
					if (params.tree_budget_turns !== undefined)
						raiseBudget(service, ledgerId, params.tree_budget_turns);
					const background = params.run_in_background === true;
					if (params.resume !== undefined) {
						const overridden = (
							[
								"model",
								"relation",
								"access",
								"spawn_depth",
								"spawn_agents",
								"background_commands",
							] as const
						).filter((key) => params[key] !== undefined);
						if (overridden.length > 0)
							throw new Error(
								`resume keeps the subagent's own capabilities and model; drop ${overridden.join(", ")} and retry, or start a new subagent.`,
							);
						const found = service.findChild(params.resume);
						const child =
							found?.record.parentSessionId === ctx.sessionManager.getSessionId()
								? found
								: undefined;
						if (!child && offersPeers) {
							const resumed = await resumePeer(
								ctx,
								params.resume,
								params,
								service,
								ledgerId,
								definitions,
							);
							if (resumed) return resumed;
						}
						if (!child)
							throw new Error(
								`Unknown subagent session ${params.resume}: only your own subagents can be resumed, and none is lost to a host restart yet.`,
							);
						const status = child.snapshot?.status;
						if (status === "queued" || status === "running")
							throw new Error(
								`Subagent ${child.sessionId} is still ${status}; its report arrives on its own. Resume it once it has finished.`,
							);
						const profile = child.record.info.profile;
						const roleName = child.record.info.roleName ?? "subagent";
						if (!isNodeProfile(profile))
							throw new Error(
								`Subagent ${child.sessionId} was not started by Agent and cannot be resumed.`,
							);
						if (params.subagent_type !== undefined && params.subagent_type !== roleName)
							throw new Error(
								`Subagent ${child.sessionId} is a "${roleName}", not "${params.subagent_type}"; leave subagent_type out to resume it.`,
							);
						if (!isAgentEnabled(roleName)) throw new Error(agentDisabled(roleName));
						if (userOnly.has(roleName)) throw new Error(userOnlyRefusal(roleName));
						const allowance = allowanceNow();
						const above = resumeRefusal(profile, allowance);
						if (above) throw new Error(above);
						const resolved = resolveProfile(
							profile,
							{
								...(params.max_turns !== undefined ? { maxTurns: params.max_turns } : {}),
								...(params.max_minutes !== undefined ? { maxMinutes: params.max_minutes } : {}),
							},
							allowance,
						);
						if ("refusal" in resolved) throw new Error(resolved.refusal);
						const exhausted = budgetRefusal(service, ledgerId);
						if (exhausted) throw new Error(exhausted);
						const definition = definitions.find((d) => d.name === roleName);
						const review = claimReview(
							service,
							definition,
							reviewLoopsFor(service).loopOf(child.sessionId) ?? ledgerId ?? randomUUID(),
						);
						let releaseResumeRun: () => void;
						try {
							releaseResumeRun = claimRun(service, ledgerId, definition);
						} catch (error) {
							if (review) review.loops.release(review.round);
							throw error;
						}
						const settledAway = isolated.get(child.sessionId)?.resume?.();
						if (settledAway) {
							if (review) review.loops.release(review.round);
							releaseResumeRun();
							throw new Error(settledAway);
						}
						if (ledgerId !== undefined) ledgerBookFor(service).assign(child.sessionId, ledgerId);
						if (review) review.loops.join(child.sessionId, review.round.loopId);
						const launched = launch(
							child,
							roleName,
							withThoroughness(params.task, params.thoroughness),
							resolved.effective.budget,
							background,
							signal,
							onUpdate,
							undefined,
							review,
						);
						return finish(launched, child, roleName, background, toolCallId, "Resumed");
					}
					const subagentType = params.subagent_type;
					if (subagentType === undefined)
						throw new Error("subagent_type is required unless resume is set.");
					const peerHost = params.relation === "peer" ? options.peerHost : undefined;
					if (params.relation === "peer" && (!peerHost || node))
						throw new Error(node ? PEER_FROM_SUBAGENT : PEER_UNAVAILABLE);
					if (!isAgentEnabled(subagentType)) {
						throw new Error(agentDisabled(subagentType));
					}
					const allowance = allowanceNow();
					const outsideSpawnList = spawnRefusal(subagentType, allowance);
					if (outsideSpawnList) throw new Error(outsideSpawnList);
					if (userOnly.has(subagentType)) throw new Error(userOnlyRefusal(subagentType));
					const definition = definitions.find((d) => d.name === subagentType);
					if (!definition) {
						throw new Error(
							`Unknown subagent type "${subagentType}". Available:\n${agentListLines(definitions, derive)}`,
						);
					}
					const capabilities: ProfileRequest = {
						...(params.access !== undefined ? { access: params.access } : {}),
						...(params.spawn_depth !== undefined ? { spawnDepth: params.spawn_depth } : {}),
						...(params.spawn_agents !== undefined ? { spawnAgents: params.spawn_agents } : {}),
						...(params.background_commands !== undefined
							? { backgroundCommands: params.background_commands }
							: {}),
						...(params.max_turns !== undefined ? { maxTurns: params.max_turns } : {}),
						...(params.max_minutes !== undefined ? { maxMinutes: params.max_minutes } : {}),
					};
					if (peerHost)
						return startPeer(
							peerHost,
							ctx,
							definition,
							{
								task: params.task,
								model: params.model,
								thoroughness: params.thoroughness,
								notify: params.notify_parent,
							},
							capabilities,
							allowance,
							service,
							ledgerId,
						);
					const { child, launched, note } = await spawnNode({
						ctx,
						definition,
						task: params.task,
						thoroughness: params.thoroughness,
						request: {
							...(params.relation !== undefined ? { relation: params.relation } : {}),
							...capabilities,
						},
						model: params.model,
						ledgerId,
						allowance,
						background,
						origin: { kind: "tool", toolCallId, signal, onUpdate },
					});
					return finish(launched, child, definition.name, background, toolCallId, "Started", note);
				},
			});
		}

		pi.on("before_agent_start", (event, ctx) => {
			if (event.messageType === "user") {
				for (const completion of pending) completion.stopped = false;
				if (!node) ledgerStale = true;
			}
			rememberLeaf(ctx);
			registerAgentTool(ctx);
		});

		const agentApply = node ? undefined : options.isolation;

		function syncApplyTool(): void {
			if (!agentApply?.applyForAgent || !agentApply.agentMayApply) return;
			const on = isEnabled() && agentApply.agentMayApply();
			const active = pi.getActiveTools();
			const has = active.includes(APPLY_CHANGES_TOOL);
			if (on && !has) pi.setActiveTools([...active, APPLY_CHANGES_TOOL]);
			else if (!on && has) pi.setActiveTools(active.filter((name) => name !== APPLY_CHANGES_TOOL));
		}

		function registerApplyTool(): void {
			const provider = agentApply;
			if (!provider?.applyForAgent || !provider.agentMayApply) return;
			pi.registerTool({
				name: APPLY_CHANGES_TOOL,
				label: "Apply subagent changes",
				description:
					'Apply the changes one of your isolated subagents (access "isolated") made in its own worktree to your workspace, or every part of a finished delegate_parallel batch in order. Only changes that merge cleanly are applied; when they conflict with your workspace, nothing is written and the user resolves the conflict: tell the user instead of retrying.',
				parameters: Type.Object({
					session_id: Type.String({
						description:
							"The session id of your isolated subagent whose run has finished, or the id of a delegate_parallel batch",
					}),
				}),
				async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
					const spawnerSessionId = ctx.sessionManager.getSessionId();
					const found = serviceFor(ctx).findChild(params.session_id);
					const status = found?.snapshot?.status;
					const own = found?.record.parentSessionId === spawnerSessionId;
					if (own && (status === "queued" || status === "running"))
						throw new Error(
							`Subagent ${params.session_id} is still ${status}; apply its changes once its report has arrived.`,
						);
					if (!provider.agentMayApply?.())
						throw new Error(
							"Refused: the user applies isolated subagents' changes (their settings). Tell the user the changes are ready to review; do not retry.",
						);
					const text = await provider.applyForAgent?.({
						spawnerSessionId,
						childSessionId: params.session_id,
					});
					return { content: [{ type: "text", text: text ?? "" }], details: {} };
				},
			});
		}

		pi.on("session_start", (_event, sessionCtx) => {
			const sessionId = sessionCtx.sessionManager.getSessionId();
			if (parentSessionId !== undefined && parentSessionId !== sessionId)
				throw new Error("Subagents belong to a different session");
			parentSessionId ??= sessionId;
			binding.isIdle = () => sessionCtx.isIdle();
			if (!closed) sender = binding;
			liveCtx = sessionCtx;
			rememberLeaf(sessionCtx);
			if (!closed && !node) {
				userLauncher = launcher;
				dialogCtx = sessionCtx;
			}
			if (options.service) attachQuestions(options.service, sessionId);
			attachPeerReports(sessionId);
			registerAgentTool(sessionCtx);
			registerQuestionTools();
			registerApplyTool();
			registerParallelTool();
			pi.registerTool({
				name: "get_subagent_result",
				label: "Get subagent result",
				description:
					"Collect the result or current status of a subagent started with Agent (typically one started with run_in_background).",
				parameters: Type.Object({
					session_id: Type.String({ description: "The child session id returned by Agent" }),
				}),
				async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
					const service = serviceFor(ctx);
					const found = service.findChild(params.session_id);
					const child =
						found?.record.parentSessionId === ctx.sessionManager.getSessionId() ? found : undefined;
					const peerStatus =
						!child && offersPeers
							? await options.peerHost?.status(ctx.sessionManager.getSessionId(), params.session_id)
							: undefined;
					if (peerStatus) {
						dropPeerReports(peerStatus.sessionId);
						return {
							content: [{ type: "text", text: peerStatusText(peerStatus) }],
							details: {},
						};
					}
					if (!child) {
						const transcript = deriveChildSessionFile(
							delegationRoot,
							scope,
							ctx.sessionManager.getSessionId(),
							params.session_id,
						);
						throw new Error(
							`Unknown subagent session ${params.session_id}. If the host restarted, the in-memory run registry was lost${
								transcript
									? `; the transcript survives at ${transcript}`
									: " and no transcript was found for it under this session"
							}.`,
						);
					}
					const snapshot = child.collectResult();
					if (!snapshot) {
						return {
							content: [{ type: "text", text: "The subagent has not been given a task yet." }],
							details: {},
						};
					}
					const status = snapshot.status;
					if (status === "queued" || status === "running") {
						return {
							content: [
								{
									type: "text",
									text: `Still ${status}. Its report is delivered to you automatically when it finishes: continue with other work or end your turn instead of polling.`,
								},
							],
							details: snapshot.details,
						};
					}
					const report = await runReports.get(child.sessionId);
					const details = withExtras(snapshot.details, report);
					const userPlan =
						child.record.info.createdBy === USER_RUN_CREATED_BY ? details.plan : undefined;
					return {
						content: [
							{
								type: "text",
								text: `${pulledReport({ ...snapshot, status })}${userPlan ? planNote(userPlan) : ""}${reportNote(report)}`,
							},
						],
						details,
					};
				},
			});

			if (!isEnabled()) {
				pi.setActiveTools(
					pi
						.getActiveTools()
						.filter(
							(name) =>
								name !== ANSWER_SUBAGENT_TOOL &&
								!SUBAGENT_TOOLS.some((toolName) => toolName === name),
						),
				);
			}
			syncApplyTool();
			syncParallelTool();
			flushCompletions();
		});

		function registerPeerAskTool(owner: PeerNode): void {
			pi.registerTool({
				name: ASK_TOOLS.parent,
				label: "Ask parent",
				description: askDescription("your parent"),
				parameters: QUESTION_PARAMETERS,
				async execute(_toolCallId, params, signal, _onUpdate, ctx) {
					const text = await questionBookFor(serviceFor(ctx)).ask(
						ctx.sessionManager.getSessionId(),
						{
							question: params.question,
							...(params.options !== undefined
								? { options: params.options.slice(0, MAX_QUESTION_OPTIONS) }
								: {}),
							...(params.context !== undefined ? { context: params.context } : {}),
							...(params.approval !== undefined ? { approval: params.approval } : {}),
						},
						"parent",
						signal ?? new AbortController().signal,
						{ parentSessionId: owner.spawnerSessionId, roleName: owner.roleName },
					);
					return { content: [{ type: "text", text }], details: {} };
				},
			});
		}

		function registerQuestionTools(): void {
			pi.registerTool({
				name: ANSWER_SUBAGENT_TOOL,
				label: "Answer subagent",
				description: ANSWER_DESCRIPTION,
				parameters: Type.Object({
					question_id: Type.String({
						description: "The question_id the subagent's question named",
					}),
					answer: Type.Optional(Type.String({ description: "Your answer" })),
					forward: Type.Optional(
						Type.Boolean({
							description: "true to pass the question on to whoever you would ask",
						}),
					),
					decline: Type.Optional(
						Type.String({ description: "Why you do not answer; may be short" }),
					),
				}),
				async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
					const book = questionBookFor(serviceFor(ctx));
					const given = [
						params.answer !== undefined,
						params.forward === true,
						params.decline !== undefined,
					].filter(Boolean).length;
					if (given !== 1)
						throw new Error(
							"Give exactly one of answer, forward: true or decline, then call answer_subagent again.",
						);
					const reply =
						params.answer !== undefined
							? { answer: params.answer }
							: params.forward === true
								? { forward: true as const }
								: { decline: params.decline ?? "" };
					const text = book.answer(params.question_id, ctx.sessionManager.getSessionId(), reply);
					deliveredQuestions.delete(params.question_id);
					return { content: [{ type: "text", text }], details: {} };
				},
			});
			if (peer?.profile.ask === "parent") registerPeerAskTool(peer);
			const ask = node?.profile.ask;
			if (!node || ask === undefined || ask === "none") return;
			const childSessionId = node.sessionId;
			const route = ask;
			pi.registerTool({
				name: ASK_TOOLS[ask],
				label: ask === "user" ? "Ask the user" : "Ask parent",
				description: askDescription(ask === "user" ? "the user" : "your parent"),
				parameters: QUESTION_PARAMETERS,
				async execute(_toolCallId, params, signal, _onUpdate, ctx) {
					const book = questionBookFor(serviceFor(ctx));
					const text = await book.ask(
						childSessionId,
						{
							question: params.question,
							...(params.options !== undefined
								? { options: params.options.slice(0, MAX_QUESTION_OPTIONS) }
								: {}),
							...(params.context !== undefined ? { context: params.context } : {}),
							...(params.approval !== undefined ? { approval: params.approval } : {}),
						},
						route,
						signal ?? new AbortController().signal,
					);
					return { content: [{ type: "text", text }], details: {} };
				},
			});
		}
	};
	async function startForUser(request: UserRunRequest): Promise<{ childSessionId: string }> {
		const bound = userLauncher;
		if (closed || !bound) throw new SubagentStartError("not-ready", NOT_READY);
		return bound.launch(request);
	}

	async function checkForUser(request: UserRunAdmission): Promise<void> {
		const bound = userLauncher;
		if (closed || !bound) throw new SubagentStartError("not-ready", NOT_READY);
		bound.admit(request);
	}

	async function checkBreakdown(
		input: unknown,
		edits?: readonly BreakdownEdit[],
	): Promise<ParallelBreakdown> {
		const bound = userLauncher;
		if (closed || !bound) throw new SubagentStartError("not-ready", NOT_READY);
		return bound.check(input, edits);
	}

	function notify(notice: OwnerNotice): void {
		if (closed) return;
		notices.push(notice);
		flushCompletions();
	}

	return {
		extension,
		flushCompletions,
		startForUser,
		checkForUser,
		checkBreakdown,
		notify,
		dispose,
	};
}
