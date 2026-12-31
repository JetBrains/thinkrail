import type { KeybindingOverrides } from "./keybindingChord";
import type { MatchTier } from "./match";
import type { SessionState, ThinkingLevel, WireModel } from "./piProtocol";

export interface SessionStateRecord {
	sessionId: string;
	workspaceId: string;
	projectId: string;
	state: SessionState;
	title?: string;
	firstPrompt?: string;
	/** v156: the chat is a peer another chat started. */
	peerOf?: PeerLink;
}

export const FIRST_PROMPT_MAX_LENGTH = 200;

const SKILL_BLOCK = /^\s*<skill name="([^"]+)"[^>]*>[\s\S]*?<\/skill>\s*/;
const SKILL_COMMAND = /^\s*\/skill:(\S+)\s*/;

export function clampToCodePoints(text: string, maxUnits: number): string {
	if (text.length <= maxUnits) return text;
	const last = text.charCodeAt(maxUnits - 1);
	return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maxUnits - 1 : maxUnits);
}

const PACKAGE_HEADER = /^<[a-z][\w-]*(?:\s[^<>]*)?>$/;
const HEAD_SCAN_LIMIT = FIRST_PROMPT_MAX_LENGTH * 4;

function firstNonBlankLine(text: string): string | undefined {
	let start = 0;
	while (start < text.length) {
		const newline = text.indexOf("\n", start);
		const end = newline === -1 ? text.length : newline;
		const line = text
			.slice(start, Math.min(end, start + HEAD_SCAN_LIMIT))
			.replace(/\s+/g, " ")
			.trim();
		if (line) return line;
		if (newline === -1) break;
		start = newline + 1;
	}
	return undefined;
}

export function firstPromptHead(text: string | undefined): string | undefined {
	if (!text) return undefined;
	const skill = SKILL_BLOCK.exec(text) ?? SKILL_COMMAND.exec(text);
	const body = skill ? text.slice(skill[0].length) || `/skill:${skill[1]}` : text;
	const line = firstNonBlankLine(body);
	if (!line || PACKAGE_HEADER.test(line)) return undefined;
	return clampToCodePoints(line, FIRST_PROMPT_MAX_LENGTH);
}

export function firstPromptOfTexts(texts: Iterable<string>): string | undefined {
	for (const text of texts) {
		if (isControlMessage(text)) continue;
		const head = firstPromptHead(text);
		if (head) return head;
	}
	return undefined;
}

export interface Project {
	id: string;
	name: string;
	path: string;
	slug: string;
	lastOpened: number;
	/** Open projects list highest rank first; absent reads as `lastOpened`. */
	rank?: number;
	/** The one built-in container of chats without a project: not a repository, never git, never closed. */
	kind?: "chats";
	closed?: true;
	trusted?: boolean;
	acknowledgedSkills?: string[];
	disabledSkills?: string[];
	disabledGroups?: string[];
	/** Skill groups switched on for this project although `AppConfig.otherAgentSkills` leaves them off. */
	enabledGroups?: string[];
	/**
	 * pi-level trust for the project's native `.pi/` resources, separate from the alias-skill `trusted`
	 * grant; absent (a record that predates pi-level trust) reads as untrusted. Never enables MCP servers by itself.
	 */
	piResourceTrust?: "granted" | "untrusted";
	/** Approved repo-defined MCP entries: server name → fingerprint of the original project-file entry. */
	mcpApprovals?: Record<string, string>;
	/** Per-project enablement/exposure of user-level MCP servers (never written to `.pi/mcp.json`). */
	mcpOverrides?: Record<string, McpProjectOverride>;
	/** "Always allow" MCP tools per server name (never written to `.pi/mcp.json`). */
	mcpToolGrants?: Record<string, McpToolGrant>;
	/**
	 * v151: the commands a `verify` subagent may run besides read-only ones; seeded from `package.json`
	 * scripts once the project is trusted, then the user's list. Absent = not seeded yet.
	 */
	checkCommands?: string[];
	/**
	 * v158: the git-ignored paths an isolated subagent's worktree gets as copy-on-write copies (dependencies,
	 * `.env` files); seeded with the ignored `node_modules` folders down to 3 levels and `.env*` files at an
	 * isolated subagent's first start, then the user's list. Absent = not seeded yet.
	 */
	isolatedCopyPaths?: string[];
	/**
	 * v158: what installs an isolated worktree's dependencies where copy-on-write is unavailable (e.g.
	 * `bun install`); seeded from the lockfile once the project is trusted, `""` = none. Absent = not seeded yet.
	 */
	setupCommand?: string;
}

/** Limits on `Project.isolatedCopyPaths`: how many, and how long each may be. */
export const ISOLATED_COPY_PATHS = { maxCount: 50, maxLength: 300 } as const;

/** Relative, `..`-free, deduplicated paths within `ISOLATED_COPY_PATHS`; null when `value` is not such a list. */
export function normalizeIsolatedCopyPaths(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	const paths: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || /[\r\n\0]/.test(entry)) return null;
		const path = entry.trim().replace(/\\/g, "/").replace(/\/+$/, "");
		if (path.length > ISOLATED_COPY_PATHS.maxLength) return null;
		if (!path) continue;
		if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split("/").includes(".."))
			return null;
		if (!paths.includes(path)) paths.push(path);
	}
	return paths.length <= ISOLATED_COPY_PATHS.maxCount ? paths : null;
}

/** The longest setup command a project may keep. */
export const SETUP_COMMAND_MAX_LENGTH = 500;

/** Limits on `Project.checkCommands`: how many, and how long each may be. */
export const CHECK_COMMANDS = { maxCount: 20, maxLength: 200 } as const;

/** Trimmed, deduplicated, blank-free and within `CHECK_COMMANDS`; null when `value` is not such a list. */
export function normalizeCheckCommands(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	const commands: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || /[\r\n]/.test(entry)) return null;
		const command = entry.trim();
		if (command.length > CHECK_COMMANDS.maxLength) return null;
		if (command && !commands.includes(command)) commands.push(command);
	}
	return commands.length <= CHECK_COMMANDS.maxCount ? commands : null;
}

export function projectRank(project: Pick<Project, "rank" | "lastOpened">): number {
	return project.rank ?? project.lastOpened;
}

export function compareProjectRank(
	a: Pick<Project, "id" | "rank" | "lastOpened">,
	b: Pick<Project, "id" | "rank" | "lastOpened">,
): number {
	return projectRank(b) - projectRank(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Tools (pi tool names) granted while the server keeps the command + args or URL hashed as `target`. */
export interface McpToolGrant {
	target: string;
	tools: string[];
}

export type ProjectPathStatus = { kind: "repo" | "initable" | "missing" | "notDirectory" };

/** A kind of the project's own pi resources; `extensions` and `settings` run code on the host. */
export type ProjectResourceKind =
	| "extensions"
	| "settings"
	| "skills"
	| "prompts"
	| "themes"
	| "systemPrompt"
	| "subagents";

/**
 * What a project's trust grant would load, for the trust notice; alias skill names show only after trust.
 * `mcpServers` counts the entries of the project's `.pi/mcp.json`, each approved separately.
 */
export interface ProjectTrustSummary {
	aliasSkills: string[];
	/** The kinds of the project's own pi resources a pi-level grant would load; empty when none. */
	piResources: ProjectResourceKind[];
	mcpServers?: number;
}

export interface DiffStats {
	added: number;
	removed: number;
}

export type SubagentOverride = "on" | "off";

/**
 * The most a subagent may do to files: `read-only` < `verify` (also runs the project's checks) <
 * `isolated` (v158: edits in its own worktree, applied after review) < `edit`.
 */
export type SubagentAccess = "read-only" | "verify" | "isolated" | "edit";

export type SubagentRelation = "worker" | "fork";

/** A subagent model tier's setting: `auto` picks from the available models, a model pins it. */
export type SubagentTierModel = "auto" | WireModel;

/** The advisor's model: the strongest from another or the same provider, or one model. */
export type SubagentAdvisorModel =
	| "strongest-other-provider"
	| "strongest-same-provider"
	| WireModel;

/** A workspace's values over the global subagent ceiling; an absent field follows global, and it may be higher. */
export interface SubagentCeilingOverride {
	access?: SubagentAccess;
	maxDepth?: number;
	backgroundCommands?: boolean;
	/** v156: whether a chat may start peer chats. */
	peers?: boolean;
	/** `false` = no tree turn budget in this workspace. */
	treeTurns?: number | false;
	/** `false` = no tree dollar budget in this workspace. */
	treeCostUsd?: number | false;
}

/** The ceiling in force for a workspace: its override over the global settings, field by field. */
export interface SubagentCeiling {
	access: SubagentAccess;
	maxDepth: number;
	backgroundCommands: boolean;
	peers: boolean;
	treeTurns: number | null;
	/** The most the top-level chat may raise `treeTurns` to; never below it. */
	treeTurnsMax: number;
	treeCostUsd: number | null;
}

/** `workspace.setSubagentCeiling` patch: a value sets that field, `null` clears it back to global. */
export type SubagentCeilingPatch = {
	[K in keyof SubagentCeilingOverride]?: Exclude<SubagentCeilingOverride[K], undefined> | null;
};

/** `"settled"` = the user parked the workspace on the shelf; `"active"` = the user pinned it live. */
export type SettledOverride = "settled" | "active";

export const DEFAULT_WORKSPACE_NAME = "Default";

export interface Workspace {
	id: string;
	projectId: string;
	/** `chat`: a projectless chat's own folder in the Chats container — never a git checkout, `branch`/`baseBranch` are "". */
	kind?: "default" | "external" | "chat";
	name: string;
	branch: string;
	worktreePath: string;
	baseBranch: string;
	diffBase?: string;
	renamed?: boolean;
	/** Session id of the chat whose `set_title` temporarily kept its branch; published branches never owe a move. */
	branchNamePending?: string;
	initialTerminalPending?: true;
	diffStats?: DiffStats;
	skillOverrides?: Record<string, "on" | "off">;
	subagentsOverride?: SubagentOverride;
	/** Per-chat concurrent-subagent limit for this workspace; absent = the global `subagentMaxConcurrent`. */
	subagentMaxConcurrentOverride?: number;
	subagentCeilingOverride?: SubagentCeilingOverride;
	/** Newest real activity (chat/agent turn, terminal input, HEAD move) in ms; viewing never counts. */
	lastActiveAt?: number;
	settledOverride?: SettledOverride;
	settledQuestions?: Record<string, { runId: string | null; interactionId: string }>;
	settledAt?: number;
	/** The host's last-known review for the branch; refreshed host-side so every client sees one state. */
	review?: OpenBranchReview;
	/** A chat whose deletion started but did not finish; the UI offers Retry and nothing else. */
	deletionPending?: true;
	/** Where a chat without a project was continued: the workspaces (and their first chats) its summary went to. */
	continuedTo?: ChatContinuationLink[];
}

export interface ChatContinuationLink {
	/** The gesture that made the link: a continuation card finds its outcome here after a host restart. */
	operationId: string;
	projectId: string;
	workspaceId: string;
	sessionId: string;
}

export type BranchReviewState = "open" | "merged" | "closed";

export interface OpenBranchReview {
	kind: "pull-request" | "merge-request";
	number: number;
	/** The review's web page, when the provider reported one — what makes the `PR #N` chip a link. */
	url?: string;
	/** Absent on a pre-v78 host, which only ever reported open reviews. */
	state?: BranchReviewState;
	/** When the provider merged or closed the review, in ms. */
	changedAt?: number;
	/** `workspace.openReview` only: local commits origin/<branch> doesn't have yet. */
	unpushedCommits?: number;
	/**
	 * `workspace.openReview` only: last-known commits on origin/<branch> that HEAD doesn't have (the
	 * tracking ref may be cached when the fetch fails). A plain push must wait until they're integrated;
	 * this does not imply the checkout rewrote history or that a force-push is appropriate.
	 */
	behindCommits?: number;
	/** v88 `workspace.branchStatus` only: an open GitHub PR's live review facts. Never in the host snapshot. */
	details?: ReviewDetails;
}

export type ReviewDecision = "approved" | "changes_requested" | "review_required";

/** GitHub's `mergeStateStatus`, lower-cased. */
export type ReviewMergeState =
	| "clean"
	| "unstable"
	| "has_hooks"
	| "blocked"
	| "behind"
	| "dirty"
	| "draft"
	| "unknown";

export type MergeMethod = "squash" | "merge" | "rebase";

export interface ReviewChecks {
	passing: number;
	pending: number;
	failing: number;
	/** Bounded, in the provider's order. */
	failingNames: string[];
}

export interface ReviewDetails {
	draft: boolean;
	/** The branch the PR merges into now — it may have been retargeted since the workspace was made. */
	base?: string;
	/** Absent when the PR has no checks. */
	checks?: ReviewChecks;
	/** Absent when the repository requires no review and nobody decided. */
	reviewDecision?: ReviewDecision;
	/** Latest approving / change-requesting reviewers, bounded. */
	reviewers: { login: string; state: "approved" | "changes_requested" }[];
	mergeState: ReviewMergeState;
	/** What the repository allows; absent when `gh repo view` did not answer. */
	mergeMethods?: MergeMethod[];
	/** The repository deletes head branches on merge itself. */
	deleteBranchOnMerge?: boolean;
}

export interface MergePrResult {
	/** `false` when GitHub queued the PR (merge queue / auto-merge) instead of merging it now. */
	merged: boolean;
	/** `deleteBranch` only: whether `origin/<branch>` is gone — never deleted for a queued PR. */
	branchDeleted: boolean;
	/** Why the deletion after a successful merge failed. */
	deleteError?: string;
}

export type GhSetupProblem = "missing" | "unauthenticated";

export type PullRequestState = "open" | "merged" | "closed";

/** v133: a pull request's diff stats; `pr.list` rows come without them and `pr.sizes` fills them in. */
export interface PullRequestSize {
	additions: number;
	deletions: number;
	changedFiles: number;
}

/** v133 `pr.list` / `pr.get`: a GitHub pull request of a project's repository, as the user's `gh` reads it. */
export interface PullRequestSummary {
	number: number;
	title: string;
	/** The author's login; empty when GitHub reports none (a deleted account). */
	author: string;
	state: PullRequestState;
	draft: boolean;
	headRefName: string;
	baseRefName: string;
	/** The base on the local remote that hosts the PR (`origin/main`), ready to pass as a workspace `baseRef`. */
	baseRef: string;
	url: string;
	/** Present from `pr.get`; a `pr.list` row leaves it out (see `pr.sizes`). */
	size?: PullRequestSize;
	/** ISO-8601 time of the PR's last update. */
	updatedAt: string;
	/** The signed-in `gh` user is a requested reviewer. */
	reviewRequested: boolean;
}

/** Which open pull requests `pr.list` searches: requested from the signed-in user, authored by them, or all. */
export type PullRequestScope = "review-requested" | "mine" | "all";

export interface PullRequestFilter {
	scope: PullRequestScope;
	/** Include draft pull requests. */
	drafts: boolean;
	/** Only this author's pull requests (a GitHub login). */
	author?: string;
}

export const DEFAULT_PULL_REQUEST_FILTER: PullRequestFilter = { scope: "all", drafts: true };

const PULL_REQUEST_SCOPES: readonly string[] = ["review-requested", "mine", "all"];

export function isPullRequestFilter(value: unknown): value is PullRequestFilter {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const filter = value as Record<string, unknown>;
	return (
		typeof filter.scope === "string" &&
		PULL_REQUEST_SCOPES.includes(filter.scope) &&
		typeof filter.drafts === "boolean" &&
		(filter.author === undefined ||
			(typeof filter.author === "string" && filter.author.trim().length > 0))
	);
}

/** Why `pr.list` could not list: `gh` absent, signed out, a repository with no GitHub remote, or any other failure. */
export type PullRequestListProblem = GhSetupProblem | "not-github" | "failed";

export interface PullRequestPage {
	/** One page of matching open pull requests, most recently updated first; empty when `unavailable` is set. */
	pullRequests: PullRequestSummary[];
	/** Pass back as `cursor` for the next page; absent on the last page. */
	nextCursor?: string;
	unavailable?: PullRequestListProblem;
}

export interface PullRequestSizeEntry extends PullRequestSize {
	number: number;
}

export interface PullRequestAuthorPage {
	/** Logins of open pull requests' authors on this page, each once, in GitHub's order. */
	authors: string[];
	nextCursor?: string;
}

export interface PrDraft {
	title: string;
	body: string;
}

export type PrBodySource = "plan" | "commits" | "template" | "empty";

export interface PrPreview extends PrDraft {
	/** v87: worktree-relative PR/MR templates the host found, in discovery order. */
	templates?: string[];
	/** v87: whether the session (when one was given) has a plan body to render. */
	planAvailable?: boolean;
	/** v87: the source the body was rendered from. */
	source?: PrBodySource;
}

export type ReviewProvider = "github" | "gitlab";

/** `workspace.branchStatus`: where the branch stands against origin and its base, review or not. */
export interface BranchStatus {
	hasOrigin: boolean;
	/** The forge `origin` points at; `null` without an origin or for any other host. */
	provider: ReviewProvider | null;
	/** The push repository has the branch; `null` when it couldn't be read (split origin, `ls-remote` failed). */
	published: boolean | null;
	/** Origin pushes to another URL than it fetches from: ahead/behind describe the push repository. */
	pushesElsewhere: boolean;
	/** Published only: local commits origin lacks. */
	ahead?: number;
	/** Published only: last-known origin commits HEAD lacks (the branch diverged). */
	behind?: number;
	/** Commits on HEAD that the workspace's base lacks. */
	aheadOfBase: number;
	/** The branch is its own base (Default on the default branch): no PR can be opened from it. */
	onBase: boolean;
	review: OpenBranchReview | null;
}

export interface OpenPrResult {
	action: "created" | "updated" | "pushed" | "compare";
	review?: OpenBranchReview;
	url?: string;
	compareUrl?: string;
	/** `compare` only: the description that did not fit the review page link (`PR_COMPARE_BODY_PROTOCOL_VERSION`). */
	omittedBody?: string;
	/** `updated` only: whether the `gh pr edit --body` refresh actually succeeded. */
	bodyRefreshed?: boolean;
	/** `compare` only: why the direct gh path was unavailable, when the host could tell. */
	ghProblem?: GhSetupProblem;
	dirtyFiles: number;
}

export type ExistingWorktreeCandidate =
	| { path: string; branch: string; status: "available" }
	| { path: string; status: "detached" };

/** The open workspace holding an absolute path, matched on real paths; `relativePath` is POSIX and contained. */
export interface WorkspacePathMatch {
	workspaceId: string;
	projectId: string;
	relativePath: string;
}

export interface EditorInfo {
	id: string;
	label: string;
	kind: "gui" | "terminal";
}

export type WorkspaceSkillChange = "none" | "detected" | "unknown";

export interface WorkspaceFsChangedPayload {
	workspaceId: string;
	paths: string[];
	truncated: boolean;
	skillChange: WorkspaceSkillChange;
}

export type FileKind = "file" | "dir";

export type WorkspaceArtifactState = "live" | "deleted";

export type ArtifactRole = "result" | "working";

export type ArtifactRoleReason =
	| "published"
	| "picked"
	| "shown"
	| "linked"
	| "working-folder"
	| "script"
	| "data"
	| "unshown";

export interface ArtifactRound {
	sessionId: string;
	startedAt: number;
}

export interface WorkspaceArtifact {
	path: string;
	state: WorkspaceArtifactState;
	size: number;
	changedAt: number;
	firstSeenAt: number;
	sessionId?: string;
	role?: ArtifactRole;
	reason?: ArtifactRoleReason;
	published?: true;
	rounds?: ArtifactRound[];
}

export interface WorkspaceIgnoredOutput {
	path: string;
	kind: FileKind;
	files: number;
	filesTruncated: boolean;
	changedAt: number;
	sessionId?: string;
}

/** Where agents write HTML mockups; a browser UI runs their scripts (sandboxed, no network). */
export const WORKSPACE_MOCKUP_DIR = ".thinkrail/context/mockups";

/** The host route that serves a workspace file for a browser tab (sandboxed, see the host spec). */
export const WORKSPACE_VIEW_ROUTE = "/view/";

export interface WorkspaceArtifactsSnapshot {
	workspaceId: string;
	dir: string;
	artifacts: WorkspaceArtifact[];
	outputs: WorkspaceIgnoredOutput[] | null;
}

export interface WorkspaceArtifactsChangedPayload {
	workspaceId: string;
}

export interface FileNode {
	path: string;
	name: string;
	kind: FileKind;
	gitignored?: boolean;
	children?: FileNode[];
}

export interface ResourceMeta {
	hash: string | null;
	byteLength: number | null;
	text: boolean;
	mime?: string;
}

export interface SpecGraphNode {
	id: string;
	type: string;
	title: string;
	status?: string;
	path: string;
	parent?: string;
	dependsOn: string[];
	references: string[];
	implements: string[];
	tags: string[];
}

export interface SpecGraphSnapshot {
	nodes: SpecGraphNode[];
}

export type TodoStatus = "pending" | "in_progress" | "done";
export type TodoOrigin = "agent" | "user" | "adopted";

export type TodoArtifactKind = "file" | "change" | "spec" | "commit";

export interface TodoArtifact {
	kind: TodoArtifactKind;
	path?: string;
	label?: string;
	specId?: string;
	sha?: string;
	files?: GitFileChange[];
}

export interface TodoItem {
	id: string;
	title: string;
	status: TodoStatus;
	origin: TodoOrigin;
	note?: string;
	summary?: string;
	verification?: string;
	commitSubject?: string;
	artifacts?: TodoArtifact[];
	/**
	 * The item's review decoration — **host-derived on `todo.list`, present only on reviewable items**
	 * (those carrying a host change set). Review state is user-owned and host-stored (a sidecar, never the
	 * agent-writable plan file), so an agent re-plan can't flip a review decision.
	 */
	review?: TodoReviewInfo;
	createdAt: string;
	updatedAt: string;
}

export type TodoReviewState = "unreviewed" | "reviewed" | "changes_requested";

export interface TodoReviewInfo {
	state: TodoReviewState;
	reviewing?: boolean;
	reviewedBy?: "user" | "agent";
	revision: number;
	unreviewedShas?: string[];
	feedback?: string;
	at?: string;
}

export type TodoGroupStatus = "pending" | "active" | "done";

export interface TodoGroupItem {
	id: string;
	title: string;
	todos: TodoItem[];
	status: TodoGroupStatus;
}

export interface TodoPlan {
	todos: TodoItem[];
	groups: TodoGroupItem[];
	/**
	 * The agent's overall completion summary (`todo_plan_summary`), written when the whole plan is done.
	 * The plan page keeps it visible while an item re-opens, marked stale ("updating") until the agent
	 * rewrites it at the next completion; ungated external outputs (markdown export, PR body) still show it
	 * only while every item stays `done`, so a stale all-done story never leaves the app.
	 */
	summary?: string;
	/**
	 * Worktree changes attributed to NO item of this plan — **host-derived on `todo.list`, present only
	 * when non-empty**. The honesty section of the review map: work no item claims (edits before the
	 * first work window, after the last `done`, or in a chat that never planned) stays visible instead
	 * of silently absent.
	 */
	unattributed?: GitFileChange[];
	/** Committed counterpart of `unattributed`: `base..HEAD` commits no item owns, as wire-only `done` items (`origin: "adopted"`) — host-derived, never stored. See submodule-server-todos. */
	adoptedCommits?: TodoItem[];
}

export type DelegationRunStatus = "queued" | "running" | "completed" | "error" | "aborted";

const THINKING_LEVEL_SET = {
	off: true,
	minimal: true,
	low: true,
	medium: true,
	high: true,
	xhigh: true,
	max: true,
} satisfies Record<ThinkingLevel, true>;

function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && Object.hasOwn(THINKING_LEVEL_SET, value);
}

const DELEGATION_RUN_STATUSES: readonly string[] = [
	"queued",
	"running",
	"completed",
	"error",
	"aborted",
];

export function isDelegationRunDetails(value: unknown): value is DelegationRunDetails {
	if (!value || typeof value !== "object") return false;
	const d = value as Partial<DelegationRunDetails>;
	if (typeof d.childSessionId !== "string" || typeof d.task !== "string") return false;
	if (typeof d.status !== "string" || !DELEGATION_RUN_STATUSES.includes(d.status)) return false;
	if (typeof d.durationMs !== "number") return false;
	for (const field of [d.roleName, d.roleSource, d.model, d.activity, d.abortReason]) {
		if (field !== undefined && typeof field !== "string") return false;
	}
	if (d.thinkingLevel !== undefined && !isThinkingLevel(d.thinkingLevel)) return false;
	const u = d.usage as Partial<DelegationRunDetails["usage"]> | undefined;
	return (
		!!u &&
		typeof u === "object" &&
		typeof u.input === "number" &&
		typeof u.output === "number" &&
		typeof u.cacheRead === "number" &&
		typeof u.cacheWrite === "number" &&
		typeof u.cost === "number" &&
		typeof u.turns === "number" &&
		typeof u.contextTokens === "number"
	);
}

export interface DelegationRunDetails {
	childSessionId: string;
	roleName?: string;
	roleSource?: string;
	task: string;
	status: DelegationRunStatus;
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

export type CompletionDelivery = "wake" | "run" | "appended";

export interface SubagentCompletionDetails extends DelegationRunDetails {
	delivery?: CompletionDelivery;
	/** v152: the user started this run from the composer; absent = the chat's agent did. */
	startedBy?: "user";
	/** v153: the plan file the run wrote with `write_plan`. */
	plan?: SubagentPlan;
	/** v154: the review loop round a `report: findings` run (the reviewer) was. */
	reviewLoop?: SubagentReviewLoop;
}

/** v154: one reviewer run of a review loop: its round, the loop's allowed rounds and each round's cost so far. */
export interface SubagentReviewLoop {
	id: string;
	round: number;
	rounds: number;
	costs: number[];
}

function isRound(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function readSubagentReviewLoop(details: unknown): SubagentReviewLoop | undefined {
	if (!details || typeof details !== "object" || !("reviewLoop" in details)) return undefined;
	const loop = details.reviewLoop as Partial<SubagentReviewLoop> | undefined;
	if (typeof loop?.id !== "string" || loop.id === "") return undefined;
	if (!isRound(loop.round) || !isRound(loop.rounds)) return undefined;
	const costs = Array.isArray(loop.costs)
		? loop.costs.filter((cost): cost is number => typeof cost === "number" && Number.isFinite(cost))
		: [];
	return { id: loop.id, round: loop.round, rounds: loop.rounds, costs };
}

/** v153: a plan file a subagent wrote; `writtenAt` is its modification time (ms) right after the write. */
export interface SubagentPlan {
	path: string;
	writtenAt: number;
}

export function readSubagentPlan(details: unknown): SubagentPlan | undefined {
	if (!details || typeof details !== "object" || !("plan" in details)) return undefined;
	const plan = details.plan as Partial<SubagentPlan> | undefined;
	return typeof plan?.path === "string" &&
		plan.path !== "" &&
		typeof plan.writtenAt === "number" &&
		Number.isFinite(plan.writtenAt)
		? { path: plan.path, writtenAt: plan.writtenAt }
		: undefined;
}

export const PLAN_DECISIONS = ["here", "worker", "isolated", "best-of", "aside"] as const;

/**
 * v153: implement the plan in the chat, hand it to a worker subagent, or set it aside; v158 `isolated`
 * hands it to a worker in its own worktree; v159 `best-of` hands it to a best-of batch.
 */
export type PlanDecision = (typeof PLAN_DECISIONS)[number];

export function isPlanDecision(value: unknown): value is PlanDecision {
	return PLAN_DECISIONS.some((decision) => decision === value);
}

/** v153: the user's one decision on a plan, recorded in the chat as a `plan-decision` message. */
export interface PlanDecisionDetails {
	childSessionId: string;
	planPath: string;
	writtenAt: number;
	decision: PlanDecision;
	/** `worker` / `isolated` only: the worker run started with the plan. */
	workerSessionId?: string;
	/** `worker` / `isolated` only: the model the user chose for it; absent = the worker's default. */
	model?: string;
	/** v159 `best-of` only: the batch implementing it. */
	batchId?: string;
}

/** v152: what the chat records when the user starts a subagent from the composer. */
export interface SubagentUserRunDetails {
	childSessionId: string;
	roleName: string;
	task: string;
}

export type BackgroundCommandStatus = "running" | "stopping" | "completed" | "error" | "stopped";

export interface BackgroundCommandSummary {
	id: string;
	sessionId: string;
	name: string;
	command: string;
	status: BackgroundCommandStatus;
	startedAt: number;
	finishedAt?: number;
	exitCode?: number | null;
	errorMessage?: string;
	/** The host or the chat's teardown ended this run; `status` is then terminal (see `interruptedResource`). */
	interrupted?: true;
	/** Local addresses a running command printed, with the host's latest TCP answer; absent once it settles. */
	ports?: CommandPort[];
	/** v150: the subagent that started it; absent = the chat itself (`sessionId`). */
	ownerSessionId?: string;
}

export interface CommandPort {
	port: number;
	url: string;
	listening: boolean;
}

export interface BackgroundCommandCompletionDetails
	extends Omit<BackgroundCommandSummary, "command"> {
	status: "completed" | "error" | "stopped";
	finishedAt: number;
	output: { text: string; truncated: boolean };
	delivery?: CompletionDelivery;
}

export interface SubagentResourceSummary {
	childSessionId: string;
	parentSessionId: string;
	roleName?: string;
	task: string;
	status: DelegationRunStatus;
	createdAt: string;
	detached?: boolean;
	model?: string;
	thinkingLevel?: ThinkingLevel;
	abortReason?: string;
	durationMs?: number;
	finishedAt?: number;
	/** The host or the chat's teardown ended this run; `status` is then terminal (see `interruptedResource`). */
	interrupted?: true;
	/** v150: the subagent that started this one; absent = the chat (`parentSessionId`) did. */
	spawnedBy?: string;
	/** v150: levels below the chat, present from 2; absent = a direct child. */
	depth?: number;
	/** v152: the user started it from the composer; absent = an agent did. */
	startedBy?: "user";
	/** v155: the questions this run asked, oldest first; absent = none. */
	questions?: SubagentQuestionSummary[];
	/** v158: the run works in its own worktree; absent = it works in the chat's workspace. */
	isolated?: SubagentIsolatedSummary;
	/** v159: the run is a member of a batch, under its label; absent = a run of its own. */
	batch?: SubagentBatchRef;
}

/** v159: which batch a run belongs to and its label there (`A`–`D` for best-of). */
export interface SubagentBatchRef {
	id: string;
	kind: SubagentBatchKind;
	label: string;
}

/**
 * v159: one task run by several isolated workers side by side; v160 `parallel`: one change split into
 * parts that each own their files, applied in order.
 */
export type SubagentBatchKind = "best-of" | "parallel";

/** v159: the labels a batch hands out, in order; best-of shuffles which candidate gets which. */
export const SUBAGENT_BATCH_LABELS = ["A", "B", "C", "D"] as const;

/** v159: how many candidates a best-of batch runs. */
export const BEST_OF_CANDIDATES = { min: 2, max: 4 } as const;

/** v160: the model's tool that proposes a parallel batch; the user approves it on its card. */
export const DELEGATE_PARALLEL_TOOL = "delegate_parallel";

/** v160: how many parts a parallel batch has. */
export const PARALLEL_PARTS = { min: 2, max: 4 } as const;

/** v160: `delegate_parallel`'s arguments as the model sends them. */
export interface DelegateParallelArgs {
	goal: string;
	contract: string;
	parts: { title: string; subagent_type?: string; task: string; owns: string[]; model?: string }[];
}

/** v160: one proposed part as the user reviews it; `model` absent = the chat's own model. */
export interface BreakdownPart {
	label: string;
	title: string;
	agent: string;
	task: string;
	model?: string;
	owns: string[];
	/** How many files of the workspace it owns now. */
	files: number;
	turns?: number;
}

/** v160: two parts that would own the same files (up to five shown, `count` in all). */
export interface BreakdownOverlap {
	labels: [string, string];
	files: string[];
	count: number;
}

/** v160: the parts' turns against the request's subagent budget (`limit`, raisable to `max`). */
export interface BreakdownBudget {
	turns: number;
	used: number;
	limit?: number;
	max?: number;
}

/** v160: the host's evaluation of a breakdown, with the user's edits applied. */
export interface ParallelBreakdown {
	goal: string;
	contract: string;
	parts: BreakdownPart[];
	overlaps: BreakdownOverlap[];
	budget: BreakdownBudget;
}

/** v160: a part the user kept and the globs it owns; parts left out are removed. */
export interface BreakdownEdit {
	label: string;
	owns: string[];
}

/** v160: the breakdown card's response, which is also the tool result's `details`. */
export interface BreakdownResponse {
	decision: "approve" | "reject";
	parts?: BreakdownEdit[];
	reason?: string;
	raiseTo?: number;
}

/**
 * v159: `preparing` while candidates are still being started (each worktree takes a while), `running`
 * once all started and one still works, `settled` when none works, then `applied` (the winner landed and
 * the rest were discarded) or `discarded`.
 */
export type SubagentBatchState = "preparing" | "running" | "settled" | "applied" | "discarded";

/**
 * v159: a member's run. `pending` waits for its turn to start, `preparing` gets its worktree, `refused`
 * never started (`error` says why), `interrupted` was cut off by a host restart (still applicable).
 */
export type SubagentBatchMemberStatus =
	| "pending"
	| "preparing"
	| "running"
	| "completed"
	| "error"
	| "aborted"
	| "interrupted"
	| "refused";

/** v159: a project check run in a member's worktree; `timeout` = it ran past the limit. */
export type CheckRunState = "queued" | "running" | "passed" | "failed" | "timeout" | "error";

export interface CheckRunResult {
	command: string;
	state: CheckRunState;
	/** The output's last 8 KB (stdout and stderr together); `truncated` when more was cut. */
	output?: string;
	truncated?: true;
	durationMs?: number;
}

/** v159: one reviewer's notes on one member's change, never comparing it with the others. */
export interface SubagentBatchNotes {
	state: "running" | "ready" | "failed";
	text?: string;
}

export interface SubagentBatchMember {
	label: string;
	childSessionId?: string;
	roleName: string;
	/** The model it ran on; withheld while the batch is blind. */
	model?: string;
	status: SubagentBatchMemberStatus;
	error?: string;
	/** Its worktree's changes, as the Resources summary carries them. */
	isolated?: SubagentIsolatedSummary;
	/** The changed files, base → head (at most 500). */
	changes?: GitFileChange[];
	checks: CheckRunResult[];
	usage?: DelegationRunDetails["usage"];
	durationMs?: number;
	notes?: SubagentBatchNotes;
	/** The winner whose changes were applied; v160 parallel: a part that was applied. */
	applied?: true;
	/** v160 parallel: the part's title. */
	title?: string;
	/** v160 parallel: the globs it owns, frozen into its profile. */
	owns?: string[];
	/** v160 parallel: changed files it does not own (its bash is not fenced; at most 500); applying it needs confirmation. */
	outOfBounds?: string[];
	/** v160 parallel: the start of its final report. */
	report?: string;
}

/** v159: a host-owned batch of isolated runs of one chat; the Compare tab reads it whole. */
export interface SubagentBatch {
	id: string;
	kind: SubagentBatchKind;
	workspaceId: string;
	sessionId: string;
	task: string;
	agent: string;
	state: SubagentBatchState;
	/** Models stay hidden (here, in Resources and in transcripts) until the user reveals them or applies. */
	blind: boolean;
	/** The snapshot every member started from. */
	baseTree?: string;
	/** The project check commands run in each member's worktree when it settles. */
	checks: string[];
	members: SubagentBatchMember[];
	winner?: string;
	/** v160 parallel: the labels in the order they are applied. */
	order?: string[];
	/** The plan the batch implements, when it came from a plan card. */
	plan?: { childSessionId: string; path: string };
	/** v160 parallel: the contract every part's task carried word for word. */
	contract?: string;
	/** v160 parallel: the `delegate_parallel` call it came from. */
	toolCallId?: string;
	/** v160 parallel: the checks run in the chat's workspace once every part was applied. */
	integration?: CheckRunResult[];
	createdAt: number;
}

/**
 * v159: what the chat records when the user applies a batch's winner; it never wakes the chat. v160
 * parallel: the parts `applied` in order (empty = they are ready for the chat to apply) and the
 * integration checks; it wakes the chat to integrate them.
 */
export interface SubagentBatchResultDetails {
	batchId: string;
	kind: SubagentBatchKind;
	task: string;
	/** best-of only. */
	winner?: string;
	/** v160 parallel only. */
	applied?: string[];
	appliedBy?: "user" | "agent";
	integration?: { command: string; state: CheckRunState }[];
	members: {
		label: string;
		roleName: string;
		model?: string;
		status: SubagentBatchMemberStatus;
		files?: number;
		added?: number;
		removed?: number;
		checksPassed: number;
		checksRun: number;
		title?: string;
		childSessionId?: string;
		outOfBounds?: number;
	}[];
}

/**
 * v158: an isolated run's changes. `preparing` → `working` → `ready` | `conflict` → `applied` |
 * `discarded`; `interrupted` = the host stopped mid-run or could not record the run's end (its worktree
 * and its last recorded state stay; discardable, resumable); `lost` = the worktree vanished before a head
 * was recorded.
 */
export type SubagentIsolatedState =
	| "preparing"
	| "working"
	| "ready"
	| "conflict"
	| "applied"
	| "discarded"
	| "interrupted"
	| "lost";

export interface SubagentIsolatedSummary {
	state: SubagentIsolatedState;
	/** The snapshot the run started from and its latest one; a review is `GitDiffScope` `isolated`. */
	baseTree?: string;
	headTree?: string;
	files?: number;
	added?: number;
	removed?: number;
	/** `conflict` only: the files that would not merge into the chat's workspace. */
	conflicts?: string[];
	unmarkable?: string[];
	/** `applied` only: who applied it; `agent` = the chat itself, by the user's setting. */
	appliedBy?: "user" | "agent";
	/** The worktree is gone (applied, or an undone apply); the run cannot be resumed. */
	worktreeRemoved?: true;
	/** Dependencies could not be copied or installed into the worktree. */
	dependencies?: "missing";
}

/** Whether an isolated run still holds changes the user has not applied or discarded. */
export function isUnappliedIsolated(summary: SubagentIsolatedSummary | undefined): boolean {
	return (
		summary !== undefined &&
		summary.state !== "applied" &&
		summary.state !== "discarded" &&
		summary.state !== "lost"
	);
}

export type SubagentQuestionRoute = "parent" | "user";

/** `interrupted`: the host stopped before the question closed (archived after a restart). */
export type SubagentQuestionState = "open" | "answered" | "declined" | "cancelled" | "interrupted";

/** The question a run is waiting on, if any (a run asks one at a time). */
export function openSubagentQuestion(summary: {
	questions?: readonly SubagentQuestionSummary[];
}): SubagentQuestionSummary | undefined {
	return summary.questions?.findLast((question) => question.state === "open");
}

export interface SubagentQuestionSummary {
	questionId: string;
	question: string;
	options?: string[];
	context?: string;
	approval?: true;
	/** The asker's lineage below the chat, role names outermost first (`["worker", "scout"]`). */
	path: string[];
	/** Who holds it now (an open question) or last held it. */
	route: SubagentQuestionRoute;
	state: SubagentQuestionState;
	answeredBy?: "parent" | "user";
	answer?: string;
	/** The user replaced a parent's answer. */
	overridden?: true;
	askedAt: number;
	answeredAt?: number;
}

/** v156: when a peer chat reports to the chat that started it. */
export type PeerNotify = "auto" | "stuck" | "off";

export const PEER_NOTIFY_POLICIES = [
	"auto",
	"stuck",
	"off",
] as const satisfies readonly PeerNotify[];

export function isPeerNotify(value: unknown): value is PeerNotify {
	return PEER_NOTIFY_POLICIES.some((policy) => policy === value);
}

/** v156: a peer chat's link to the chat that started it (its spawner), read from its own transcript. */
export interface PeerLink {
	spawnerSessionId: string;
	roleName: string;
	notify: PeerNotify;
	/** The peer's effective file access: its frozen profile under the workspace's ceiling. */
	access: SubagentAccess;
	/** The spawner was deleted: nothing is reported, the rights cap stays. */
	orphaned?: true;
}

/** What a peer's report says happened; `needs-user` is a question waiting in the peer's own chat. */
export type PeerOutcome =
	| "completed"
	| "failed"
	| "length"
	| "interrupted"
	| "stopped"
	| "needs-user";

export type PeerState = "working" | "needs-you" | "idle";

export interface PeerResourceSummary {
	sessionId: string;
	roleName: string;
	title: string;
	state: PeerState;
	notify: PeerNotify;
	lastReport?: { outcome: PeerOutcome; text: string; at: number };
}

export type ResourceRecord =
	| { kind: "command"; summary: BackgroundCommandSummary }
	| { kind: "subagent"; summary: SubagentResourceSummary };

export type ResourceKind = ResourceRecord["kind"];

export type ResourceOutcome = "done" | "failed" | "stopped" | "interrupted";

export type ResourceTally = Record<ResourceOutcome, number>;

export interface SessionResourceHistory {
	commands: ResourceTally;
	subagents: ResourceTally;
}

export interface ResourceHistoryCursor {
	at: number;
	id: string;
}

export type ResourceHistoryPage =
	| { kind: "command"; items: BackgroundCommandSummary[]; hasMore: boolean }
	| {
			kind: "subagent";
			items: SubagentResourceSummary[];
			hasMore: boolean;
			/** v150: the commands the page's subagents started; absent from an older host. */
			commands?: BackgroundCommandSummary[];
	  };

export const RESOURCE_HISTORY_PAGE_LIMIT = 20;
export const RESOURCE_HISTORY_MAX_PAGE_LIMIT = 100;

export function resourceRecordId(record: ResourceRecord): string {
	return record.kind === "command" ? record.summary.id : record.summary.childSessionId;
}

/** The subagent that started this record; undefined when the chat did. */
export function resourceParentId(record: ResourceRecord): string | undefined {
	return record.kind === "command" ? record.summary.ownerSessionId : record.summary.spawnedBy;
}

export interface ResourceRun {
	root: ResourceRecord;
	records: ResourceRecord[];
	live: boolean;
}

/**
 * Groups subagents and the commands they started into top-level runs, each under its outermost held
 * ancestor; a record whose parent is not among `records` roots its own run. The chat's own commands
 * belong to no run.
 */
export function resourceRuns(records: readonly ResourceRecord[]): ResourceRun[] {
	const subagents = new Map<string, ResourceRecord>();
	for (const record of records)
		if (record.kind === "subagent") subagents.set(record.summary.childSessionId, record);
	const rootOf = (record: ResourceRecord): ResourceRecord => {
		const seen = new Set<ResourceRecord>([record]);
		let current = record;
		for (;;) {
			const parentId = resourceParentId(current);
			const parent = parentId === undefined ? undefined : subagents.get(parentId);
			if (!parent || seen.has(parent)) return current;
			seen.add(parent);
			current = parent;
		}
	};
	const runs = new Map<ResourceRecord, ResourceRun>();
	for (const record of records) {
		if (record.kind === "command" && record.summary.ownerSessionId === undefined) continue;
		const root = rootOf(record);
		let run = runs.get(root);
		if (!run) {
			run = { root, records: [], live: false };
			runs.set(root, run);
		}
		run.records.push(record);
		if (isLiveResource(record)) run.live = true;
	}
	return [...runs.values()];
}

function hasLiveStatus(record: ResourceRecord): boolean {
	const { status } = record.summary;
	return record.kind === "command"
		? status === "running" || status === "stopping"
		: status === "queued" || status === "running";
}

export function isLiveResource(record: ResourceRecord): boolean {
	return !record.summary.interrupted && hasLiveStatus(record);
}

export function interruptedResource(record: ResourceRecord): ResourceRecord {
	return record.kind === "command"
		? {
				kind: "command",
				summary: {
					...record.summary,
					status: hasLiveStatus(record) ? "stopped" : record.summary.status,
					interrupted: true,
				},
			}
		: {
				kind: "subagent",
				summary: {
					...record.summary,
					status: hasLiveStatus(record) ? "aborted" : record.summary.status,
					interrupted: true,
				},
			};
}

export function resourceOutcome(record: ResourceRecord): ResourceOutcome | null {
	if (record.summary.interrupted) return "interrupted";
	if (record.kind === "command") {
		switch (record.summary.status) {
			case "completed":
				return record.summary.exitCode === 0 ? "done" : "failed";
			case "error":
				return "failed";
			case "stopped":
				return "stopped";
			default:
				return null;
		}
	}
	switch (record.summary.status) {
		case "completed":
			return "done";
		case "error":
			return "failed";
		case "aborted":
			return "stopped";
		default:
			return null;
	}
}

function emptyResourceTally(): ResourceTally {
	return { done: 0, failed: 0, stopped: 0, interrupted: 0 };
}

export function tallyResources(records: readonly ResourceRecord[]): ResourceTally {
	const tally = emptyResourceTally();
	for (const record of records) {
		const outcome = resourceOutcome(record);
		if (outcome) tally[outcome]++;
	}
	return tally;
}

export function resourceTallyTotal(tally: ResourceTally): number {
	return tally.done + tally.failed + tally.stopped + tally.interrupted;
}

export function resourceHistoryCursor(record: ResourceRecord): ResourceHistoryCursor {
	const at =
		record.summary.finishedAt ??
		(record.kind === "command" ? record.summary.startedAt : Date.parse(record.summary.createdAt));
	return { at: Number.isFinite(at) ? at : 0, id: resourceRecordId(record) };
}

export function compareResourceHistory(a: ResourceHistoryCursor, b: ResourceHistoryCursor): number {
	return b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export interface SessionResources {
	workspaceId: string;
	sessionId: string;
	commands: BackgroundCommandSummary[];
	subagents: SubagentResourceSummary[];
	/** v156: the peer chats this chat started, oldest first; absent from an older host. */
	peers?: PeerResourceSummary[];
	/** Absent on hosts without MCP support (`MCP_PROTOCOL_VERSION`). */
	mcpServers?: McpServerResourceSummary[];
	/** Every finished record of this chat by outcome; absent before `RESOURCE_HISTORY_PROTOCOL_VERSION`. */
	history?: SessionResourceHistory;
}

export type McpServerScope = "user" | "project";

/** Configured exposure; `codemode` is accepted from files and treated as `deferred` while codemode is not shipped. */
export type McpExposure = "deferred" | "direct" | "hidden" | "codemode";

export type McpTransportKind = "stdio" | "http";

export interface McpProjectOverride {
	enabled?: boolean;
	exposure?: Exclude<McpExposure, "codemode">;
}

/** The session-independent view of one configured server; secret literal values are masked. */
export interface McpServerSummary {
	name: string;
	scope: McpServerScope;
	/** Defining `mcp.json` path. */
	source: string;
	/** Fingerprint of the defining file's entry as rendered; `mcp.update` / `mcp.remove` name their target with it. */
	fingerprint: string;
	transport: McpTransportKind;
	/** Command + args, or URL, with literal credential values masked. */
	endpoint: string;
	exposure: McpExposure;
	effectiveExposure: Exclude<McpExposure, "codemode">;
	effective?: boolean;
	enabled: boolean;
	description?: string;
	/** HTTP server without an `Authorization` header: sign-in applies. */
	oauth: boolean;
	/** Project entry that shadows a user-level server of the same name. */
	replacesGlobal?: boolean;
	projectOverride?: McpProjectOverride;
	/** Repository content only: the project entry, or the repo override folded into a user row. */
	approval?: { state: "approved" | "pending" | "changed"; fingerprint: string };
	/** pi-equivalent validation message when the entry is rejected; credential-looking values are masked by the host. */
	configError?: string;
	/** Always-allowed tools still valid for the effective entry: pi's tool name and its display label. */
	alwaysAllowed?: { tool: string; label: string }[];
}

export type McpServerState =
	| "starting"
	| "connected"
	| "needs-sign-in"
	| "failed"
	| "disconnected"
	| "disabled"
	| "disabled-in-project"
	| "disabled-in-chat"
	| "pending-approval"
	| "invalid-config"
	| "pending-reload"
	| "not-running"
	| "handled-elsewhere"
	| "unknown";

export interface McpServerStatus {
	name: string;
	state: McpServerState;
	/** Server-reported count from pi's status text; absent when not connected. */
	toolCount?: number;
	/**
	 * pi's status line(s) for this server. pi does not redact them (connection errors, a stdio server's
	 * stderr tail), so the host masks credential-looking values before they leave it.
	 */
	detail?: string;
	updatedAt: number;
}

export interface McpStatusSnapshot {
	workspaceId: string;
	sessionId: string;
	/** Monotonic per session; a stale snapshot never overwrites a newer one. */
	generation: number;
	servers: McpServerStatus[];
}

export interface McpServerResourceSummary {
	name: string;
	state: McpServerState;
	toolCount?: number;
	transport: McpTransportKind;
	/** Registered by an extension (`pi.registerMcpServer()`), not an `mcp.json` entry: it cannot be disabled per chat. */
	registered?: true;
}

/** Mirror of pi's `McpToolDetails` as it arrives in `mcp__*` and the three MCP resource tools' results. */
export interface McpToolDetails {
	server: string;
	tool: string;
	fullOutputPath?: string;
}

export type McpContentBlockSummary =
	| { kind: "text"; chars: number }
	| { kind: "image"; mimeType: string }
	| { kind: "audio"; mimeType: string }
	| { kind: "resource_link"; uri: string; name?: string; mimeType?: string }
	| { kind: "resource"; uri: string; mimeType?: string; chars?: number };

/**
 * Bounded, base64-free presentation summary written into a tool result's `details.thinkrail` by the
 * host so cards render the same live, after reload, and on another client.
 */
export interface McpResultSummary {
	blocks: McpContentBlockSummary[];
	/** Blocks dropped from the end of `blocks` once the summary's byte budget was spent. */
	omittedBlocks?: number;
	structuredContent?: unknown;
	structuredContentTruncated?: boolean;
	isError?: boolean;
}

export type McpReadOutputResult =
	| { available: true; text: string; truncated: boolean }
	| { available: false; reason: "expired" | "unavailable" };

/** One server's lines from pi's shared MCP log (the messages servers send it), masked by the host. */
export interface McpServerLog {
	/** The file pi appends to: `mcp.log` in pi's agent directory. */
	path: string;
	/** The server's latest lines, oldest first and at most 200; empty when it logged nothing there. */
	text: string;
}

/** One raw `mcpServers` entry as written in a config file; validated by the host with pi-equivalent rules. */
export type McpServerEntryInput = Record<string, unknown>;

/** A problem with a whole `mcp.json` (unparsable JSON, `mcpServers` not an object, a mistyped top-level key), masked by the host. */
export interface McpConfigFileError {
	/** The file's path. */
	source: string;
	message: string;
}

export interface McpListResult {
	servers: McpServerSummary[];
	statuses: McpStatusSnapshot[];
	/** File-level problems of the files `servers` came from; absent when there are none or the host predates them. */
	configErrors?: McpConfigFileError[];
	/** MCP is provided by a user-installed extension or disabled through pi settings; management is read-only. */
	handledElsewhere?: { by: string };
}

export type PiPackageScope = "user" | "project";

export type PiPackageSourceKind = "npm" | "git" | "local";

const NPM_NAME = String.raw`(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*`;
const BARE_NPM_SPEC = new RegExp(`^(${NPM_NAME})(?:@([^/\\s@]+))?$`, "i");
const EXTENSION_FILE = /\.(m|c)?(j|t)sx?$/i;
const PI_INSTALL_COMMAND = /^pi\s+install\b/;
const PI_INSTALL_LOCAL_FLAGS = new Set(["-l", "--local"]);

export interface PiPackageInput {
	/** The source string pi accepts, or "" when the input names nothing. */
	source: string;
	/** `true` when a pasted `pi install` line carried `-l` / `--local`. */
	local: boolean;
	/** The bare name `source` was inferred from (`bigpowers` → `npm:bigpowers`); absent otherwise. */
	bareName?: string;
}

/**
 * The install field's forgiving forms, reduced to what pi accepts: a pasted `pi install …` line (its
 * `-l` is reported, not dropped), a pi.dev or npmjs.com package URL and a bare npm name become `npm:…`;
 * everything else — `npm:` / `git:` sources, git URLs, paths — is returned trimmed. Never throws.
 */
export function parsePiPackageInput(raw: string): PiPackageInput {
	let source = unwrapQuotes(raw.trim());
	let local = false;
	if (PI_INSTALL_COMMAND.test(source)) {
		const words = shellWords(source).slice(2);
		local = words.some((word) => PI_INSTALL_LOCAL_FLAGS.has(word));
		const sources = words.filter((word) => !word.startsWith("-"));
		source = sources.length === 1 ? (sources[0] ?? "") : "";
	}
	const fromUrl = packageUrlSource(source);
	if (fromUrl !== null) return { source: fromUrl, local };
	if (
		BARE_NPM_SPEC.test(source) &&
		!EXTENSION_FILE.test(source) &&
		!/^(npm|git|builtin|file):/i.test(source)
	) {
		return { source: `npm:${source}`, local, bareName: source };
	}
	return { source, local };
}

/** Strips one balanced pair of surrounding quotes or backticks — a pasted `\`pi install …\`` or `"npm:x"`. */
function unwrapQuotes(text: string): string {
	const first = text[0];
	if (first && "`'\"".includes(first) && text.length >= 2 && text.endsWith(first)) {
		return text.slice(1, -1).trim();
	}
	return text;
}

/** Shell-style words: quotes group, a backslash escapes the next character (inside double quotes only `\"` / `\\`). */
function shellWords(text: string): string[] {
	const words: string[] = [];
	let current = "";
	let quote: string | null = null;
	let inWord = false;
	const chars = [...text];
	for (let i = 0; i < chars.length; i += 1) {
		const char = chars[i] ?? "";
		if (quote === "'") {
			if (char === "'") quote = null;
			else current += char;
			continue;
		}
		if (
			char === "\\" &&
			i + 1 < chars.length &&
			(quote === null || /["\\]/.test(chars[i + 1] ?? ""))
		) {
			current += chars[i + 1];
			inWord = true;
			i += 1;
			continue;
		}
		if (quote === '"') {
			if (char === '"') quote = null;
			else current += char;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			inWord = true;
			continue;
		}
		if (/\s/.test(char)) {
			if (inWord) words.push(current);
			current = "";
			inWord = false;
			continue;
		}
		current += char;
		inWord = true;
	}
	if (inWord) words.push(current);
	return words;
}

function packageUrlSource(source: string): string | null {
	if (!/^https?:\/\//i.test(source)) return null;
	let url: URL;
	try {
		url = new URL(source);
	} catch {
		return source;
	}
	const host = url.hostname.replace(/^www\./, "");
	if (host !== "pi.dev" && host !== "npmjs.com") return source;
	let path: string;
	try {
		path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
	} catch {
		return source;
	}
	const piDev = host === "pi.dev" ? path.match(/^\/packages\/(.+)$/) : null;
	if (piDev?.[1]) return `npm:${piDev[1]}`;
	const npmjs = host === "npmjs.com" ? path.match(/^\/package\/(.+?)(?:\/v\/([^/]+))?$/) : null;
	if (npmjs?.[1]) return `npm:${npmjs[1]}${npmjs[2] ? `@${npmjs[2]}` : ""}`;
	return source;
}

/** The pi resource kinds the Extensions page lists and toggles; themes are terminal-only and never shown. */
export type PiPackageResourceType = "extensions" | "skills" | "prompts";

/** One file a pi package contributes, in pi's resolved `enabled` state; `path` is the toggle target. */
export interface PiPackageResource {
	type: PiPackageResourceType;
	path: string;
	/** pi's `pi config` display rule: `parent/file.ts` for a nested extension, the folder for a skill, else the file name. */
	displayName: string;
	enabled: boolean;
	/** Extensions only, when the host could load the file: the tool and command names it registered. */
	tools?: string[];
	commands?: string[];
	/** Extensions only: pi's load error. */
	error?: string;
}

/** One installed pi package as declared in a settings file; every summary is on disk. */
export interface PiPackageSummary {
	/** Host-wide identity the package switch keys on: npm by name, git by repo without ref, local by resolved path. */
	identity: string;
	/** The source string exactly as declared (`npm:@scope/pkg@1.2.0`, `git:host/owner/repo@ref`, a path). */
	source: string;
	kind: PiPackageSourceKind;
	scope: PiPackageScope;
	name: string;
	version?: string;
	description?: string;
	/** Absent when the declaration has no install on disk: pi retries at a chat's next start; the row offers Remove only. */
	installedPath?: string;
	/** Every `disabledPackages` key that switches this package off: its own `identity` and those of pi-equivalent declarations. */
	switchKeys: string[];
	/** The host-wide switch, closed over pi's equivalence: `false` when any of `switchKeys` is in `disabledPackages`. */
	enabled: boolean;
	/** `true` for a user declaration pi leaves aside because the repository declares the same identity. */
	shadowed?: boolean;
	/**
	 * The ThinkRail extension, on now, that replaces this installed package (its `supersedesPackages`):
	 * host sessions leave the package's extensions out. Absent otherwise, and before v130.
	 */
	supersededBy?: { name: string; title: string };
	resources: PiPackageResource[];
}

/** An extension pi discovers outside any package: a file under `<agentDir>/extensions`, `.pi/extensions`, or an explicit `extensions[]` settings path. */
export interface PiLooseExtension {
	path: string;
	displayName: string;
	scope: PiPackageScope;
	/** `true` for an `extensions[]` settings entry, `false` for an auto-discovered directory file. */
	explicit: boolean;
	enabled: boolean;
	tools?: string[];
	commands?: string[];
	error?: string;
}

/** One of pi's built-in extensions the host runs (`mcp`, `tool-search`), toggled through `±builtin:<name>` in pi settings. */
export interface PiBuiltinExtension {
	name: string;
	enabled: boolean;
	/** `project` when a `.pi/settings.json` entry decides it, else `user`. */
	scope: PiPackageScope;
}

export interface PiPackagesCatalog {
	/** The effective pi folder; every path shown derives from it, never from a hardcoded `~/.pi/agent`. */
	agentDir: string;
	settingsPath: string;
	/** Present when the catalog was read for a workspace. */
	projectSettingsPath?: string;
	/** pi-level trust of that workspace's project; repository packages are read only when `true`. */
	projectTrusted: boolean;
	packages: PiPackageSummary[];
	loose: PiLooseExtension[];
	builtins: PiBuiltinExtension[];
}

export type BackgroundCommandOutputResult =
	| {
			available: true;
			command: BackgroundCommandSummary;
			output: { text: string; truncated: boolean };
	  }
	| { available: false };

export type GitFileStatus = "added" | "modified" | "deleted" | "renamed" | "untracked";

export interface GitFileChange {
	path: string;
	status: GitFileStatus;
	added?: number;
	removed?: number;
}

export interface GitStatus {
	branch: string;
	changes: GitFileChange[];
}

export type GitDiffScope =
	| { kind: "branch" }
	| { kind: "uncommitted" }
	| { kind: "commit"; sha: string }
	| { kind: "pinned"; baseRef: string }
	| { kind: "turn"; id: string; baseTree: string; headTree: string; startedAt: number }
	/**
	 * v158: an isolated subagent's changes, its base snapshot ↔ its latest one; v159 `candidate` names a
	 * best-of candidate (`against`: another candidate's head is the base, an A ↔ B diff).
	 */
	| {
			kind: "isolated";
			childSessionId: string;
			baseTree: string;
			headTree: string;
			candidate?: { label: string; against?: string };
	  };

export interface TurnChangeSet {
	id: string;
	workspaceId: string;
	sessionId: string;
	startedAt: number;
	settledAt: number;
	baseTree: string;
	headTree: string;
	changes: GitFileChange[];
}

export interface GitCommit {
	sha: string;
	shortSha: string;
	subject: string;
	author: string;
	committedAt: string;
}

export interface LineSpan {
	start: number;
	count: number;
}

export type RevertTarget =
	| { kind: "file" }
	| { kind: "range"; original: LineSpan; modified: LineSpan };

export interface ChangeReceipt {
	id: string;
	workspaceId: string;
	path: string;
	kind: "revert" | "undo";
	at: number;
	before: { hash: string | null; byteLength: number | null; mode: number | null };
	after: { hash: string | null; byteLength: number | null; mode: number | null };
	trashed?: string;
}

export interface RemoteBranchGroup {
	remote: string | null;
	branches: { ref: string; branch: string }[];
}

export interface BranchList {
	local: string[];
	remote: string[];
	remoteGroups?: RemoteBranchGroup[];
	defaultBranch: string;
}

export type ProviderAuthKind = "oauth" | "api-key" | "env" | "central" | "other";

export interface ProviderStatus {
	id: string;
	name: string;
	configured: boolean;
	kind?: ProviderAuthKind;
	detail?: string;
	canOAuth?: boolean;
	canApiKey?: boolean;
	canLogout?: boolean;
}

export type DetectedAccountSource =
	| "claude-code"
	| "codex"
	| "github-copilot"
	| "copilot-cli"
	| "kimi-cli"
	| "grok-build";

export interface DetectedAccount {
	providerId: string;
	source: DetectedAccountSource;
	plan?: string;
}

export interface JbcentralInstall {
	platform: string;
	shell: "bash" | "powershell";
	command: string;
}

export type JbcentralAction = "connect" | "disconnect" | "start-proxy" | "update";

export type JbcentralProbeFailureReason =
	| "launch-failed"
	| "timed-out"
	| "output-too-large"
	| "nonzero-exit";

export type JbcentralActionFailureReason =
	| "not-installed"
	| "unsupported-version"
	| "version-probe-failed"
	| "central-action-failed"
	| "artifact-missing"
	| "artifact-present"
	| "candidate-failed";

export type JbcentralStatus =
	| { state: "absent" }
	| { state: "outdated"; version: string }
	| { state: "supported"; version: string; signedOut: boolean }
	| {
			state: "configured";
			version: string;
			signedOut: boolean;
			proxyStopped: boolean;
	  }
	| { state: "malformed-version" }
	| { state: "probe-failed"; reason: JbcentralProbeFailureReason }
	| { state: "configuring"; action?: JbcentralAction }
	| {
			state: "load-failed";
			configured: boolean;
			action?: JbcentralAction;
			reason: "candidate-failed";
	  };

export function isJbcentralConnected(status: JbcentralStatus): boolean {
	return status.state === "configured" && !status.signedOut && !status.proxyStopped;
}

/** A pi `warnings.*` setting the host surfaces; `anthropicExtraUsage` warns that Claude subscription auth bills per token. */
export type ProviderWarning = "anthropicExtraUsage";

export interface ProviderStatusReport {
	providers: ProviderStatus[];
	jbcentral: JbcentralStatus;
	jbcentralInstall: JbcentralInstall;
	/** pi's global `warnings.*` switches (default on); absent from hosts older than v99. */
	warnings?: Record<ProviderWarning, boolean>;
}

export type JbcentralActionResult =
	| { outcome: "applied" }
	| { outcome: "failed"; reason: JbcentralActionFailureReason };

export type JbcentralConnectResult = JbcentralActionResult;

export type JbcentralLoginResult =
	| { outcome: "launched" }
	| {
			outcome: "failed";
			reason: "not-installed" | "unsupported-version" | "version-probe-failed" | "launch-failed";
	  };

export type JbcentralQuotaSnapshot =
	| { state: "hidden" }
	| { state: "available"; remaining: number; total: number; observedAt: number }
	| { state: "stale"; remaining: number; total: number; observedAt: number }
	| { state: "unavailable" };

export type LoginFrame =
	| { kind: "authUrl"; url: string; instructions?: string }
	| { kind: "deviceCode"; userCode: string; verificationUri: string; expiresInSeconds?: number }
	| { kind: "select"; message: string; options: { id: string; label: string }[] }
	| {
			kind: "prompt";
			message: string;
			placeholder?: string;
			allowEmpty?: boolean;
			secret?: boolean;
	  }
	| { kind: "progress"; message: string }
	| { kind: "success" }
	| { kind: "error"; message: string };

/** The server an MCP sign-in is for and the workspace it started in; none when no workspace was open. */
export interface McpLoginTarget {
	kind: "mcp";
	workspaceId?: string;
	serverName: string;
}

export interface LoginPush {
	loginId: string;
	providerId: string;
	frame: LoginFrame;
	/** Present for MCP server sign-ins; such pushes reach only the connection that started the login. */
	target?: McpLoginTarget;
}

export interface LoginReply {
	loginId: string;
	value: string;
}

export interface GithubAuthStatus {
	connected: boolean;
	login?: string;
	scopes?: string[];
	/** gh couldn't confirm its github.com account (e.g. no network): not a sign-out. */
	unverified?: true;
}

export interface HostEnvironmentVar {
	name: string;
	value: string;
}

export interface HostEnvironment {
	agentDir?: string;
	vars: HostEnvironmentVar[];
}

export type HostEnvironmentIssue =
	| { field: "agentDir"; code: "notAbsolute" | "notFound" | "notDirectory" }
	| { field: "var"; index: number; code: "invalidName" | "reserved" | "duplicate" };

export interface HostEnvironmentStatus {
	stored: HostEnvironment;
	restartRequired: boolean;
	launchOverridden: string[];
	effectiveAgentDir: string;
}

export type HostEnvironmentUpdateResult =
	| { ok: true; status: HostEnvironmentStatus }
	| { ok: false; issues: HostEnvironmentIssue[] };

export type ThemeId = string;

export const THEME_MODES = ["fixed", "system"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export interface SystemThemePair {
	light: ThemeId;
	dark: ThemeId;
}

export interface ThemePreference {
	theme: ThemeId;
	themeMode: ThemeMode;
	systemThemePair?: SystemThemePair;
}

export function isThemeMode(value: unknown): value is ThemeMode {
	return THEME_MODES.some((mode) => mode === value);
}

export function isSystemThemePair(value: unknown): value is SystemThemePair {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		typeof Reflect.get(value, "light") === "string" &&
		typeof Reflect.get(value, "dark") === "string"
	);
}

export const FONT_ROLES = ["interface", "code"] as const;
export type FontRole = (typeof FONT_ROLES)[number];

/** A bundled face named by the role it ships for, or a family name the client resolves. */
export type FontFamilyRef = { builtin: FontRole } | { name: string };

/** One role's font: `family: null` is the role's bundled default; fallbacks draw what it lacks. */
export interface FontChoice {
	family: FontFamilyRef | null;
	fallbacks: FontFamilyRef[];
}

export const FONT_FAMILY_NAME_MAX_LENGTH = 128;
export const FONT_FALLBACKS_MAX = 8;
/** `editorDelta`: the editor and diffs render this many px below the code size. */
export const CODE_FONT_SIZE = { min: 10, max: 24, default: 13, editorDelta: 2 } as const;
export const TERMINAL_FONT_SIZE = { min: 10, max: 24 } as const;
export const FONT_WEIGHT_OFFSET = { min: -70, max: 130, step: 10, default: 0 } as const;

const FONT_NAME_DELIMITERS = /["\\;{}]/;

export function hasControlCharacter(text: string): boolean {
	return [...text].some((char) => {
		const code = char.codePointAt(0) ?? 0;
		return code < 0x20 || code === 0x7f;
	});
}

export function isFontFamilyName(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= FONT_FAMILY_NAME_MAX_LENGTH &&
		value.trim() === value &&
		!FONT_NAME_DELIMITERS.test(value) &&
		!hasControlCharacter(value)
	);
}

export function isFontRole(value: unknown): value is FontRole {
	return FONT_ROLES.some((role) => role === value);
}

export function isFontFamilyRef(value: unknown): value is FontFamilyRef {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== 1) return false;
	if (keys[0] === "builtin") return isFontRole(Reflect.get(value, "builtin"));
	return keys[0] === "name" && isFontFamilyName(Reflect.get(value, "name"));
}

export function fontFamilyRefKey(ref: FontFamilyRef): string {
	return "builtin" in ref ? `builtin:${ref.builtin}` : `name:${ref.name}`;
}

export function isFontChoice(value: unknown): value is FontChoice {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const family = Reflect.get(value, "family");
	const fallbacks = Reflect.get(value, "fallbacks");
	return (
		(family === null || isFontFamilyRef(family)) &&
		Array.isArray(fallbacks) &&
		fallbacks.length <= FONT_FALLBACKS_MAX &&
		fallbacks.every(isFontFamilyRef) &&
		new Set(fallbacks.map(fontFamilyRefKey)).size === fallbacks.length
	);
}

export function isCodeFontSize(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= CODE_FONT_SIZE.min &&
		value <= CODE_FONT_SIZE.max
	);
}

export function isTerminalFontSize(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= TERMINAL_FONT_SIZE.min &&
		value <= TERMINAL_FONT_SIZE.max
	);
}

export function isFontWeightOffset(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= FONT_WEIGHT_OFFSET.min &&
		value <= FONT_WEIGHT_OFFSET.max &&
		value % FONT_WEIGHT_OFFSET.step === 0
	);
}

export type LayoutToolId =
	| "projects"
	| "specs"
	| "files"
	| "review"
	| "plan"
	| "artifacts"
	| "context"
	| "resources";

export type LayoutBottomAlignment = "center" | "center-left" | "center-right" | "full";

export interface LayoutPresetCenterGroup {
	kind: "group";
	id: string;
}
export interface LayoutPresetCenterSplit {
	kind: "split";
	id: string;
	direction: "horizontal" | "vertical";
	weights: [number, number];
	children: [LayoutPresetCenterNode, LayoutPresetCenterNode];
}
export type LayoutPresetCenterNode = LayoutPresetCenterGroup | LayoutPresetCenterSplit;

export interface LayoutPresetSideGroup {
	id: string;
	weight: number;
	folded: boolean;
	tools: LayoutToolId[];
}
export interface LayoutPresetSideRegion {
	visible: boolean;
	width: number;
	groups: LayoutPresetSideGroup[];
}

export interface LayoutPresetBottomGroup {
	id: string;
	weight: number;
	folded: boolean;
	tools: LayoutToolId[];
}

export interface LayoutPresetBottomRegion {
	visible: boolean;
	height: number;
	alignment: LayoutBottomAlignment;
	groups: LayoutPresetBottomGroup[];
}

export interface LayoutPreset {
	id: string;
	name: string;
	center: LayoutPresetCenterNode;
	left: LayoutPresetSideRegion;
	right: LayoutPresetSideRegion;
	bottom: LayoutPresetBottomRegion;
}

export const COMPOSER_GROWTH_LIMITS = ["compact", "roomy", "half-chat"] as const;
export type ComposerGrowthLimit = (typeof COMPOSER_GROWTH_LIMITS)[number];

export function isComposerGrowthLimit(value: unknown): value is ComposerGrowthLimit {
	return COMPOSER_GROWTH_LIMITS.some((limit) => limit === value);
}

export const QUESTION_PANEL_HEIGHT_PERCENT = { min: 40, max: 100, default: 70 } as const;

export function isQuestionPanelHeight(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= QUESTION_PANEL_HEIGHT_PERCENT.min &&
		value <= QUESTION_PANEL_HEIGHT_PERCENT.max
	);
}

export type LineWidthKind = "chat" | "file";

export const LINE_WIDTH_COLUMNS = {
	min: 40,
	max: 240,
	default: { chat: 80, file: 120 } satisfies Record<LineWidthKind, number>,
} as const;

export function isLineWidth(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= LINE_WIDTH_COLUMNS.min &&
		value <= LINE_WIDTH_COLUMNS.max
	);
}

export interface SubagentCatalogEntry {
	name: string;
	description: string;
	source: "builtin" | "personal" | "project";
	model?: string;
	thinking?: ThinkingLevel;
	/** v149: the definition's defaults, before the ceiling lowers them; absent from an older host. */
	relation?: SubagentRelation | "auto";
	access?: SubagentAccess;
	spawnDepth?: number;
	backgroundCommands?: boolean;
	/** v151: the model tier and vendor policy an unpinned definition runs on. */
	modelTier?: "fast" | "strongest";
	modelVendor?: "other";
	/** v151: runs allowed per user request across the delegation tree. */
	maxPerRequest?: number;
	/** v151: the relations a call may choose; absent = both. */
	relations?: SubagentRelation[];
	/** v152: false = only the user can start it (`@name`); absent = the chat's agent may too. */
	modelInvocable?: boolean;
	/** v153: the definition's turn and minute budget, before the ceiling lowers them. */
	maxTurns?: number;
	maxMinutes?: number;
}

export type SubagentAsk = "none" | "parent" | "user";
export type SubagentModelTier = "fast" | "strongest";
export type SubagentFileScope = "personal" | "project";
export type SubagentSource = "builtin" | SubagentFileScope;

/** v157: an agent definition as the editor edits it — every frontmatter key and the prompt (the body). */
export interface SubagentDraft {
	name: string;
	description: string;
	systemPrompt: string;
	tools?: string[];
	model?: string;
	modelTier?: SubagentModelTier;
	modelVendor?: "other";
	thinking?: ThinkingLevel;
	relation?: SubagentRelation | "auto";
	relations?: SubagentRelation[];
	access?: SubagentAccess;
	ask?: SubagentAsk;
	spawnDepth?: number;
	spawnAgents?: "all" | string[];
	backgroundCommands?: boolean;
	maxTurns?: number;
	maxMinutes?: number;
	maxPerRequest?: number;
	modelInvocable?: boolean;
	report?: "findings";
	inheritProjectContext?: boolean;
	skills?: string[];
	extensions?: boolean;
}

export type SubagentProblemCode =
	| "no-frontmatter"
	| "missing-name"
	| "missing-description"
	| "missing-prompt"
	| "invalid-value"
	| "reserved-value"
	| "too-large"
	| "unreadable"
	| "name-format"
	| "name-taken"
	| "round-trip";

/** v157: why a definition cannot load, or a value it ignores; `message` is the host's English text. */
export interface SubagentProblem {
	code: SubagentProblemCode;
	key?: string;
	value?: string;
	message: string;
}

/** `active` loads; `shadowed` loses to a same-named definition; `invalid` cannot load; `untrusted` waits for project trust. */
export type SubagentDefinitionStatus = "active" | "shadowed" | "invalid" | "untrusted";

export interface SubagentDefinitionEntry extends SubagentCatalogEntry {
	/** The file; absent for a built-in. */
	path?: string;
	status: SubagentDefinitionStatus;
	shadowedBy?: SubagentSource;
	problems: SubagentProblem[];
}

export interface SubagentDefinitions {
	agents: SubagentDefinitionEntry[];
	personalDir: string;
	/** `.pi/agents` of the active workspace; absent without one. */
	projectDir?: string;
	projectTrusted: boolean;
}

export interface SubagentDefinitionFile {
	source: SubagentSource;
	path?: string;
	/** Absent when the file cannot be read as a definition. */
	draft?: SubagentDraft;
	/** The file's SHA-256, for `expectedVersion`; absent for a built-in. */
	version?: string;
	problems: SubagentProblem[];
}

/** The settings field a value was lowered by, as the Agent call names it. */
export type SubagentLimitField =
	| "access"
	| "ask"
	| "spawn_depth"
	| "spawn_agents"
	| "background_commands"
	| "max_turns"
	| "max_minutes";

export interface SubagentModelRef {
	provider: string;
	id: string;
}

export type SubagentPreviewModel =
	| { kind: "pinned"; ref: string; model?: SubagentModelRef; problem?: "missing" | "ambiguous" }
	| {
			kind: "tier";
			tier: SubagentModelTier;
			vendor?: "other";
			model?: SubagentModelRef;
			note?: string;
	  }
	| { kind: "parent" };

/** v157: what the agent gets when a chat starts it under the live ceiling. */
export interface SubagentPreview {
	relation: SubagentRelation;
	access: SubagentAccess;
	ask: SubagentAsk;
	spawnDepth: number;
	spawnAgents: "all" | string[];
	backgroundCommands: boolean;
	maxTurns?: number;
	maxMinutes?: number;
	lowered: { field: SubagentLimitField; from: string; to: string }[];
	/** Absent = the default tools. */
	tools?: string[];
	model: SubagentPreviewModel;
	thinking?: ThinkingLevel;
	peers: boolean;
}

export interface SubagentInspection {
	problems: SubagentProblem[];
	/** Absent while the draft cannot load. */
	preview?: SubagentPreview;
}

export interface SubagentImportCandidate {
	path: string;
	/** Where the Claude Code file was found: the project's `.claude/agents` or the user's. */
	origin: SubagentFileScope;
	draft?: SubagentDraft;
	dropped: { key: string; reason: string }[];
	problems: SubagentProblem[];
}

export interface SubagentStarters {
	templates: SubagentDraft[];
	imports: SubagentImportCandidate[];
}

export interface AppConfig extends ThemePreference {
	analyticsEnabled: boolean;
	analyticsConsentConfirmed: boolean;
	/** When true, the client may raise out-of-app attention notifications (still gated by browser permission). */
	notificationsEnabled: boolean;
	terminalReplayKb: number;
	composerGrowthLimit: ComposerGrowthLimit;
	/** The chat's docked question panel caps at this percent of the chat height. */
	questionPanelHeight: number;
	chatLineWidth: number;
	fileLineWidth: number;
	chatLineWidthBounded: boolean;
	fileLineWidthBounded: boolean;
	/** When false, no text field shows the dictation mic and the chord does nothing. */
	voiceInputEnabled: boolean;
	customLayoutPresets: LayoutPreset[];
	/** The model new chats start with; unset uses the first available model. */
	defaultModel?: WireModel;
	/** New-chat effort; unset defaults to medium. */
	defaultEffort?: ThinkingLevel;
	/** The model the plan reviewer runs on; unset uses the host's new-chat model default. */
	reviewModel?: WireModel;
	/** Reviewer thinking level; unset uses the host's new-chat effort default, never the worker's inherited effort. */
	reviewEffort?: ThinkingLevel;
	/** Models the user starred in the picker, in display order; identity is `{provider, id}`. */
	favoriteModels: WireModel[];
	/** Models most recently chosen for a chat, newest first; host-maintained, never client-written. */
	recentModels: WireModel[];
	/** When false, a `request_changes` verdict records findings and waits — no automated fix cycle. */
	reviewAutoFix: boolean;
	/** How many automatic fix rounds (findings sent → fix re-reviewed) one step gets while `reviewAutoFix` is on. */
	reviewAutoFixRounds: number;
	/** When false, the worker's in-session `request_review` tool is withheld; the Review button still works. */
	agentReviewEnabled: boolean;
	subagentsEnabled: boolean;
	/** How many subagents one chat or subagent may run at once; more spawns queue FIFO. */
	subagentMaxConcurrent: number;
	/** The most any subagent may do to files; a call asking for more is refused. */
	subagentAccess: SubagentAccess;
	/** Levels of subagents below a chat (1 = children only). */
	subagentMaxDepth: number;
	/** Whether subagents may run background commands; theirs stop when the subagent's run ends. */
	subagentBackgroundCommands: boolean;
	/** v156: whether a chat may start peer chats, visible chats the user talks to. */
	subagentPeers: boolean;
	/** Turns one user request may spend across its subagent tree; `null` = no limit. */
	subagentTreeTurns: number | null;
	/** The most a parent may raise a tree's turn budget to. */
	subagentTreeTurnsMax: number;
	/** Dollars one user request may spend across its subagent tree; `null` = no limit. */
	subagentTreeCostUsd: number | null;
	/** Subagents running at once across the whole host; deeper spawns fail instead of queueing. */
	subagentHostMaxConcurrent: number;
	/** v158: isolated worktrees with unapplied changes kept per workspace; a spawn beyond it is refused. */
	subagentIsolatedMax: number;
	/** v158: whether a chat may apply its isolated subagents' clean changes itself; conflicts stay the user's. */
	subagentIsolatedAgentApply: boolean;
	/** v151: the model subagents on the strongest tier (reviewer) run on. */
	subagentStrongestModel: SubagentTierModel;
	/** v151: the model subagents on the fast tier (scout, researcher) run on. */
	subagentFastModel: SubagentTierModel;
	/** v151: the model the advisor runs on. */
	subagentAdvisorModel: SubagentAdvisorModel;
	jbcentralQuotaEnabled: boolean;
	jbcentralQuotaRefreshSeconds: number;
	/** Which shell new workspace terminals start on Windows; ignored on other platforms. */
	terminalWindowsShell: TerminalWindowsShell;
	/** Idle days after which a quiet workspace settles onto its project's shelf; `null` = never. */
	settleIdleDays: number | null;
	/** Absolute host folder new managed worktrees go into as `<root>/<project slug>/<branch>`; unset is `<dataDir>/worktrees`. */
	worktreeDirectory?: string;
	/** Days a workspace stays settled before the app suggests removing it; `null` = never suggest. */
	settledRemovalDays: number | null;
	/** Host folder new projects and clones go into by default; `~` is the host user's home. */
	projectsFolder: string;
	/** The first agent clone told the user about the projects folder; host-maintained, never client-written. */
	projectsFolderNoticeShown: boolean;
	/** Agent definition names switched off globally; unknown names are retained. */
	disabledSubagents: string[];
	disabledExtensions: string[];
	/** Values of settings bundled extensions declare, by extension name then setting key. */
	extensionSettings: ExtensionSettingValues;
	/** Load skills from other agents' user directories and Claude plugins in projects that do not decide for themselves. */
	otherAgentSkills: boolean;
	/** v141: offer to save a prompt the user keeps repeating as a skill, template or rule. */
	repeatHints: boolean;
	/** pi package identities (`PiPackageSummary.identity`) switched off host-wide; pi has no such setting. */
	disabledPackages: string[];
	/** UI language: `"system"` (follow the browser) or a BCP-47 tag; an unavailable tag renders English. */
	locale: string;
	/** The user finished or skipped the cold-start onboarding wizard. */
	onboardingDismissed: boolean;
	/** All UI, chat and documents; the brand face is not user-changeable. */
	interfaceFont: FontChoice;
	/** The editor, diffs, code blocks and the terminal. */
	codeFont: FontChoice;
	/** Code blocks, and the terminal unless it has its own size, in px; the editor and diffs render 2 px smaller. */
	codeFontSize: number;
	/** v143: the terminal's own size in px; `null` follows `codeFontSize`. */
	terminalFontSize: number | null;
	/** Ligatures in the editor, diffs and code in chat and documents; the terminal never draws them. */
	codeLigatures: boolean;
	/** Shifts every text weight but the brand face's together. */
	fontWeightOffset: number;
	/** The user's chords by command id, replacing its defaults; `[]` unbinds it, an absent id keeps them. */
	keybindings: KeybindingOverrides;
	/** v133: the pull-request completion's last filter, by project id. */
	pullRequestFilters: Record<string, PullRequestFilter>;
}

export type ExtensionSettingValues = Record<string, Record<string, boolean>>;

export interface ExtensionSettingDescriptor {
	key: string;
	default: boolean;
	title?: string;
	description?: string;
}

/** Absent from a host below `INSTALLED_EXTENSIONS_PROTOCOL_VERSION`, where every entry is built in. */
export type ExtensionKind = "builtin" | "installed";

export type InstalledExtensionState = "loaded" | "failed" | "incompatible";

export interface ExtensionWebHalf {
	url: string;
	/** Manifest API, for the web loader's contribution gates. Absent on older hosts. */
	api?: string;
	styles?: string;
	shadowed?: string[];
}

export interface ExtensionCatalogEntry {
	name: string;
	title: string;
	description?: string;
	enabled: boolean;
	tools: string[];
	/** Whether the descriptor composes parent factories (`extensions` or `sessionExtensions`); absent before `EXTENSION_QUERY_PROTOCOL_VERSION`. */
	hasParentExtensions?: boolean;
	hasChildExtensions: boolean;
	/** Absent before `EXTENSION_SETTINGS_PROTOCOL_VERSION`. */
	settings?: ExtensionSettingDescriptor[];
	/** The server half's payload version for its `extension.query` methods; absent when undeclared or before `EXTENSION_QUERY_PROTOCOL_VERSION`. */
	apiVersion?: number;
	/** The server half asks to read the local session history; absent when it does not, or on an older host. */
	history?: true;
	/** A tool of its server half publishes files to Outputs; absent when none does, or on an older host. */
	publishes?: true;
	kind?: ExtensionKind;
	source?: string;
	version?: string;
	state?: InstalledExtensionState;
	error?: string;
	web?: ExtensionWebHalf;
	/** Installed only, from `EXTENSION_BROWSE_PROTOCOL_VERSION`: the manifest's `api`, when it was read. */
	api?: string;
}

export interface ExtensionQueryParams {
	/** An `ExtensionCatalogEntry.name`. */
	extension: string;
	/** A query method that entry's server half declares. */
	method: string;
	/** The extension's own payload, validated by the extension. */
	params?: unknown;
}

export type ExtensionHalf = "server" | "web";

export interface ExtensionListing {
	name: string;
	version: string;
	title?: string;
	description: string;
	author?: string;
	api: string;
	halves: ExtensionHalf[];
	install: string;
	npm: string;
	repository?: string;
	publishedAt: string;
}

export interface ExtensionBrowseEntry extends ExtensionListing {
	installed: boolean;
}

export interface ExtensionBrowseResult {
	generatedAt: string;
	extensions: ExtensionBrowseEntry[];
}

export interface PackageInstallResult extends PiPackageSummary {
	installed?: "package" | "extension";
	extension?: ExtensionCatalogEntry;
}

/** How many recently chosen models the host remembers. */
export const RECENT_MODELS_LIMIT = 5;

export const OTHER_AGENT_SKILL_GROUPS: readonly string[] = ["personal", "@plugins"];

/** Bounds of the host's per-request skill listing budget; a larger catalog is listed in part. */
export const SKILL_LISTING_MIN_TOKENS = 4_000;
export const SKILL_LISTING_MAX_TOKENS = 8_000;

export function isSkillGroupEnabled(
	project: { disabledGroups?: readonly string[]; enabledGroups?: readonly string[] } | undefined,
	group: string,
	otherAgentSkills: boolean,
): boolean {
	if (project?.enabledGroups?.includes(group)) return true;
	if (project?.disabledGroups?.includes(group)) return false;
	return otherAgentSkills || !OTHER_AGENT_SKILL_GROUPS.includes(group);
}

/** The `settings.update` payload: `null` clears an optional override back to unset (⇒ the default). */
export type AppConfigUpdate = Partial<
	Omit<
		AppConfig,
		| "defaultModel"
		| "defaultEffort"
		| "reviewModel"
		| "reviewEffort"
		| "recentModels"
		| "worktreeDirectory"
		| "pullRequestFilters"
		| "projectsFolderNoticeShown"
	>
> & {
	worktreeDirectory?: string | null;
	/** Merged per project; `null` forgets a project's filter. */
	pullRequestFilters?: Record<string, PullRequestFilter | null>;
	defaultModel?: WireModel | null;
	defaultEffort?: ThinkingLevel | null;
	reviewModel?: WireModel | null;
	reviewEffort?: ThinkingLevel | null;
};

export type SurveyInvitationResponse = "postpone" | "never";

export interface GithubStarAsk {
	stars: number | null;
}

export const SURVEY_OPEN_TEXT_LIMIT = 2000;

export type SurveyRatingScale = 3 | 5 | 7 | 10;

export function surveyRatingValues(scale: SurveyRatingScale): number[] {
	if (scale === 10) return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
	return Array.from({ length: scale }, (_, index) => index + 1);
}

interface SurveyQuestionBase {
	id: string;
	question: string;
	description?: string;
	optional?: true;
}

export interface SurveyOpenQuestion extends SurveyQuestionBase {
	type: "open";
}

export interface SurveyChoiceQuestion extends SurveyQuestionBase {
	type: "single_choice" | "multiple_choice";
	choices: string[];
	hasOpenChoice?: true;
	shuffleOptions?: true;
}

export interface SurveyRatingQuestion extends SurveyQuestionBase {
	type: "rating";
	display: "number" | "emoji";
	scale: SurveyRatingScale;
	lowerBoundLabel: string;
	upperBoundLabel: string;
}

export type SurveyQuestion = SurveyOpenQuestion | SurveyChoiceQuestion | SurveyRatingQuestion;

export interface AppSurvey {
	id: string;
	iteration: number;
	questions: SurveyQuestion[];
	placeholder?: string;
	thankYou?: string;
	shuffleQuestions?: true;
	language?: string;
}

export type SurveyAnswerValue = string | string[];

export interface SurveySubmitParams {
	submissionId: string;
	surveyId: string;
	iteration: number;
	language?: string;
	answers: Record<string, SurveyAnswerValue>;
	others?: Record<string, string>;
}

export const TERMINAL_REPLAY_KB = { min: 0, max: 1024, default: 64 } as const;

export const TERMINAL_WINDOWS_SHELLS = ["auto", "pwsh", "powershell", "cmd"] as const;
export type TerminalWindowsShell = (typeof TERMINAL_WINDOWS_SHELLS)[number];

export function isTerminalWindowsShell(value: unknown): value is TerminalWindowsShell {
	return TERMINAL_WINDOWS_SHELLS.some((shell) => shell === value);
}

export const SETTLE_IDLE_DAYS = { min: 1, max: 365, default: 7 } as const;

export const DEFAULT_PROJECTS_FOLDER = "~/thinkrail";
export const PROJECTS_FOLDER_MAX_LENGTH = 4096;

const PROJECTS_FOLDER_ROOTED = /^(?:~(?:$|[\\/])|\/|[A-Za-z]:[\\/]|\\\\)/;
const WORKTREE_DIRECTORY_ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

function isHostFolder(value: unknown, rooted: RegExp): value is string {
	return (
		typeof value === "string" &&
		value.length <= PROJECTS_FOLDER_MAX_LENGTH &&
		!value.includes("\0") &&
		rooted.test(value.trim())
	);
}

export function isProjectsFolder(value: unknown): value is string {
	return isHostFolder(value, PROJECTS_FOLDER_ROOTED);
}

export function isWorktreeDirectory(value: unknown): value is string {
	return isHostFolder(value, WORKTREE_DIRECTORY_ABSOLUTE);
}

export function isSettleIdleDays(value: unknown): value is number | null {
	return (
		value === null ||
		(typeof value === "number" &&
			Number.isInteger(value) &&
			value >= SETTLE_IDLE_DAYS.min &&
			value <= SETTLE_IDLE_DAYS.max)
	);
}

export const SETTLED_REMOVAL_DAYS = { min: 1, max: 365 } as const;

export function isSettledRemovalDays(value: unknown): value is number | null {
	return (
		value === null ||
		(typeof value === "number" &&
			Number.isInteger(value) &&
			value >= SETTLED_REMOVAL_DAYS.min &&
			value <= SETTLED_REMOVAL_DAYS.max)
	);
}

/**
 * What would keep a settled workspace: uncommitted files, unpushed commits, an open review, and a
 * checkout git cannot move aside (it holds an initialised submodule); `null` = no answer (unsafe).
 */
export interface WorkspaceRemovalCheck {
	id: string;
	dirty: number | null;
	unpushed: number | null;
	reviewOpen: boolean | null;
	movable: boolean | null;
	/** v158: isolated subagents' changes nobody applied or discarded; removal discards them. */
	isolatedUnapplied?: number;
}

/** Why the host kept a settled workspace the user asked to remove. */
export type SettledRemovalRefusal = "changed" | "running" | "unsafe";

export type SettledRemovalResult =
	| { removed: true }
	| { removed: false; reason: SettledRemovalRefusal };

/** The host's deadline for one slow git step, such as moving or deleting a worktree. */
export const SLOW_GIT_TIMEOUT_MS = 5 * 60_000;

/** The client's wait for one `workspace.removeSettled`: its checks plus up to three slow git steps. */
export const SETTLED_REMOVAL_TIMEOUT_MS = 4 * SLOW_GIT_TIMEOUT_MS;

/** The host's deadline for copying one dependency folder into an isolated subagent's worktree. */
export const ISOLATED_COPY_TIMEOUT_MS = 10 * 60_000;

/** The host's deadline for the project's setup command in an isolated worktree it could not copy into. */
export const ISOLATED_SETUP_TIMEOUT_MS = 15 * 60_000;

/** The client's wait for a user launch that may prepare an isolated worktree first (`subagent.start`, `subagent.decidePlan`). */
export const SUBAGENT_LAUNCH_TIMEOUT_MS =
	ISOLATED_COPY_TIMEOUT_MS + ISOLATED_SETUP_TIMEOUT_MS + SLOW_GIT_TIMEOUT_MS;

export const SYSTEM_LOCALE_PREFERENCE = "system";

export function isLocalePreference(value: unknown): value is string {
	if (value === SYSTEM_LOCALE_PREFERENCE) return true;
	if (typeof value !== "string" || value.length === 0 || value.length > 35) return false;
	try {
		return Intl.getCanonicalLocales(value)[0] === value;
	} catch {
		return false;
	}
}

export interface LocalLocaleFileOk {
	fileName: string;
	tag: string;
	ok: true;
	strings: Record<string, string>;
}

export type LocalLocaleFileErrorCode =
	| "invalid-name"
	| "duplicate"
	| "too-large"
	| "too-many"
	| "unreadable"
	| "invalid-json"
	| "not-object";

export interface LocalLocaleFileError {
	fileName: string;
	tag: string | null;
	ok: false;
	error: LocalLocaleFileErrorCode;
	/** Parser or OS detail for `invalid-json` / `unreadable`, untranslated. */
	detail?: string;
}

export type LocalLocaleFile = LocalLocaleFileOk | LocalLocaleFileError;

/** The host's local language files (`<dataDir>/locales/`), as `locales.list` reports them. */
export interface LocalLocalesSnapshot {
	dir: string;
	files: LocalLocaleFile[];
}

export interface UserThemeFileOk {
	fileName: string;
	ok: true;
	/** The parsed JSON, unvalidated: the theme schema is owned by the web client. */
	manifest: unknown;
}

export type UserThemeFileErrorCode = "too-large" | "too-many" | "unreadable" | "invalid-json";

export interface UserThemeFileError {
	fileName: string;
	ok: false;
	error: UserThemeFileErrorCode;
	/** Parser or OS detail for `invalid-json` / `unreadable`, untranslated. */
	detail?: string;
}

export type UserThemeFile = UserThemeFileOk | UserThemeFileError;

/** The host's user theme files (`<dataDir>/themes/`), as `themes.list` reports them. */
export interface UserThemesSnapshot {
	dir: string;
	files: UserThemeFile[];
}

const USER_FONT_FILE_ERROR_CODES = [
	"too-large",
	"too-many",
	"unsupported-collection",
	"invalid-font",
	"unreadable",
] as const;
export type UserFontFileErrorCode = (typeof USER_FONT_FILE_ERROR_CODES)[number];

/** What a user font file declares in its own tables. */
export interface UserFontFace {
	family: string;
	style: "normal" | "italic";
	/** One value for a static face; the `wght` axis range for a variable one. */
	weight: { min: number; max: number };
	monospace: boolean;
}

export interface UserFontFileOk {
	fileName: string;
	ok: true;
	/** Same-origin path serving the file, versioned by its content signature. */
	url: string;
	face: UserFontFace;
}

export interface UserFontFileError {
	fileName: string;
	ok: false;
	error: UserFontFileErrorCode;
	/** Parser or OS detail for `invalid-font` / `unreadable`, untranslated. */
	detail?: string;
}

export type UserFontFile = UserFontFileOk | UserFontFileError;

/** The host's user font files (`<dataDir>/fonts/`), as `fonts.list` reports them. */
export interface UserFontsSnapshot {
	dir: string;
	files: UserFontFile[];
}

function isUserFontFace(value: unknown): value is UserFontFace {
	if (typeof value !== "object" || value === null) return false;
	const weight = Reflect.get(value, "weight");
	const style = Reflect.get(value, "style");
	if (typeof weight !== "object" || weight === null) return false;
	const min = Reflect.get(weight, "min");
	const max = Reflect.get(weight, "max");
	return (
		isFontFamilyName(Reflect.get(value, "family")) &&
		(style === "normal" || style === "italic") &&
		typeof min === "number" &&
		typeof max === "number" &&
		min <= max &&
		typeof Reflect.get(value, "monospace") === "boolean"
	);
}

/** The shape `fonts.list` and a `/fonts/` upload report for one file. */
export function isUserFontFile(value: unknown): value is UserFontFile {
	if (typeof value !== "object" || value === null) return false;
	if (typeof Reflect.get(value, "fileName") !== "string") return false;
	const ok = Reflect.get(value, "ok");
	if (ok === true) {
		return (
			typeof Reflect.get(value, "url") === "string" && isUserFontFace(Reflect.get(value, "face"))
		);
	}
	const error = Reflect.get(value, "error");
	return ok === false && USER_FONT_FILE_ERROR_CODES.some((code) => code === error);
}

/** A family the host operating system's font service reports. */
export interface InstalledFontFamily {
	name: string;
	/** Advisory: clients confirm by measuring the face they actually render. */
	monospaceHint: boolean;
}

export interface InstalledFontsResult {
	families: InstalledFontFamily[];
}

/** Serves (`GET`) and accepts (`PUT`) user font files by base name. */
export const USER_FONTS_ROUTE = "/fonts/";

/** The host route that serves an installed extension's web half (§ Installed extensions). */
export const EXTENSION_ASSETS_ROUTE = "/extensions/";
/** Required on `PUT` uploads: a non-simple header forces a CORS preflight the host never answers. */
export const USER_FONT_UPLOAD_HEADER = {
	name: "X-ThinkRail-Request",
	value: "font-upload",
} as const;
export const USER_FONT_EXTENSIONS = [".ttf", ".otf", ".woff", ".woff2"] as const;

export const REVIEW_AUTO_FIX_ROUNDS = { min: 1, max: 10, default: 3 } as const;

export function isReviewAutoFixRounds(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= REVIEW_AUTO_FIX_ROUNDS.min &&
		value <= REVIEW_AUTO_FIX_ROUNDS.max
	);
}

export const SUBAGENT_MAX_CONCURRENT = { min: 1, max: 16, default: 4 } as const;

export function isSubagentMaxConcurrent(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= SUBAGENT_MAX_CONCURRENT.min &&
		value <= SUBAGENT_MAX_CONCURRENT.max
	);
}

export const SUBAGENT_ACCESS_LEVELS = [
	"read-only",
	"verify",
	"isolated",
	"edit",
] as const satisfies readonly SubagentAccess[];

export function isSubagentAccess(value: unknown): value is SubagentAccess {
	return SUBAGENT_ACCESS_LEVELS.some((level) => level === value);
}

/** A new or renamed agent's name: 1–64 lowercase letters, digits and hyphens, not starting with a hyphen. */
export function isSubagentName(value: string): boolean {
	return /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
}

function isWholeIn(value: unknown, range: { min: number; max: number }): value is number {
	return (
		typeof value === "number" && Number.isInteger(value) && value >= range.min && value <= range.max
	);
}

export const SUBAGENT_DEPTH = { min: 1, max: 4, default: 2 } as const;

export function isSubagentDepth(value: unknown): value is number {
	return isWholeIn(value, SUBAGENT_DEPTH);
}

export const SUBAGENT_TREE_TURNS = { min: 1, max: 10_000, default: 200, maxDefault: 600 } as const;

export function isSubagentTreeTurns(value: unknown): value is number | null {
	return value === null || isWholeIn(value, SUBAGENT_TREE_TURNS);
}

export function isSubagentTreeTurnsMax(value: unknown): value is number {
	return isWholeIn(value, SUBAGENT_TREE_TURNS);
}

export const SUBAGENT_TREE_COST_USD = { min: 0.01, max: 10_000 } as const;

export function isSubagentTreeCostUsd(value: unknown): value is number | null {
	return (
		value === null ||
		(typeof value === "number" &&
			Number.isFinite(value) &&
			value >= SUBAGENT_TREE_COST_USD.min &&
			value <= SUBAGENT_TREE_COST_USD.max)
	);
}

export function isWireModelRef(value: unknown): value is WireModel {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const provider: unknown = Reflect.get(value, "provider");
	const id: unknown = Reflect.get(value, "id");
	const name: unknown = Reflect.get(value, "name");
	return (
		typeof provider === "string" &&
		provider.length > 0 &&
		typeof id === "string" &&
		id.length > 0 &&
		typeof name === "string" &&
		Array.isArray(Reflect.get(value, "thinkingLevels"))
	);
}

export function isSubagentTierModel(value: unknown): value is SubagentTierModel {
	return value === "auto" || isWireModelRef(value);
}

export const SUBAGENT_ADVISOR_POLICIES = [
	"strongest-other-provider",
	"strongest-same-provider",
] as const satisfies readonly SubagentAdvisorModel[];

export function isSubagentAdvisorModel(value: unknown): value is SubagentAdvisorModel {
	return SUBAGENT_ADVISOR_POLICIES.some((policy) => policy === value) || isWireModelRef(value);
}

export const SUBAGENT_HOST_MAX_CONCURRENT = { min: 1, max: 64, default: 16 } as const;

export function isSubagentHostMaxConcurrent(value: unknown): value is number {
	return isWholeIn(value, SUBAGENT_HOST_MAX_CONCURRENT);
}

export const SUBAGENT_ISOLATED_MAX = { min: 1, max: 32, default: 6 } as const;

export function isSubagentIsolatedMax(value: unknown): value is number {
	return isWholeIn(value, SUBAGENT_ISOLATED_MAX);
}

const SUBAGENT_CEILING_FIELDS = {
	access: isSubagentAccess,
	maxDepth: isSubagentDepth,
	backgroundCommands: (value: unknown) => typeof value === "boolean",
	peers: (value: unknown) => typeof value === "boolean",
	treeTurns: (value: unknown) => value === false || isSubagentTreeTurnsMax(value),
	treeCostUsd: (value: unknown) => value === false || isSubagentTreeCostUsd(value),
} satisfies { [K in keyof Required<SubagentCeilingOverride>]: (value: unknown) => boolean };

export const SUBAGENT_CEILING_OVERRIDE_KEYS = [
	"access",
	"maxDepth",
	"backgroundCommands",
	"peers",
	"treeTurns",
	"treeCostUsd",
] as const satisfies readonly (keyof SubagentCeilingOverride)[];

/** Whether `value` may be stored in that workspace ceiling field; `null` never can (it clears). */
export function isSubagentCeilingValue<K extends keyof SubagentCeilingOverride>(
	key: K,
	value: unknown,
): value is Exclude<SubagentCeilingOverride[K], undefined> {
	return value !== null && SUBAGENT_CEILING_FIELDS[key](value);
}

export const JBCENTRAL_QUOTA_REFRESH_SECONDS = { min: 1, max: 3600, default: 30 } as const;

export function isJbcentralQuotaRefreshSeconds(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= JBCENTRAL_QUOTA_REFRESH_SECONDS.min &&
		value <= JBCENTRAL_QUOTA_REFRESH_SECONDS.max
	);
}

export const DEFAULT_CONFIG: AppConfig = {
	theme: "dark",
	themeMode: "fixed",
	analyticsEnabled: false,
	analyticsConsentConfirmed: false,
	notificationsEnabled: true,
	terminalReplayKb: TERMINAL_REPLAY_KB.default,
	terminalWindowsShell: "auto",
	composerGrowthLimit: "half-chat",
	questionPanelHeight: QUESTION_PANEL_HEIGHT_PERCENT.default,
	chatLineWidth: LINE_WIDTH_COLUMNS.default.chat,
	fileLineWidth: LINE_WIDTH_COLUMNS.default.file,
	chatLineWidthBounded: true,
	fileLineWidthBounded: true,
	voiceInputEnabled: true,
	customLayoutPresets: [],
	favoriteModels: [],
	recentModels: [],
	reviewAutoFix: false,
	reviewAutoFixRounds: REVIEW_AUTO_FIX_ROUNDS.default,
	agentReviewEnabled: false,
	subagentsEnabled: true,
	subagentMaxConcurrent: SUBAGENT_MAX_CONCURRENT.default,
	subagentAccess: "edit",
	subagentMaxDepth: SUBAGENT_DEPTH.default,
	subagentBackgroundCommands: true,
	subagentPeers: true,
	subagentTreeTurns: SUBAGENT_TREE_TURNS.default,
	subagentTreeTurnsMax: SUBAGENT_TREE_TURNS.maxDefault,
	subagentTreeCostUsd: null,
	subagentHostMaxConcurrent: SUBAGENT_HOST_MAX_CONCURRENT.default,
	subagentIsolatedMax: SUBAGENT_ISOLATED_MAX.default,
	subagentIsolatedAgentApply: false,
	subagentStrongestModel: "auto",
	subagentFastModel: "auto",
	subagentAdvisorModel: "strongest-other-provider",
	jbcentralQuotaEnabled: true,
	jbcentralQuotaRefreshSeconds: JBCENTRAL_QUOTA_REFRESH_SECONDS.default,
	settleIdleDays: SETTLE_IDLE_DAYS.default,
	settledRemovalDays: null,
	projectsFolder: DEFAULT_PROJECTS_FOLDER,
	projectsFolderNoticeShown: false,
	disabledSubagents: [],
	disabledExtensions: [],
	extensionSettings: {},
	otherAgentSkills: false,
	repeatHints: false,
	disabledPackages: [],
	locale: SYSTEM_LOCALE_PREFERENCE,
	onboardingDismissed: false,
	interfaceFont: { family: null, fallbacks: [] },
	codeFont: { family: null, fallbacks: [] },
	codeFontSize: CODE_FONT_SIZE.default,
	terminalFontSize: null,
	codeLigatures: false,
	fontWeightOffset: FONT_WEIGHT_OFFSET.default,
	keybindings: {},
	pullRequestFilters: {},
};

export type FontSettings = Pick<
	AppConfig,
	| "interfaceFont"
	| "codeFont"
	| "codeFontSize"
	| "terminalFontSize"
	| "codeLigatures"
	| "fontWeightOffset"
>;

/** Each font field independently: a malformed one falls back to its own default. */
export function normalizeFontSettings(value: unknown): FontSettings {
	const record = typeof value === "object" && value !== null ? value : {};
	const interfaceFont = Reflect.get(record, "interfaceFont");
	const codeFont = Reflect.get(record, "codeFont");
	const codeFontSize = Reflect.get(record, "codeFontSize");
	const terminalFontSize = Reflect.get(record, "terminalFontSize");
	const codeLigatures = Reflect.get(record, "codeLigatures");
	const fontWeightOffset = Reflect.get(record, "fontWeightOffset");
	return {
		interfaceFont: isFontChoice(interfaceFont) ? interfaceFont : DEFAULT_CONFIG.interfaceFont,
		codeFont: isFontChoice(codeFont) ? codeFont : DEFAULT_CONFIG.codeFont,
		codeFontSize: isCodeFontSize(codeFontSize) ? codeFontSize : DEFAULT_CONFIG.codeFontSize,
		terminalFontSize: isTerminalFontSize(terminalFontSize)
			? terminalFontSize
			: DEFAULT_CONFIG.terminalFontSize,
		codeLigatures:
			typeof codeLigatures === "boolean" ? codeLigatures : DEFAULT_CONFIG.codeLigatures,
		fontWeightOffset: isFontWeightOffset(fontWeightOffset)
			? fontWeightOffset
			: DEFAULT_CONFIG.fontWeightOffset,
	};
}

export function normalizeThemePreference(value: unknown): ThemePreference {
	const record = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
	const rawTheme = Reflect.get(record, "theme");
	const rawMode = Reflect.get(record, "themeMode");
	const rawPair = Reflect.get(record, "systemThemePair");
	const systemThemePair = isSystemThemePair(rawPair)
		? { light: rawPair.light, dark: rawPair.dark }
		: undefined;
	const themeMode =
		isThemeMode(rawMode) && (rawMode === "fixed" || systemThemePair)
			? rawMode
			: DEFAULT_CONFIG.themeMode;
	return {
		theme: typeof rawTheme === "string" ? rawTheme : DEFAULT_CONFIG.theme,
		themeMode,
		...(systemThemePair ? { systemThemePair } : {}),
	};
}

export const TODO_NUDGE_PREFIX = "[thinkrail:todo-nudge] ";

export function isControlMessage(text: string): boolean {
	return text.startsWith(TODO_NUDGE_PREFIX);
}

export function confirmedEditPath(details: unknown): string | undefined {
	if (!details || typeof details !== "object" || !("patch" in details)) return undefined;
	const { patch } = details;
	if (typeof patch !== "string") return undefined;
	const path = /^--- ([^\n]+)\n\+\+\+ \1\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(patch)?.[1];
	if (!path || hasControlCharacter(path) || /\n--- [^\n]+\n\+\+\+ [^\n]+\n@@ /.test(patch))
		return undefined;
	return path;
}

export const IMAGE_MAX_BASE64_BYTES = 4.5 * 1024 * 1024;

export function base64EncodedLength(byteLength: number): number {
	return Math.ceil(byteLength / 3) * 4;
}

export const ACCEPTED_IMAGE_TYPES: readonly string[] = [
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
];

export const REQUEST_IMAGE_BASE64_BUDGET = 12 * 1024 * 1024;

export function isRetriedAttempt(
	messages: readonly { role: string; stopReason?: string }[],
	index: number,
): boolean {
	const message = messages[index];
	if (message?.role !== "assistant" || message.stopReason !== "error") return false;
	return messages[index + 1]?.role === "assistant";
}

export type HistoryScope =
	| { kind: "chat"; sessionId: string }
	| { kind: "workspace"; workspaceId: string }
	| { kind: "project"; projectId: string }
	| { kind: "all" };

export interface PromptHit {
	text: string;
	timestamp: number;
	sessionId: string;
	sessionTitle?: string;
	workspaceId?: string;
	projectId?: string;
	cwd: string;
	messageIndex?: number;
	anchorText?: string;
}

export interface MessageHit extends PromptHit {
	role: "user" | "assistant";
	snippet: string;
	messageIndex: number;
	anchorText: string;
}

export const MAX_HISTORY_LIMIT = 200;

export const MAX_HISTORY_QUERY_LENGTH = 200;

export interface HistorySearchResult {
	prompts: PromptHit[];
	messages: MessageHit[];
	promptTotal: number;
	messageTotal: number;
	indexing: boolean;
}

export const SEARCH_KINDS = ["transcript", "file", "spec", "section", "plan"] as const;

export type SearchKind = (typeof SEARCH_KINDS)[number];

export const MAX_SEARCH_QUERY_LENGTH = 200;

export const MAX_SEARCH_GROUP_LIMIT = 50;

export const MAX_SEARCH_PREVIEW_BYTES = 2 * 1024 * 1024;

/** Where the palette is: the active workspace, else the context project's folder, is the one root files and specs are searched in. */
export interface SearchContext {
	projectId?: string;
	workspaceId?: string;
}

export interface SearchHitBase {
	/** `kind:id[:locator]` — stable across replies so the client can keep a selection. */
	id: string;
	title: string;
	subtitle?: string;
	/** The shared matcher's tier and score; the client merges host hits with its own by these. */
	tier: MatchTier;
	score: number;
	ranges?: Record<string, [number, number][]>;
	projectId: string;
	workspaceId: string;
}

/** Where a `section` hit sits in its spec, and how many of the query's words it holds. */
export interface SearchHitSection {
	/** The heading trail joined by ` › `; empty for the text before the first heading. */
	heading: string;
	/** 1-based line of the heading in the file. */
	line: number;
	matched: number;
	terms: number;
}

export type SearchHit =
	/** A root-relative POSIX `path`; `size` is the bytes on disk when the host could read them. */
	| (SearchHitBase & { kind: "file"; path: string; size?: number })
	| (SearchHitBase & { kind: "spec"; path: string; specId: string; size: number })
	/** A spec section ranked by the query's words; `snippet` is its best-matching text. */
	| (SearchHitBase & {
			kind: "section";
			path: string;
			specId: string;
			snippet: string;
			section: SearchHitSection;
	  })
	| (SearchHitBase & { kind: "plan"; sessionId: string })
	/** `anchorText` re-finds the message when compaction moved `messageIndex`. */
	| (SearchHitBase & {
			kind: "transcript";
			sessionId: string;
			messageIndex: number;
			anchorText: string;
	  });

/** `indexing`: never loaded yet; `refreshing`: a reload runs behind these hits; `failed`: the last load failed (its last good hits stay). */
export type SearchGroupState = "ready" | "indexing" | "refreshing" | "failed";

/** Why a group may miss hits: the scan ran out of time, or only `fileList` files of the root are listed. */
export interface SearchGroupCut {
	time?: true;
	fileList?: number;
}

export interface SearchGroup {
	kind: SearchKind;
	hits: SearchHit[];
	total: number;
	state: SearchGroupState;
	cut?: SearchGroupCut;
}

export interface SearchQueryResult {
	groups: SearchGroup[];
}

export const TEXT_SEARCH_LIMITS = {
	lines: 2000,
	fileBytes: 1_000_000,
	lineChars: 400,
	minQuery: 2,
	maxQuery: 200,
} as const;

export interface TextSearchMatch {
	/** 1-based line number in the file. */
	line: number;
	/** 1-based UTF-16 column and length of the first match in the full line, for opening at it. */
	column: number;
	length: number;
	/** The matched line, cut to `TEXT_SEARCH_LIMITS.lineChars` around its first match. */
	text: string;
	/** `[start, end)` UTF-16 offsets of every match inside `text`. */
	ranges: [number, number][];
}

export interface TextSearchFile {
	path: string;
	matches: TextSearchMatch[];
}

export type TextSearchEnd = "complete" | "limit" | "failed";

export interface TextSearchBatch {
	seq: number;
	/** The workspace whose files these are; absent when the context resolves to no root. */
	root?: { projectId: string; workspaceId: string };
	files: TextSearchFile[];
	done?: { reason: TextSearchEnd; files: number; lines: number };
}

/** The transcript window around a chat hit; files and specs render client-side through `fs.readFile`. */
export interface SearchPreviewTarget {
	kind: "chat";
	sessionId: string;
	messageIndex?: number;
	/** The hit's `anchorText`: the focus moves to the message it starts when compaction shifted the index. */
	anchorText?: string;
}

export interface SearchPreviewMessage {
	role: "user" | "assistant";
	messageIndex: number;
	text: string;
	focus: boolean;
}

export type SearchPreviewResult =
	| { kind: "transcript"; title: string; messages: SearchPreviewMessage[] }
	| { kind: "unavailable" };

export type TemplateScope = "global" | "project";

export interface TemplateInfo {
	name: string;
	description?: string;
	argumentHint?: string;
	scope: TemplateScope;
	filePath: string;
}

export interface Template extends TemplateInfo {
	content: string;
}

const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;

export function isWindowsDeviceName(name: string): boolean {
	return WINDOWS_DEVICE_NAME.test(name);
}

export function isValidTemplateName(name: string): boolean {
	if (name.length === 0) return false;
	if (name.startsWith(".")) return false;
	return (
		!name.includes("/") &&
		!name.includes("\\") &&
		!name.includes("\0") &&
		!name.includes(":") &&
		!isWindowsDeviceName(name)
	);
}

export type RepeatPick = "skill" | "template" | "rule";

export interface RepeatDrafts {
	name: string;
	description: string;
	skillBody: string;
	/** `null` when the text already holds pi argument syntax (`$1`, `$@`, `${…}`) a template would expand. */
	templateBody: string | null;
	argumentHint: string;
	rule: string;
}

export interface RepeatMatch {
	/** An opaque hash of the instruction; never its text. */
	fingerprint: string;
	/** Other sessions that sent it. */
	sessions: number;
	since: number;
	pick: RepeatPick;
	/** The draft's variable parts in order: the saved command's arguments. */
	variables: string[];
	drafts: RepeatDrafts;
}

export type AuthoringScope = "personal" | "project";

export interface RuleTarget {
	path: string;
	exists: boolean;
	/** The file's last lines, for the append preview. */
	tail: string[];
}

export interface AuthoringTargets {
	skills: { personal: string; project?: string };
	templates: { global: string; project?: string };
	rules: { personal: RuleTarget; project?: RuleTarget };
}

/** `unavailable`: reloaded, but the saved command does not run the saved file there (shadowed, untrusted). */
export type AuthoringReload = "reloaded" | "deferred" | "none" | "unavailable";

export interface AuthoredFile {
	path: string;
	reload: AuthoringReload;
}

export type RepeatHintAction = "shown" | "skill" | "template" | "rule" | "dismissed" | "never";

export const REPEAT_HINT_ACTIONS: readonly RepeatHintAction[] = [
	"shown",
	"skill",
	"template",
	"rule",
	"dismissed",
	"never",
];

export const SKILL_NAME_MAX_LENGTH = 64;

/** Longer texts are pasted material, never a repeat-hint instruction; the check skips them unparsed. */
export const REPEAT_MAX_TEXT_LENGTH = 4_000;

/** Pi's skill-name rule (lower-case letters, digits, single inner hyphens, at most 64 chars). */
export function isValidSkillName(name: string): boolean {
	return name.length <= SKILL_NAME_MAX_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

export type ReviewCommentKind = "inline" | "diff" | "file" | "review";

export type ReviewCommentStatus = "draft" | "sent" | "resolved" | "dismissed";

export type ReviewAnchorState = "anchored" | "moved" | "outdated";

export type ReviewSelector =
	| { kind: "lineRange"; startLine: number; endLine: number }
	| { kind: "textQuote"; exact: string; prefix: string; suffix: string }
	| { kind: "diffHunk"; hunkHeader: string }
	| { kind: "structural"; scheme: string; ref: string }
	| { kind: "region"; x: number; y: number; width: number; height: number; page?: number };

export interface ReviewAnchor {
	path: string;
	side: "base" | "worktree";
	baseRef?: string;
	scope?: GitDiffScope;
	contentHash?: string;
	selectors: ReviewSelector[];
}

export interface ReviewComment {
	id: string;
	reviewId: string;
	kind: ReviewCommentKind;
	anchor: ReviewAnchor | null;
	body: string;
	status: ReviewCommentStatus;
	anchorState: ReviewAnchorState;
	sessionId?: string;
	/** Who authored the remark — the human (default, absent) or the plan's reviewer agent. */
	author?: "user" | "agent";
	/** Provenance of an agent finding: the plan step (in its session) and the newest reviewed commit sha. */
	origin?: { todoId: string; reviewedSha: string; sessionId: string };
	/** v154: the reviewer run that filed this finding — a review loop outside plan steps. */
	loop?: ReviewLoopRef;
	/** v154: the latest decision on a loop finding — the chat's (`agent`) or the user's override. */
	triage?: ReviewTriage;
	/** Server-derived for the client, never persisted: the reviewed code was overwritten after review. */
	stale?: boolean;
	resolvedBy?: "agent" | "user";
	resolveNote?: string;
	createdAt: number;
	sentAt?: number;
	resolvedAt?: number;
}

export interface ReviewLoopRef {
	id: string;
	round: number;
	childSessionId: string;
}

export type ReviewTriageAction = "fix" | "dismiss" | "escalate";

export interface ReviewTriage {
	action: ReviewTriageAction;
	reason?: string;
	by: "agent" | "user";
	at: number;
}

/** v154: what `resolve_comment` records; `dismissed` and `escalated` apply to loop findings only. */
export type ReviewAgentOutcome = "resolved" | "dismissed" | "escalated";

export const REVIEW_OVERRIDE_ACTIONS = ["fix", "dismiss"] as const;

/** v154: the user's override of a loop finding's triage (`review.commentOverride`). */
export type ReviewOverrideAction = (typeof REVIEW_OVERRIDE_ACTIONS)[number];

export function isReviewOverrideAction(value: unknown): value is ReviewOverrideAction {
	return REVIEW_OVERRIDE_ACTIONS.some((action) => action === value);
}

export interface ReviewReadingStep {
	path: string;
	why: string;
}

/** The newest reviewer verdict's narrative for the workspace: its one-paragraph summary and the order it
 * suggests reading the change set in. Written by the host when a plan-step verdict lands; the Changes
 * review tab walks it. */
export interface ReviewGuide {
	summary: string;
	readingOrder: ReviewReadingStep[];
	verdict: PlanReviewVerdict;
	todoId: string;
	sessionId: string;
	reviewedSha: string;
	at: number;
}

export interface Review {
	id: string;
	workspaceId: string;
	status: "open" | "closed";
	baseSha: string;
	fileSessions?: Record<string, string>;
	doneFiles?: string[];
	guide?: ReviewGuide;
	createdAt: number;
	closedAt?: number;
}

export interface ReviewSnapshot {
	review: Review;
	comments: ReviewComment[];
}

export interface ReviewChangedPayload extends ReviewSnapshot {
	workspaceId: string;
}

/** A plan review that failed after `todo.startReview` acknowledged — the detached button/auto path has no
 * chat of its own, so the owning plan session raises the failure as a toast. `sessionId` routes it to that
 * plan only; duplicate views of one session dedupe on the toast body. See apps/web/src/panels/SPEC.md. */
export interface ReviewFailedPayload {
	workspaceId: string;
	sessionId: string;
	itemId: string;
	itemTitle: string;
	message: string;
}

/** Slim view of a sent review finding on a todo-review-fix message (path/lines pre-resolved host-side). */
export interface ReviewFixComment {
	id: string;
	kind: ReviewCommentKind;
	body: string;
	path?: string;
	startLine?: number;
	endLine?: number;
}

/** Structured payload of a todo-review-fix custom message; the message `content` stays the agent-read text. */
export interface ReviewFixDetails {
	itemId: string;
	itemTitle: string;
	reviewId?: string;
	/** The reviewer's/user's feedback prose (renderFixPackage note), when present. */
	note?: string;
	comments: ReviewFixComment[];
	/** v154: the user overrode a review loop finding's triage; `itemId` / `itemTitle` are then empty. */
	override?: ReviewOverrideAction;
}

export type PlanReviewVerdict = "approve" | "request_changes";

/** Result of the worker-invoked request_review tool (Option A): a review subagent's structured verdict on
 * a plan step. Carried as the tool result's `details`, rendered by the request_review card, and written to
 * the item's review record. See submodule-server-host-plan-review + submodule-server-todos. */
export interface PlanReviewResult {
	itemId: string;
	itemTitle: string;
	verdict: PlanReviewVerdict;
	reviewedSha?: string;
	/** The reviewer's one-paragraph rationale (shown on the card). */
	summary?: string;
	/** The reviewer's suggested order for reading the change set, one line of why per file. */
	readingOrder?: ReviewReadingStep[];
	findings: ReviewFixComment[];
	/** Host-set on an `approve` it refused to settle: findings from an earlier round are still open, so
	 * the step stays unreviewed until the worker resolves them. */
	blockedByOpenFindings?: number;
}

export const PLAN_REVIEW_VERDICTS: readonly PlanReviewVerdict[] = ["approve", "request_changes"];
export const REVIEW_READING_ORDER_LIMIT = 12;

function isReadingStep(value: unknown): value is ReviewReadingStep {
	if (!value || typeof value !== "object") return false;
	const step = value as Partial<ReviewReadingStep>;
	return (
		typeof step.path === "string" &&
		step.path.length > 0 &&
		typeof step.why === "string" &&
		step.why.length > 0
	);
}

const REVIEW_COMMENT_KINDS: readonly ReviewCommentKind[] = ["inline", "diff", "file", "review"];

function isPositiveInt(n: unknown): n is number {
	return typeof n === "number" && Number.isInteger(n) && n > 0;
}

/** A single reviewer finding: id + body required; kind (if present) a known enum; a line requires a path,
 * an endLine requires a startLine, and any range is positive and coherent. See submodule-server-host-plan-review. */
function isReviewFinding(f: unknown): f is ReviewFixComment {
	if (!f || typeof f !== "object") return false;
	const c = f as Partial<ReviewFixComment>;
	if (typeof c.id !== "string" || c.id.length === 0) return false;
	if (typeof c.body !== "string" || c.body.length === 0) return false;
	if (c.kind !== undefined && !REVIEW_COMMENT_KINDS.includes(c.kind)) return false;
	if (c.path !== undefined && typeof c.path !== "string") return false;
	if (c.startLine !== undefined && !isPositiveInt(c.startLine)) return false;
	if (c.endLine !== undefined && !isPositiveInt(c.endLine)) return false;
	if (c.startLine !== undefined && c.path === undefined) return false;
	if (c.endLine !== undefined && c.startLine === undefined) return false;
	if (c.startLine !== undefined && c.endLine !== undefined && c.endLine < c.startLine) return false;
	return true;
}

/** Validate the review subagent's parsed JSON verdict (untrusted — model output). Every finding field and
 * its enum/line coherence is checked, and the verdict/finding cardinality is enforced: a `request_changes`
 * with no actionable finding is rejected (it would strand the worker), while an `approve` may carry none. */
export function isPlanReviewResult(value: unknown): value is PlanReviewResult {
	if (!value || typeof value !== "object") return false;
	const r = value as Partial<PlanReviewResult>;
	if (typeof r.itemId !== "string" || typeof r.itemTitle !== "string") return false;
	if (typeof r.verdict !== "string" || !PLAN_REVIEW_VERDICTS.includes(r.verdict)) return false;
	if (r.summary !== undefined && typeof r.summary !== "string") return false;
	if (
		r.readingOrder !== undefined &&
		(!Array.isArray(r.readingOrder) ||
			r.readingOrder.length > REVIEW_READING_ORDER_LIMIT ||
			!r.readingOrder.every(isReadingStep))
	) {
		return false;
	}
	if (r.blockedByOpenFindings !== undefined && typeof r.blockedByOpenFindings !== "number")
		return false;
	if (!Array.isArray(r.findings)) return false;
	if (!r.findings.every(isReviewFinding)) return false;
	if (r.verdict === "request_changes" && r.findings.length === 0) return false;
	return true;
}
