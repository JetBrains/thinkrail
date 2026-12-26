import {
	ACCESS_PROTOCOL_VERSION,
	type AccessPerson,
	type AccessPrincipalSummary,
	type AccessResourceKind,
	type AccessRole,
	type AccessScopedGrant,
	type AccessState,
	ANALYTICS_CONSENT_PROTOCOL_VERSION,
	ARTIFACT_OUTPUTS_PROTOCOL_VERSION,
	ARTIFACT_ROLES_PROTOCOL_VERSION,
	ARTIFACTS_PROTOCOL_VERSION,
	accessIncludes,
	type BackgroundCommandSummary,
	BROWSER_VIEW_PROTOCOL_VERSION,
	blocksWorkspaceSettle,
	CHAT_RESOURCES_PROTOCOL_VERSION,
	CHATS_PROTOCOL_VERSION,
	canMarkCompletionUnread,
	DEFAULT_WORKSPACE_NAME,
	EXTENSION_BROWSE_PROTOCOL_VERSION,
	type ExtensionCatalogEntry,
	firstPromptOfTexts,
	type GitDiffScope,
	INSTALLED_EXTENSIONS_PROTOCOL_VERSION,
	isLiveResource,
	isSessionWorking,
	MCP_PROTOCOL_VERSION,
	type McpServerResourceSummary,
	METHOD_POLICIES,
	type MethodAccess,
	type MethodPolicy,
	MODEL_PICKER_PROTOCOL_VERSION,
	ONBOARDING_PROTOCOL_VERSION,
	type PendingJoin,
	PROJECT_CLONE_PROTOCOL_VERSION,
	PROJECT_TRUST_PROTOCOL_VERSION,
	type PresenceViewer,
	type Project,
	RESOURCE_HISTORY_PROTOCOL_VERSION,
	type ResourceKind,
	type ResourceRecord,
	ROLE_METHOD_ACCESS,
	resourceTallyTotal,
	SEARCH_PROTOCOL_VERSION,
	SERVER_FALLBACK_PROTOCOL_VERSION,
	SESSION_RENAME_PROTOCOL_VERSION,
	SESSION_STATE_PROTOCOL_VERSION,
	SETTLED_REMOVAL_PROTOCOL_VERSION,
	type SessionResourceHistory,
	type SessionResources,
	type SessionState,
	type SessionStateRecord,
	type SpecGraphNode,
	type SubagentResourceSummary,
	sameModel,
	TERMINAL_LINKS_PROTOCOL_VERSION,
	tallyResources,
	type WireModel,
	WORKSPACE_READ_STATE_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
	type Workspace,
	type WorkspaceArtifactsSnapshot,
	type WorkspaceSettleObservations,
	type WsMethodName,
} from "@thinkrail/contracts";
import type { Translator } from "@thinkrail/locales/react";
import type { LoginState } from "../auth";
import type { ChatMessageOrder } from "../chat/chatPreferences";
import {
	chatDisplayName,
	compactAge,
	isAbsolutePath,
	isMcpActiveState,
	type LayoutAttention,
	layoutResourceIdentity,
	mcpNeedsAction,
	normalizePath,
	readLayoutSelection,
	relativeTime,
	userText,
} from "../lib";
import type {
	LayoutAuxiliaryRegion,
	LayoutCenterTab,
	LayoutTab,
	LayoutToolId,
	WorkspaceLayoutDocument,
} from "../shell/layout";
import type { ConnectionStatus } from "../transport";
import type {
	ArtifactsView,
	ChangesTabSection,
	ClosedChat,
	ComposerFocusRequest,
	EditorTab,
	ExtensionCatalogRead,
	FilesTreeView,
	MarkedUnread,
	PendingMarkUnread,
	ResourcesCardEdge,
	RouteChatTarget,
	SessionRuntime,
	TerminalTab,
} from "./appStore";
import {
	type ChatResourceRead,
	type ChatResourceScope,
	type ChatResourceState,
	finishedChain,
} from "./chatResources";

export function selectLoginBusy(state: {
	activeLogin: LoginState | null;
	loginStarting: boolean;
}): boolean {
	return state.loginStarting || state.activeLogin !== null;
}

interface AnalyticsConsentState {
	protocolVersion: number | null;
	welcomeGeneration: number;
	analyticsConsentConfirmed: boolean;
}

export function selectAnalyticsConsentSupported(
	state: Pick<AnalyticsConsentState, "protocolVersion">,
): boolean {
	return (
		state.protocolVersion !== null && state.protocolVersion >= ANALYTICS_CONSENT_PROTOCOL_VERSION
	);
}

export function selectAnalyticsConsentPromptOpen(state: AnalyticsConsentState): boolean {
	return (
		selectAnalyticsConsentSupported(state) &&
		state.welcomeGeneration > 0 &&
		!state.analyticsConsentConfirmed
	);
}

interface ConnectionGenerationState {
	status: string;
	connectionGeneration: number;
}

export function isConnectedGeneration(
	state: ConnectionGenerationState,
	connectionGeneration: number,
): boolean {
	return state.status === "connected" && state.connectionGeneration === connectionGeneration;
}

interface ProtocolState {
	protocolVersion: number | null;
}

export function selectHostSearchAvailable(state: {
	welcomeProtocolVersion: number | null;
}): boolean {
	return (
		state.welcomeProtocolVersion !== null && state.welcomeProtocolVersion >= SEARCH_PROTOCOL_VERSION
	);
}

export function selectHostReachable(
	state: ProtocolState & { status: string; welcomeGeneration: number },
): boolean {
	return (
		state.status === "connected" && state.welcomeGeneration > 0 && state.protocolVersion !== null
	);
}

export function selectHostSearchReady(
	state: ProtocolState & { status: string; welcomeGeneration: number },
): boolean {
	return (
		selectHostReachable(state) &&
		state.protocolVersion !== null &&
		state.protocolVersion >= SEARCH_PROTOCOL_VERSION
	);
}

export function selectCanRenameChat(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= SESSION_RENAME_PROTOCOL_VERSION;
}

export function selectSupportsProjectTrust(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= PROJECT_TRUST_PROTOCOL_VERSION;
}

export function selectSupportsProjectClone(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= PROJECT_CLONE_PROTOCOL_VERSION;
}

export function selectSupportsOnboarding(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= ONBOARDING_PROTOCOL_VERSION;
}

type OnboardingState = ProtocolState & {
	onboardingDismissed: boolean;
	projects: readonly Pick<Project, "kind">[];
	recentProjects: readonly unknown[];
};

function hasRepoProject(projects: readonly Pick<Project, "kind">[]): boolean {
	return projects.some((project) => !isChatsContainer(project));
}

export function selectOnboardingEligible(state: OnboardingState): boolean {
	return (
		!state.onboardingDismissed &&
		selectSupportsOnboarding(state) &&
		!hasRepoProject(state.projects) &&
		state.recentProjects.length === 0
	);
}

export function selectOnboardingActive(
	state: OnboardingState & { onboardingWizard: "pending" | "shown" | "hidden" },
): boolean {
	if (state.onboardingWizard === "shown") return !hasRepoProject(state.projects);
	return state.onboardingWizard === "pending" && selectOnboardingEligible(state);
}

export function selectSupportsInstalledExtensions(state: ProtocolState): boolean {
	return (
		state.protocolVersion !== null && state.protocolVersion >= INSTALLED_EXTENSIONS_PROTOCOL_VERSION
	);
}

export function selectSupportsExtensionBrowse(state: ProtocolState): boolean {
	return (
		state.protocolVersion !== null && state.protocolVersion >= EXTENSION_BROWSE_PROTOCOL_VERSION
	);
}

export function selectBuiltinExtensions(catalog: ExtensionCatalogRead): ExtensionCatalogRead {
	return Array.isArray(catalog) ? catalog.filter((entry) => entry.kind !== "installed") : catalog;
}

export function selectInstalledExtensions(catalog: ExtensionCatalogRead): ExtensionCatalogEntry[] {
	return Array.isArray(catalog) ? catalog.filter((entry) => entry.kind === "installed") : [];
}

export interface InstalledWebHalf {
	api?: string;
	name: string;
	url: string;
	styles?: string;
	shadowed?: string[];
	serverTools?: string[];
}

export function selectInstalledWebHalves(
	state: ProtocolState & { extensionCatalog: ExtensionCatalogRead },
): InstalledWebHalf[] | null {
	if (state.protocolVersion === null) return null;
	if (!selectSupportsInstalledExtensions(state)) return [];
	if (!Array.isArray(state.extensionCatalog)) return null;
	return state.extensionCatalog.flatMap((entry) =>
		entry.kind === "installed" && entry.web
			? [
					{
						name: entry.name,
						url: entry.web.url,
						...(entry.web.api ? { api: entry.web.api } : {}),
						...(entry.web.styles ? { styles: entry.web.styles } : {}),
						...(entry.web.shadowed?.length ? { shadowed: entry.web.shadowed } : {}),
						...(entry.tools.length ? { serverTools: entry.tools } : {}),
					},
				]
			: [],
	);
}

/** Whether this connection may manage the host: an owner role, or any connection to a host older than people. */
export function selectHostAdmin(
	state: ProtocolState & { accessPrincipal: AccessPrincipalSummary | null },
): boolean {
	if (state.protocolVersion === null) return false;
	if (state.protocolVersion < ACCESS_PROTOCOL_VERSION) return true;
	return state.accessPrincipal?.role === "owner";
}

/** Who waits for an owner to let them in; only an owner's connection holds the `accessState` it reads. */
export function selectWaitingJoins(
	state: { accessState: AccessState | null },
	now: number,
): PendingJoin[] {
	return (state.accessState?.pending ?? []).filter((join) => join.expiresAt > now);
}

/** The person this admin connection acts for: the signed-in one, or the host's owner person for the owner token. */
export function selectOwnPerson(state: {
	accessPrincipal: AccessPrincipalSummary | null;
	accessState: AccessState | null;
}): AccessPerson | null {
	const { accessPrincipal: principal, accessState } = state;
	const own = accessState?.people.find((person) =>
		principal?.kind === "person" ? person.id === principal.personId : person.owner,
	);
	return own ?? null;
}

/** A person's shares that still hold: the cached access state outlives an expiry, which the host never announces. */
export function selectLiveGrants(person: AccessPerson, now: number): AccessScopedGrant[] {
	return (person.grants ?? []).filter(
		({ expiresAt }) => expiresAt === undefined || expiresAt > now,
	);
}

/** Whether this connection may add a project from a host folder: a role that runs commands, or a host older than people. */
export function selectMayAddProjects(state: {
	accessPrincipal: AccessPrincipalSummary | null;
}): boolean {
	const principal = state.accessPrincipal;
	return principal === null || principal.role === "full" || principal.role === "owner";
}

/** What an access check names: a chat in its workspace, a workspace, or (neither) the whole host. */
export interface AccessTarget {
	readonly projectId?: string;
	readonly workspaceId?: string;
	readonly sessionId?: string;
}

type AccessScopeLevel = "project" | "workspace" | "session";

const LEVEL_OF_RESOURCE: { readonly [K in AccessResourceKind]: AccessScopeLevel } = {
	project: "project",
	workspace: "workspace",
	session: "session",
	terminal: "workspace",
	dialog: "session",
};

/** The scopes a grant may name to cover `level` of the target, the level itself first. */
function coveringScopes(
	state: { workspaces: Record<string, Workspace[]> },
	target: AccessTarget,
	level: AccessScopeLevel,
): { kind: AccessScopeLevel; id: string }[] {
	const projectId =
		target.workspaceId === undefined
			? target.projectId
			: Object.values(state.workspaces)
					.flat()
					.find((workspace) => workspace.id === target.workspaceId)?.projectId;
	const chain: [AccessScopeLevel, string | undefined][] = [
		["session", target.sessionId],
		["workspace", target.workspaceId],
		["project", projectId],
	];
	const from = chain.findIndex(([kind]) => kind === level);
	return chain.slice(from).flatMap(([kind, id]) => (id === undefined ? [] : [{ kind, id }]));
}

/**
 * Whether the host would let this connection make `method` on `target`, by its `METHOD_POLICIES` entry
 * and the welcome's principal, as `access.authorize` decides: a host role reaching the method's access,
 * else a live share on the named resource or what holds it (any share, for a shared or catalog method
 * that names none). `atLeast` raises the access the call needs (a dialog's `answerAccess`). Always true on
 * a host older than people, or before a welcome named the connection.
 */
export function selectAllows(
	state: ProtocolState & {
		accessPrincipal: AccessPrincipalSummary | null;
		workspaces: Record<string, Workspace[]>;
	},
	method: WsMethodName,
	target: AccessTarget = {},
	options: { atLeast?: MethodAccess; now?: number } = {},
): boolean {
	const principal = state.accessPrincipal;
	if (
		!principal ||
		(state.protocolVersion !== null && state.protocolVersion < ACCESS_PROTOCOL_VERSION)
	) {
		return true;
	}
	const policy: MethodPolicy = METHOD_POLICIES[method];
	const access =
		options.atLeast && !accessIncludes(policy.access, options.atLeast)
			? options.atLeast
			: policy.access;
	const reaches = (role: AccessRole) => accessIncludes(ROLE_METHOD_ACCESS[role], access);
	if (principal.role && reaches(principal.role)) return true;
	const now = options.now ?? Date.now();
	const grants = (principal.grants ?? []).filter(
		(grant) => (grant.expiresAt === undefined || grant.expiresAt > now) && reaches(grant.role),
	);
	const named = (policy.on ?? []).map(([kind]) => LEVEL_OF_RESOURCE[kind]);
	const level = (["session", "workspace", "project"] as const).find(
		(candidate) =>
			named.includes(candidate) && coveringScopes(state, target, candidate)[0]?.kind === candidate,
	);
	if (level === undefined) return (policy.shared || policy.lists) === true && grants.length > 0;
	const scopes = coveringScopes(state, target, level);
	return grants.some((grant) =>
		scopes.some((scope) => scope.kind === grant.scope.kind && scope.id === grant.scope.id),
	);
}

const WORKSPACE_TOOL_READS = {
	specs: "spec.graph",
	files: "fs.readDir",
	review: "review.get",
	artifacts: "artifacts.list",
} as const satisfies Partial<Record<LayoutToolId, WsMethodName>>;

const NO_TOOLS: readonly LayoutToolId[] = [];

/** The workbench tools that show only what this connection may not read of the workspace, as for a guest of one chat in it. */
export function selectHiddenTools(
	state: Parameters<typeof selectAllows>[0],
	workspaceId: string,
): readonly LayoutToolId[] {
	const hidden = (
		Object.keys(WORKSPACE_TOOL_READS) as (keyof typeof WORKSPACE_TOOL_READS)[]
	).filter((tool) => !selectAllows(state, WORKSPACE_TOOL_READS[tool], { workspaceId }));
	return hidden.length > 0 ? hidden : NO_TOOLS;
}

/** Whether this connection may answer an extension dialog: as `session.extUiReply`, raised to its `answerAccess`, which `admin` asks of the host. */
export function selectAnswersDialog(
	state: Parameters<typeof selectAllows>[0],
	request: { sessionId: string; answerAccess?: "execute" | "admin" },
	workspaceId: string,
	now?: number,
): boolean {
	const target =
		request.answerAccess === "admin" ? {} : { workspaceId, sessionId: request.sessionId };
	return selectAllows(state, "session.extUiReply", target, {
		...(request.answerAccess ? { atLeast: request.answerAccess } : {}),
		...(now === undefined ? {} : { now }),
	});
}

/** Whether this connection holds only shares on chats, workspaces or projects, and no host role. */
export function selectScopedGuest(state: {
	accessPrincipal: AccessPrincipalSummary | null;
}): boolean {
	const principal = state.accessPrincipal;
	return principal !== null && principal.kind === "person" && principal.role === null;
}

/** The id this connection's person is known by among a chat's authors, or null while they have none. */
export function selectSelfPersonId(state: {
	accessPrincipal: AccessPrincipalSummary | null;
}): string | null {
	return state.accessPrincipal?.personId ?? null;
}

const NO_VIEWERS: readonly PresenceViewer[] = [];

/** Everyone who looks at the chat but this connection's own person. */
export function selectOtherViewers(
	state: {
		accessPrincipal: AccessPrincipalSummary | null;
		presence: Record<string, PresenceViewer[]>;
	},
	sessionId: string,
): readonly PresenceViewer[] {
	const self = selectSelfPersonId(state);
	const holdsOwnerToken = state.accessPrincipal?.kind === "owner";
	return (state.presence[sessionId] ?? NO_VIEWERS).filter(
		(viewer) => viewer.id !== self && !(holdsOwnerToken && viewer.owner),
	);
}

export function selectSupportsMcp(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= MCP_PROTOCOL_VERSION;
}

export function selectSupportsServerFallbackRepair(state: ProtocolState): boolean {
	return (
		state.protocolVersion !== null && state.protocolVersion >= SERVER_FALLBACK_PROTOCOL_VERSION
	);
}

export function supportsChatResources(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= CHAT_RESOURCES_PROTOCOL_VERSION;
}

/** Whether the host keeps picker favorites/recents and projects picker metadata onto the catalog. */
export function selectSupportsModelPicker(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= MODEL_PICKER_PROTOCOL_VERSION;
}

export function isChatResourceScopeAlive(
	state: ChatResourceState,
	scope: ChatResourceScope,
): boolean {
	return (
		!state.removedWorkspaceIds[scope.workspaceId] &&
		!state.deletedSessionsByWorkspace[scope.workspaceId]?.[scope.sessionId]
	);
}

export function selectChatResourceProjection(state: ChatResourceState, scope: ChatResourceScope) {
	return state.resourceSnapshots[scope.workspaceId]?.[scope.sessionId];
}

export function isChatResourceConnectionCurrent(
	state: ChatResourceState,
	read: ChatResourceScope & { connectionGeneration: number },
): boolean {
	return (
		isChatResourceScopeAlive(state, read) &&
		state.status === "connected" &&
		supportsChatResources(state.protocolVersion) &&
		state.connectionGeneration === read.connectionGeneration
	);
}

export function isChatResourceReadCurrent(
	state: ChatResourceState,
	read: ChatResourceRead,
): boolean {
	return (
		isChatResourceConnectionCurrent(state, read) &&
		selectChatResourceProjection(state, read)?.revision === read.revision
	);
}

export function selectChatResourceAuthority(
	state: ChatResourceState,
	scope: ChatResourceScope,
): boolean {
	const projection = selectChatResourceProjection(state, scope);
	return (
		!!projection?.fresh &&
		projection.connectionGeneration === state.connectionGeneration &&
		state.status === "connected" &&
		supportsChatResources(state.protocolVersion) &&
		isChatResourceScopeAlive(state, scope)
	);
}

export function selectChatResourcesVisible(
	state: ChatResourceState,
	scope: ChatResourceScope,
): boolean {
	return (
		isChatResourceScopeAlive(state, scope) &&
		(supportsChatResources(state.protocolVersion) ||
			(state.protocolVersion === null && !!selectChatResourceProjection(state, scope)))
	);
}

export function selectChatResourcesLoading(
	state: ChatResourceState,
	scope: ChatResourceScope,
): boolean {
	const projection = selectChatResourceProjection(state, scope);
	return (
		!projection?.snapshot &&
		!projection?.error &&
		state.status === "connected" &&
		supportsChatResources(state.protocolVersion)
	);
}

export type ChatResourcesStaleness =
	| "disconnected"
	| "refreshFailed"
	| "unavailable"
	| "refreshing";

export function selectChatResourcesStaleness(
	state: ChatResourceState,
	scope: ChatResourceScope,
): ChatResourcesStaleness | null {
	if (selectChatResourceAuthority(state, scope)) return null;
	if (state.status !== "connected" || !supportsChatResources(state.protocolVersion))
		return "disconnected";
	const projection = selectChatResourceProjection(state, scope);
	if (projection?.error) return projection.retrying ? "refreshFailed" : "unavailable";
	return projection?.snapshot ? "refreshing" : null;
}

export function isActiveBackgroundCommand(command: BackgroundCommandSummary): boolean {
	return isLiveResource({ kind: "command", summary: command });
}

export function isActiveSubagent(child: SubagentResourceSummary): boolean {
	return isLiveResource({ kind: "subagent", summary: child });
}

export function orderMcpResources(
	servers: readonly McpServerResourceSummary[],
): McpServerResourceSummary[] {
	return servers
		.slice()
		.sort(
			(a, b) =>
				Number(mcpNeedsAction(b.state)) - Number(mcpNeedsAction(a.state)) ||
				a.name.localeCompare(b.name),
		);
}

export function selectChatResourceGroups(
	snapshot: SessionResources | null | undefined,
	includeMcp = true,
	older: readonly ResourceRecord[] = [],
) {
	const commands: BackgroundCommandSummary[] = [];
	const subagents: SubagentResourceSummary[] = [];
	const recentCommands: BackgroundCommandSummary[] = [];
	const recentSubagents: SubagentResourceSummary[] = [];
	for (const command of snapshot?.commands ?? []) {
		(isActiveBackgroundCommand(command) ? commands : recentCommands).push(command);
	}
	for (const child of snapshot?.subagents ?? []) {
		(isActiveSubagent(child) ? subagents : recentSubagents).push(child);
	}
	const held = { snapshot: snapshot ?? null, older };
	const finishedCommands = finishedChain(held, "command").flatMap((record) =>
		record.kind === "command" ? [record.summary] : [],
	);
	const finishedSubagents = finishedChain(held, "subagent").flatMap((record) =>
		record.kind === "subagent" ? [record.summary] : [],
	);
	const mcpServers =
		includeMcp && snapshot?.mcpServers ? orderMcpResources(snapshot.mcpServers) : null;
	const history: SessionResourceHistory = snapshot?.history ?? {
		commands: tallyResources(recentCommands.map((summary) => ({ kind: "command", summary }))),
		subagents: tallyResources(recentSubagents.map((summary) => ({ kind: "subagent", summary }))),
	};
	const left = (total: number, held: number) => (snapshot?.history ? Math.max(0, total - held) : 0);
	return {
		commands,
		subagents,
		finishedCommands,
		finishedSubagents,
		history,
		finishedCount: resourceTallyTotal(history.commands) + resourceTallyTotal(history.subagents),
		remaining: {
			command: left(resourceTallyTotal(history.commands), finishedCommands.length),
			subagent: left(resourceTallyTotal(history.subagents), finishedSubagents.length),
		} satisfies Record<ResourceKind, number>,
		activeCount: commands.length + subagents.length,
		mcpServers,
		mcpActiveCount: mcpServers?.filter((server) => isMcpActiveState(server.state)).length ?? 0,
		mcpAttentionCount: mcpServers?.filter((server) => mcpNeedsAction(server.state)).length ?? 0,
	};
}

export function selectChatResourceOldest(
	state: ChatResourceState,
	scope: ChatResourceScope,
	kind: ResourceKind,
): ResourceRecord | undefined {
	return finishedChain(selectChatResourceProjection(state, scope), kind).at(-1);
}

export function supportsResourceHistory(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= RESOURCE_HISTORY_PROTOCOL_VERSION;
}

export function selectHasNormalizedSessionState(state: ProtocolState): boolean {
	return state.protocolVersion !== null && state.protocolVersion >= SESSION_STATE_PROTOCOL_VERSION;
}

interface SessionStateProjection {
	sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>>;
}

export function selectSessionState(
	state: SessionStateProjection,
	workspaceId: string,
	sessionId: string,
): SessionState | null {
	return state.sessionStateByWorkspace[workspaceId]?.[sessionId]?.state ?? null;
}

function sessionNeedsAttention(state: SessionState | null): boolean {
	return state !== null && (state.needsInput !== null || state.completionUnread);
}

export function selectSessionNeedsAttention(
	state: SessionStateProjection,
	workspaceId: string,
	sessionId: string,
): boolean {
	return sessionNeedsAttention(selectSessionState(state, workspaceId, sessionId));
}

export type WorkspaceOrder = "created" | "recent";

export function supportsWorkspaceSettling(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= WORKSPACE_SETTLE_PROTOCOL_VERSION;
}

export function supportsWorkspaceSettlePastAttention(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION;
}

export function supportsSettledRemoval(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= SETTLED_REMOVAL_PROTOCOL_VERSION;
}

export const SETTLED_SHELF_PAGE = 10;
export const SETTLED_SHELF_MORE = 25;
const DAY_MS = 24 * 60 * 60_000;

export type SettledReason =
	| { kind: "override"; since?: number }
	| { kind: "review"; state: "merged" | "closed" }
	| { kind: "idle"; since: number };

/** Chip text; `settledReasonTitle` is the long form. */
export function settledReasonLabel(t: Translator, reason: SettledReason, now: number): string {
	switch (reason.kind) {
		case "override":
			return t("store.settled.byYou");
		case "review":
			return reason.state === "merged" ? t("store.settled.merged") : t("store.settled.closed");
		case "idle":
			return t("store.settled.idle", { age: compactAge(t, reason.since, now) });
	}
}

export function settledReasonTitle(t: Translator, reason: SettledReason, now: number): string {
	switch (reason.kind) {
		case "override":
			return reason.since === undefined
				? t("store.settled.byYouTitle")
				: t("store.settled.byYouTitleAt", { time: relativeTime(t, reason.since, now) });
		case "review":
			return reason.state === "merged"
				? t("store.settled.prMergedTitle")
				: t("store.settled.prClosedTitle");
		case "idle":
			return t("store.settled.idleTitle", { age: compactAge(t, reason.since, now) });
	}
}

export interface SettledRow {
	workspace: Workspace;
	reason: SettledReason;
}

export interface WorkspacePartition {
	live: Workspace[];
	settled: SettledRow[];
}

interface PartitionState extends SessionStateProjection {
	workspaceSettlingSupported: boolean;
	workspaceSettleAttentionSupported?: boolean;
	activeWorkspaceId: string | null;
	activeWorkspaceLiveLatch: boolean;
	settleIdleDays: number | null;
}

/** Why a workspace sits on its project's Settled shelf, or `null` while it is live. */
export function selectWorkspaceSettledReason(
	state: PartitionState,
	workspace: Workspace,
	now: number,
): SettledReason | null {
	if (
		!state.workspaceSettlingSupported ||
		isDefaultWorkspace(workspace) ||
		isChatWorkspace(workspace)
	)
		return null;
	if (selectWorkspaceSettleBlocked(state, workspace.id)) {
		return null;
	}
	if (hasUnparkedAttention(state, workspace)) {
		return null;
	}
	if (workspace.settledOverride === "settled") {
		return workspace.settledAt === undefined
			? { kind: "override" }
			: { kind: "override", since: workspace.settledAt };
	}
	if (selectWorkspaceNeedsAttention(state, workspace.id)) {
		return null;
	}
	if (workspace.settledOverride === "active") return null;
	if (state.activeWorkspaceId === workspace.id && state.activeWorkspaceLiveLatch) return null;
	const review = workspace.review;
	if (review?.state === "merged" || review?.state === "closed") {
		if (review.changedAt === undefined) return null;
		const workedSince =
			workspace.lastActiveAt !== undefined && workspace.lastActiveAt > review.changedAt;
		if (!workedSince) return { kind: "review", state: review.state };
	} else if (review && (review.state === undefined || review.state === "open")) {
		return null;
	}
	if (state.settleIdleDays === null || workspace.lastActiveAt === undefined) return null;
	if (now - workspace.lastActiveAt > state.settleIdleDays * DAY_MS) {
		return { kind: "idle", since: workspace.lastActiveAt };
	}
	return null;
}

/** The Default row stays first; every other row splits into live and settled, newest created first or by `order`. */
export function selectWorkspacePartition(
	state: PartitionState & { workspaces: Record<string, Workspace[]> },
	projectId: string,
	now: number,
	order: WorkspaceOrder = "created",
): WorkspacePartition {
	const rows = state.workspaces[projectId] ?? [];
	if (!state.workspaceSettlingSupported) return { live: rows, settled: [] };
	const live: Workspace[] = [];
	const settled: SettledRow[] = [];
	for (const workspace of rows.toReversed()) {
		if (isDefaultWorkspace(workspace)) continue;
		const reason = selectWorkspaceSettledReason(state, workspace, now);
		if (reason) settled.push({ workspace, reason });
		else live.push(workspace);
	}
	if (order === "recent") {
		const byRecent = (a: Workspace, b: Workspace) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0);
		live.sort(byRecent);
		settled.sort((a, b) => byRecent(a.workspace, b.workspace));
	}
	const defaults = rows.filter(isDefaultWorkspace);
	return { live: [...defaults, ...live], settled };
}

/** Per loaded project, the rows the shelf took on its own (PR merged/closed or idle), never ones parked by hand. */
export function selectAutoSettledCounts(
	state: PartitionState & { workspaces: Record<string, Workspace[]> },
	now: number,
): { projectId: string; count: number }[] {
	const counts: { projectId: string; count: number }[] = [];
	for (const [projectId, rows] of Object.entries(state.workspaces)) {
		const count = rows.filter((workspace) => {
			const reason = selectWorkspaceSettledReason(state, workspace, now);
			return reason !== null && reason.kind !== "override";
		}).length;
		if (count > 0) counts.push({ projectId, count });
	}
	return counts;
}

/** When a settled row reached the shelf; `null` for a hand-parked row from before `settledAt` existed. */
export function settledSince(row: SettledRow, settleIdleDays: number | null): number | null {
	switch (row.reason.kind) {
		case "override":
			return row.reason.since ?? null;
		case "review":
			return row.workspace.review?.changedAt ?? null;
		case "idle":
			return settleIdleDays === null ? null : row.reason.since + settleIdleDays * DAY_MS;
	}
}

function selectWorkspaceHasNeedsInput(state: SessionStateProjection, workspaceId: string): boolean {
	return Object.values(state.sessionStateByWorkspace[workspaceId] ?? {}).some(
		(record) => record.state.needsInput !== null,
	);
}

export function selectWorkspaceSettleObservations(
	state: SessionStateProjection,
	workspaceId: string,
): WorkspaceSettleObservations {
	const observed: WorkspaceSettleObservations = { observedUnread: {}, observedQuestions: {} };
	for (const { sessionId, state: session } of Object.values(
		state.sessionStateByWorkspace[workspaceId] ?? {},
	)) {
		if (session.completionUnread && session.completion) {
			observed.observedUnread[sessionId] = session.completion.completionId;
		}
		if (session.needsInput?.kind === "tool-response") {
			observed.observedQuestions[sessionId] = {
				runId: session.runId,
				interactionId: session.needsInput.interactionId,
			};
		}
	}
	return observed;
}

function hasUnparkedAttention(state: SessionStateProjection, workspace: Workspace): boolean {
	return Object.values(state.sessionStateByWorkspace[workspace.id] ?? {}).some(
		({ sessionId, state: session }) => {
			if (session.completionUnread) return true;
			if (!session.needsInput) return false;
			const parked = workspace.settledQuestions?.[sessionId];
			return (
				parked?.interactionId !== session.needsInput.interactionId || parked.runId !== session.runId
			);
		},
	);
}

/** Settled rows across loaded projects that have stayed on the shelf for `settledRemovalDays`. */
export function selectSettledRemovalCandidates(
	state: PartitionState & {
		workspaces: Record<string, Workspace[]>;
		settledRemovalDays: number | null;
		protocolVersion: number | null;
		sessionStateSnapshotInstalled: boolean;
		accessPrincipal: AccessPrincipalSummary | null;
	},
	now: number,
): SettledRow[] {
	const days = state.settledRemovalDays;
	if (
		days === null ||
		!supportsSettledRemoval(state.protocolVersion) ||
		!state.sessionStateSnapshotInstalled
	)
		return [];
	const candidates: SettledRow[] = [];
	for (const projectId of Object.keys(state.workspaces)) {
		for (const row of selectWorkspacePartition(state, projectId, now).settled) {
			if (selectWorkspaceHasNeedsInput(state, row.workspace.id)) continue;
			if (!selectAllows(state, "workspace.removeSettled", { workspaceId: row.workspace.id }))
				continue;
			const since = settledSince(row, state.settleIdleDays);
			if (since !== null && now - since >= days * DAY_MS) candidates.push(row);
		}
	}
	return candidates;
}

export function selectWorkspaceNeedsAttention(
	state: SessionStateProjection,
	workspaceId: string,
): boolean {
	return Object.values(state.sessionStateByWorkspace[workspaceId] ?? {}).some((record) =>
		sessionNeedsAttention(record.state),
	);
}

export function supportsWorkspaceReadState(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= WORKSPACE_READ_STATE_PROTOCOL_VERSION;
}

export function supportsProjectlessChats(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= CHATS_PROTOCOL_VERSION;
}

export type WorkspaceReadAction = "markRead" | "markUnread";

export function selectWorkspaceReadAction(
	state: SessionStateProjection,
	workspaceId: string,
): WorkspaceReadAction | null {
	const records = Object.values(state.sessionStateByWorkspace[workspaceId] ?? {});
	if (records.some((record) => record.state.completionUnread)) return "markRead";
	if (records.some((record) => canMarkCompletionUnread(record.state))) return "markUnread";
	return null;
}

interface MarkedUnreadState {
	markingUnreadWorkspaces: Record<string, PendingMarkUnread>;
	markedUnreadBySession: Record<string, MarkedUnread>;
}

export function selectCompletionMarkedUnread(
	state: MarkedUnreadState,
	record: SessionStateRecord,
	options: { heldOnly?: boolean } = {},
): boolean {
	if (!record.state.completionUnread || !record.state.completion) return false;
	const completionId = record.state.completion.completionId;
	const pending = state.markingUnreadWorkspaces[record.workspaceId];
	if (pending?.candidates[record.sessionId] === completionId) return true;
	const mark = state.markedUnreadBySession[record.sessionId];
	return (
		mark !== undefined && mark.completionId === completionId && (!options.heldOnly || mark.held)
	);
}

export type SessionAttention = "needs-input" | "error" | "unread" | "running";

export function getSessionAttention(state: SessionState): SessionAttention | null {
	if (state.needsInput !== null) return "needs-input";
	if (state.completionUnread && state.completion?.outcome === "failed") return "error";
	if (state.completionUnread) return "unread";
	if (isSessionWorking(state)) return "running";
	return null;
}

export function selectWorkspaceIsRunning(
	state: SessionStateProjection,
	workspaceId: string,
): boolean {
	return Object.values(state.sessionStateByWorkspace[workspaceId] ?? {}).some((record) =>
		isSessionWorking(record.state),
	);
}

interface SettleBlockedState extends SessionStateProjection {
	workspaceSettleAttentionSupported?: boolean;
}

export function selectWorkspaceSettleBlocked(
	state: SettleBlockedState,
	workspaceId: string,
): boolean {
	if (!state.workspaceSettleAttentionSupported) {
		return (
			selectWorkspaceIsRunning(state, workspaceId) ||
			selectWorkspaceNeedsAttention(state, workspaceId)
		);
	}
	return Object.values(state.sessionStateByWorkspace[workspaceId] ?? {}).some((record) =>
		blocksWorkspaceSettle(record.state),
	);
}

interface ProjectRollupState extends SettleBlockedState {
	workspaces?: Record<string, Workspace[]>;
	workspaceSettlingSupported?: boolean;
}

function settledQuietWorkspaceIds(
	state: ProjectRollupState,
	projectId: string,
): Set<string> | null {
	if (!state.workspaceSettlingSupported || !state.workspaceSettleAttentionSupported) return null;
	const rows = state.workspaces?.[projectId];
	if (!rows) return null;
	let quiet: Set<string> | null = null;
	for (const workspace of rows) {
		if (
			workspace.settledOverride === "settled" &&
			!isDefaultWorkspace(workspace) &&
			!isChatWorkspace(workspace) &&
			!selectWorkspaceSettleBlocked(state, workspace.id) &&
			!hasUnparkedAttention(state, workspace)
		) {
			quiet ??= new Set();
			quiet.add(workspace.id);
		}
	}
	return quiet;
}

export function selectProjectNeedsAttention(state: ProjectRollupState, projectId: string): boolean {
	const quiet = settledQuietWorkspaceIds(state, projectId);
	return Object.values(state.sessionStateByWorkspace).some((records) =>
		Object.values(records).some(
			(record) =>
				record.projectId === projectId &&
				!quiet?.has(record.workspaceId) &&
				sessionNeedsAttention(record.state),
		),
	);
}

export function selectProjectIsRunning(state: ProjectRollupState, projectId: string): boolean {
	const quiet = settledQuietWorkspaceIds(state, projectId);
	return Object.values(state.sessionStateByWorkspace).some((records) =>
		Object.values(records).some(
			(record) =>
				record.projectId === projectId &&
				!quiet?.has(record.workspaceId) &&
				isSessionWorking(record.state),
		),
	);
}

interface CompletionAckState extends SessionStateProjection, MarkedUnreadState {
	status: string;
	connectionGeneration: number;
	sessions: Record<string, SessionRuntime>;
	renderedCompletionBySession: Record<string, string>;
}

export function selectPromptMayQueue(
	state: { sessions: Record<string, SessionRuntime> },
	sessionId: string,
): boolean {
	const runtime = state.sessions[sessionId];
	return (
		!!runtime &&
		(runtime.isStreaming ||
			runtime.hostState?.settleBusy === true ||
			runtime.queue.steering.length > 0 ||
			runtime.queue.followUp.length > 0)
	);
}

/** Whether an error turn added to the chat now would go with its next transcript read, or its message already went. */
export function selectErrorTurnWouldVanish(
	state: {
		status: ConnectionStatus;
		connectionGeneration: number;
		sessions: Record<string, SessionRuntime>;
	},
	sessionId: string,
	sentTurnId: string | undefined,
): boolean {
	const runtime = state.sessions[sessionId];
	if (!runtime) return false;
	const read = runtime.isStreaming
		? Math.max(runtime.syncedConnectionGeneration, runtime.runningSnapshotGeneration)
		: runtime.syncedConnectionGeneration;
	return (
		state.status !== "connected" ||
		read < state.connectionGeneration ||
		(sentTurnId !== undefined && !runtime.turns.some((turn) => turn.id === sentTurnId))
	);
}

export function selectReadyCompletionAck(
	state: CompletionAckState,
	workspaceId: string,
	sessionId: string,
): string | null {
	const record = state.sessionStateByWorkspace[workspaceId]?.[sessionId];
	const completion = record?.state.completion;
	const runtime = state.sessions[sessionId];
	if (
		state.status !== "connected" ||
		!completion ||
		!record.state.completionUnread ||
		!runtime ||
		runtime.syncedConnectionGeneration !== state.connectionGeneration ||
		runtime.hostState?.completion?.completionId !== completion.completionId ||
		state.renderedCompletionBySession[sessionId] !== completion.completionId ||
		selectCompletionMarkedUnread(state, record, { heldOnly: true })
	) {
		return null;
	}
	return completion.completionId;
}

interface ActiveWorkspaceState {
	activeWorkspaceId: string | null;
	workspaces: Record<string, Workspace[]>;
}

interface LayoutDocumentState {
	layoutDocumentsByWorkspace: Record<string, WorkspaceLayoutDocument>;
}

interface LayoutAttentionState extends LayoutDocumentState {
	layoutAttentionByWorkspace: Record<string, LayoutAttention>;
}

interface CenterResourceCacheState extends LayoutAttentionState {
	tabsByWorkspace: Record<string, EditorTab[]>;
	terminalsByWorkspace: Record<string, TerminalTab[]>;
}

interface ProjectContextState extends ActiveWorkspaceState {
	selectedProjectId: string | null;
	projects: Project[];
}

export interface LayoutTabPlacement {
	area: "center" | LayoutAuxiliaryRegion;
	groupId: string;
}

export interface LayoutResourcePlacement extends LayoutTabPlacement {
	tabId: string;
	tab: LayoutTab;
}

function findLayoutPlacement(
	document: WorkspaceLayoutDocument,
	matches: (tab: LayoutTab) => boolean,
): LayoutResourcePlacement | null {
	const findCenter = (node: WorkspaceLayoutDocument["center"]): LayoutResourcePlacement | null => {
		if (node.kind === "split") return findCenter(node.children[0]) ?? findCenter(node.children[1]);
		const tab = node.tabs.find(matches);
		return tab ? { area: "center", groupId: node.id, tabId: tab.id, tab } : null;
	};
	const center = findCenter(document.center);
	if (center) return center;
	for (const region of ["left", "right", "bottom"] as const) {
		for (const group of document[region].groups) {
			const tab = group.tabs.find(matches);
			if (tab) return { area: region, groupId: group.id, tabId: tab.id, tab };
		}
	}
	return null;
}

export function selectLayoutTabPlacement(
	state: LayoutDocumentState,
	workspaceId: string,
	tabId: string,
): LayoutTabPlacement | null {
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	if (!document) return null;
	const placement = findLayoutPlacement(document, (tab) => tab.id === tabId);
	return placement ? { area: placement.area, groupId: placement.groupId } : null;
}

export function selectLayoutResourcePlacement(
	state: LayoutDocumentState,
	workspaceId: string,
	resource: LayoutTab,
): LayoutResourcePlacement | null {
	return selectLayoutIdentityPlacement(state, workspaceId, layoutResourceIdentity(resource));
}

export function selectLayoutIdentityPlacement(
	state: LayoutDocumentState,
	workspaceId: string,
	identity: string,
): LayoutResourcePlacement | null {
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	if (!document) return null;
	return findLayoutPlacement(document, (tab) => layoutResourceIdentity(tab) === identity);
}

export function selectLayoutTabPreview(
	state: LayoutDocumentState,
	workspaceId: string,
	tabId: string,
): boolean {
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	if (!document) return false;
	const visit = (node: WorkspaceLayoutDocument["center"]): boolean =>
		node.kind === "split"
			? visit(node.children[0]) || visit(node.children[1])
			: node.previewTabId === tabId;
	return visit(document.center);
}

export function selectLayoutTabPlaced(
	state: LayoutDocumentState,
	workspaceId: string,
	tabId: string,
): boolean {
	return selectLayoutTabPlacement(state, workspaceId, tabId) !== null;
}

export function selectLayoutToolShowing(
	state: LayoutAttentionState,
	workspaceId: string,
	tool: LayoutToolId,
): boolean {
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	const attention = state.layoutAttentionByWorkspace[workspaceId];
	if (!document || !attention) return false;
	return (["left", "right", "bottom"] as const).some(
		(region) =>
			document[region].visible &&
			document[region].groups.some((group) => {
				if (group.folded) return false;
				const selection = readLayoutSelection(attention, group.id);
				const shown = group.tabs.find((tab) => tab.id === selection) ?? group.tabs[0];
				return shown?.kind === "tool" && shown.tool === tool;
			}),
	);
}

export function selectPanelViewState(
	state: { panelViewStatesByWorkspace: Record<string, Record<string, unknown>> },
	workspaceId: string,
	key: string,
): unknown {
	return state.panelViewStatesByWorkspace[workspaceId]?.[key];
}

export function selectAttentionCenterTab(
	state: LayoutAttentionState,
	workspaceId: string,
): LayoutCenterTab | null {
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	const attention = state.layoutAttentionByWorkspace[workspaceId];
	if (!document || !attention) return null;
	const find = (node: WorkspaceLayoutDocument["center"]): LayoutCenterTab | null => {
		if (node.kind === "split") return find(node.children[0]) ?? find(node.children[1]);
		if (node.id !== attention.lastFocusedCenterGroupId) return null;
		const selectedId = readLayoutSelection(attention, node.id);
		return node.tabs.find((tab) => tab.id === selectedId) ?? node.tabs[0] ?? null;
	};
	return find(document.center);
}

interface ChatAttentionState extends LayoutAttentionState {
	activeWorkspaceId: string | null;
	obscuredChatSessions: Record<string, true>;
	historyOpenRequest: { sessionId: string } | null;
}

export function selectChatAttended(
	state: ChatAttentionState,
	workspaceId: string,
	sessionId: string,
	{ ignoreHistory = false }: { ignoreHistory?: boolean } = {},
): boolean {
	if (
		state.activeWorkspaceId !== workspaceId ||
		(!ignoreHistory &&
			(state.obscuredChatSessions[sessionId] || state.historyOpenRequest?.sessionId === sessionId))
	)
		return false;
	const tab = selectAttentionCenterTab(state, workspaceId);
	return tab?.kind === "chat" && tab.sessionId === sessionId;
}

export function selectComposerFocusRequested(
	state: ChatAttentionState & {
		composerFocusRequest: ComposerFocusRequest | null;
		navTickByWorkspace: Record<string, number>;
	},
	workspaceId: string,
	sessionId: string,
): boolean {
	const request = state.composerFocusRequest;
	return (
		request !== null &&
		request.workspaceId === workspaceId &&
		(request.sessionId === null || request.sessionId === sessionId) &&
		selectWorkspaceNavTick(state, workspaceId) === request.navTick &&
		selectChatAttended(state, workspaceId, sessionId, {
			ignoreHistory: request.dismissHistory === true,
		})
	);
}

export function selectQuestionMayClaimFocus(
	state: { sessions: Record<string, { composerFocusWonOver: string | null }> },
	sessionId: string,
	toolCallId: string,
): boolean {
	return state.sessions[sessionId]?.composerFocusWonOver !== toolCallId;
}

export function selectResourcesCardEdge(state: {
	chatMessageOrder: ChatMessageOrder;
	resourcesCardEdge: ResourcesCardEdge;
}): ResourcesCardEdge {
	return state.chatMessageOrder === "newest-first" ? state.resourcesCardEdge : "bottom";
}

export function selectComposerFocusRequestStale(
	state: ChatAttentionState & {
		composerFocusRequest: ComposerFocusRequest | null;
		navTickByWorkspace: Record<string, number>;
		routeChatTarget: RouteChatTarget | null;
	},
	workspaceId: string,
): boolean {
	const request = state.composerFocusRequest;
	if (!request || request.workspaceId !== workspaceId) return false;
	if (state.activeWorkspaceId !== workspaceId) return true;
	if (selectWorkspaceNavTick(state, workspaceId) !== request.navTick) return true;
	if (
		!state.layoutDocumentsByWorkspace[workspaceId] ||
		!state.layoutAttentionByWorkspace[workspaceId]
	) {
		return false;
	}
	if (request.sessionId && selectCurrentRouteChatTarget(state)?.sessionId === request.sessionId) {
		return false;
	}
	const tab = selectAttentionCenterTab(state, workspaceId);
	if (!tab) return false;
	return !(
		tab.kind === "chat" &&
		(request.sessionId === null || tab.sessionId === request.sessionId)
	);
}

export function selectAttentionCenterResourceCacheKey(
	state: CenterResourceCacheState,
	workspaceId: string,
): string | null {
	const selected = selectAttentionCenterTab(state, workspaceId);
	if (!selected) return null;
	if (selected.kind === "terminal") {
		return (state.terminalsByWorkspace[workspaceId] ?? []).some(
			(terminal) => terminal.tabKey === selected.tabKey,
		)
			? selected.tabKey
			: null;
	}
	const identity = layoutResourceIdentity(selected);
	const cache = (state.tabsByWorkspace[workspaceId] ?? []).find((tab) => {
		switch (tab.kind) {
			case "file":
			case "diff":
			case "changes":
			case "chat":
			case "resource":
				return tab.kind === selected.kind && layoutResourceIdentity(tab) === identity;
			case "doc":
				return selected.kind === "document" && tab.sourceId === selected.sourceId;
		}
		return false;
	});
	return cache?.id ?? null;
}

export function selectAttentionCenterResourceReady(
	state: CenterResourceCacheState,
	workspaceId: string,
): boolean {
	return selectAttentionCenterResourceCacheKey(state, workspaceId) !== null;
}

export function isDefaultWorkspace(workspace: Pick<Workspace, "kind">): boolean {
	return workspace.kind === "default";
}

export function isExternalWorkspace(workspace: Pick<Workspace, "kind">): boolean {
	return workspace.kind === "external";
}

export function isUserOwnedWorkspace(workspace: Pick<Workspace, "kind">): boolean {
	return isDefaultWorkspace(workspace) || isExternalWorkspace(workspace);
}

/** A chat without a project: its own folder in the Chats container, never a git checkout. */
export function isChatWorkspace(workspace: Pick<Workspace, "kind">): boolean {
	return workspace.kind === "chat";
}

export function isChatsContainer(project: Pick<Project, "kind">): boolean {
	return project.kind === "chats";
}

/** Every repository project — the Chats container is never one of them. */
export function selectRepoProjects(state: Pick<ProjectContextState, "projects">): Project[] {
	return state.projects.filter((project) => !isChatsContainer(project));
}

export function selectChatsContainer(state: Pick<ProjectContextState, "projects">): Project | null {
	return state.projects.find(isChatsContainer) ?? null;
}

/** The chats without a project, newest activity first. */
export function selectChatWorkspaces(
	state: Pick<ProjectContextState, "projects" | "workspaces">,
): Workspace[] {
	const container = selectChatsContainer(state);
	if (!container) return [];
	return [...(state.workspaces[container.id] ?? [])].sort(
		(a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0),
	);
}

/** The title pi gave a chat's conversation, from the host's state records; `null` until the agent names it. */
export function selectChatWorkspaceTitle(
	state: { sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>> },
	workspaceId: string,
): string | null {
	for (const record of Object.values(state.sessionStateByWorkspace[workspaceId] ?? {})) {
		if (record.title) return record.title;
	}
	return null;
}

export function selectActiveWorkspace(state: ActiveWorkspaceState): Workspace | null {
	return state.activeWorkspaceId ? selectWorkspaceById(state, state.activeWorkspaceId) : null;
}

export function selectWorkspaceById(
	state: ActiveWorkspaceState,
	workspaceId: string,
): Workspace | null {
	for (const workspaces of Object.values(state.workspaces)) {
		const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
		if (workspace) return workspace;
	}
	return null;
}

export function selectActiveWorkspaceProjectId(state: ActiveWorkspaceState): string | null {
	return selectActiveWorkspace(state)?.projectId ?? null;
}

/** The active workspace when it has a repository: a chat without a project has none to scope to. */
export function selectActiveRepoWorkspaceId(state: ActiveWorkspaceState): string | undefined {
	const active = selectActiveWorkspace(state);
	return active && !isChatWorkspace(active) ? active.id : undefined;
}

export function selectActiveSubagentProjectTrust(state: ProjectContextState) {
	const workspaceId = selectActiveRepoWorkspaceId(state);
	return workspaceId ? selectContextProject(state)?.piResourceTrust : undefined;
}

export function selectContextProject(state: ProjectContextState): Project | null {
	const projectId = selectActiveWorkspace(state)?.projectId ?? state.selectedProjectId;
	return state.projects.find((project) => project.id === projectId) ?? null;
}

/** Find in Files has a root: the active workspace, else a context project that is not the Chats container. */
export function selectHasTextSearchScope(state: ProjectContextState): boolean {
	if (selectActiveWorkspace(state)) return true;
	const project = selectContextProject(state);
	return project !== null && !isChatsContainer(project);
}

/** The repository new work is created in: the context project unless it is the Chats container, else the first repository. */
export function selectContextRepoProject(state: ProjectContextState): Project | null {
	const context = selectContextProject(state);
	if (context && !isChatsContainer(context)) return context;
	const selected = state.projects.find(
		(project) => project.id === state.selectedProjectId && !isChatsContainer(project),
	);
	return selected ?? selectRepoProjects(state)[0] ?? null;
}

export interface HistoryTarget {
	workspaceId: string;
	tabId: string;
	sessionId: string;
}

export function selectActiveEditorTab(
	state: {
		tabsByWorkspace: Record<string, EditorTab[]>;
		activeTabByWorkspace: Record<string, string | null>;
	},
	workspaceId: string,
): EditorTab | null {
	const activeId = state.activeTabByWorkspace[workspaceId];
	return (state.tabsByWorkspace[workspaceId] ?? []).find((tab) => tab.id === activeId) ?? null;
}

export function selectWorkspaceChatTab(
	state: {
		tabsByWorkspace: Record<string, EditorTab[]>;
		activeTabByWorkspace: Record<string, string | null>;
	},
	workspaceId: string,
): Extract<EditorTab, { kind: "chat" }> | null {
	const tabs = state.tabsByWorkspace[workspaceId] ?? [];
	const active = selectActiveEditorTab(state, workspaceId);
	if (active?.kind === "chat") return active;
	const fallback = tabs.findLast((t) => t.kind === "chat");
	return fallback?.kind === "chat" ? fallback : null;
}

export function selectHistoryTarget(state: {
	activeWorkspaceId: string | null;
	tabsByWorkspace: Record<string, EditorTab[]>;
	activeTabByWorkspace: Record<string, string | null>;
}): HistoryTarget | null {
	const workspaceId = state.activeWorkspaceId;
	if (!workspaceId) return null;
	const chat = selectWorkspaceChatTab(state, workspaceId);
	return chat ? { workspaceId, tabId: chat.id, sessionId: chat.sessionId } : null;
}

export function selectRailPlanSessionId(
	state: LayoutAttentionState & {
		tabsByWorkspace: Record<string, EditorTab[]>;
		activeTabByWorkspace: Record<string, string | null>;
	},
	workspaceId: string,
): string | null {
	const active = selectAttentionCenterTab(state, workspaceId);
	if (active?.kind === "resource") return active.sessionId;
	return selectWorkspaceChatTab(state, workspaceId)?.sessionId ?? null;
}

export interface KnownChatLocation {
	workspaceId: string;
	title: string;
}

export function selectKnownChatLocation(
	state: {
		tabsByWorkspace: Record<string, EditorTab[]>;
		closedChatsByWorkspace: Record<string, ClosedChat[]>;
	},
	sessionId: string,
): KnownChatLocation | null {
	for (const [workspaceId, tabs] of Object.entries(state.tabsByWorkspace)) {
		const tab = tabs.find(
			(candidate) => candidate.kind === "chat" && candidate.sessionId === sessionId,
		);
		if (tab?.kind === "chat") return { workspaceId, title: tab.name };
	}
	for (const [workspaceId, chats] of Object.entries(state.closedChatsByWorkspace)) {
		const chat = chats.find((candidate) => candidate.sessionId === sessionId);
		if (chat) return { workspaceId, title: chat.title };
	}
	return null;
}

export function selectWorkspaceSessionIds(
	state: {
		tabsByWorkspace: Record<string, EditorTab[]>;
		closedChatsByWorkspace: Record<string, ClosedChat[]>;
		layoutDocumentsByWorkspace?: Record<string, WorkspaceLayoutDocument>;
	},
	workspaceId: string,
): string[] {
	const sessionIds = new Set(
		(state.tabsByWorkspace[workspaceId] ?? []).flatMap((tab) =>
			tab.kind === "chat" || tab.kind === "plan"
				? [tab.sessionId]
				: tab.kind === "doc"
					? [tab.sourceId]
					: [],
		),
	);
	for (const chat of state.closedChatsByWorkspace[workspaceId] ?? []) {
		sessionIds.add(chat.sessionId);
	}
	const visit = (node: WorkspaceLayoutDocument["center"]): void => {
		if (node.kind === "split") {
			visit(node.children[0]);
			visit(node.children[1]);
			return;
		}
		for (const tab of node.tabs) {
			if (tab.kind === "chat") sessionIds.add(tab.sessionId);
			if (tab.kind === "document" && tab.documentKind === "todo-plan") {
				sessionIds.add(tab.sourceId);
			}
		}
	};
	const document = state.layoutDocumentsByWorkspace?.[workspaceId];
	if (document) visit(document.center);
	return [...sessionIds];
}

export function selectCatalogModel(
	models: readonly WireModel[],
	ref: Pick<WireModel, "provider" | "id"> | null,
): WireModel | null {
	if (!ref) return null;
	return models.find((m) => sameModel(m, ref)) ?? null;
}

export const BRANCH_SCOPE: GitDiffScope = { kind: "branch" };

export function selectDiffScope(
	state: { diffScopeByWorkspace: Record<string, GitDiffScope> },
	workspaceId: string,
): GitDiffScope {
	return state.diffScopeByWorkspace[workspaceId] ?? BRANCH_SCOPE;
}

const EMPTY_FILES_TREE_VIEW: FilesTreeView = {
	expanded: [],
	changedCollapsed: [],
	scroll: {},
	seenActivePath: null,
};

export function selectFilesTreeView(
	state: { filesTreeByWorkspace: Record<string, FilesTreeView> },
	workspaceId: string,
): FilesTreeView {
	return state.filesTreeByWorkspace[workspaceId] ?? EMPTY_FILES_TREE_VIEW;
}

export function selectActiveFilePath(
	state: {
		tabsByWorkspace: Record<string, EditorTab[]>;
		activeTabByWorkspace: Record<string, string | null>;
	},
	workspaceId: string,
): string | null {
	const tab = selectActiveEditorTab(state, workspaceId);
	return tab?.kind === "file" || tab?.kind === "diff" ? normalizePath(tab.path) : null;
}

export function selectDiffBaseRef(state: ActiveWorkspaceState, workspaceId: string): string {
	const workspace = selectWorkspaceById(state, workspaceId);
	return workspace ? (workspace.diffBase ?? workspace.baseBranch) : "";
}

export function selectDiffTabTargetRef(
	state: ActiveWorkspaceState,
	tab: { workspaceId: string; scope: GitDiffScope },
): string {
	return tab.scope.kind === "branch" ? selectDiffBaseRef(state, tab.workspaceId) : "";
}

export function selectChangesTabSection(
	state: { tabsByWorkspace: Record<string, EditorTab[]> },
	workspaceId: string,
	tabId: string,
	path: string,
): ChangesTabSection | undefined {
	const tab = state.tabsByWorkspace[workspaceId]?.find((candidate) => candidate.id === tabId);
	return tab?.kind === "changes" ? tab.sections[path] : undefined;
}

export function selectChangesTabRendererIds(
	state: { tabsByWorkspace: Record<string, EditorTab[]> },
	workspaceId: string,
	tabId: string,
): Record<string, string> {
	const tab = state.tabsByWorkspace[workspaceId]?.find((candidate) => candidate.id === tabId);
	const ids: Record<string, string> = {};
	if (tab?.kind !== "changes") return ids;
	for (const [path, section] of Object.entries(tab.sections)) {
		if (section.rendererId) ids[path] = section.rendererId;
	}
	return ids;
}

export function matchesWorktreePath(reported: string, rel: string): boolean {
	const path = normalizePath(reported);
	if (path === rel) return true;
	return isAbsolutePath(path) && path.endsWith(`/${rel}`);
}

export function specPathMatcher(nodes: SpecGraphNode[]): (path: string) => boolean {
	const paths = nodes.map((node) => node.path);
	return (reported) => paths.some((rel) => matchesWorktreePath(reported, rel));
}

export function workspaceName(
	t: Translator,
	workspace: { kind?: Workspace["kind"] | undefined; name: string },
): string {
	return workspace.kind === "default" && workspace.name === DEFAULT_WORKSPACE_NAME
		? t("store.workspace.defaultName")
		: workspace.name;
}

export function selectChatName(
	state: { tabsByWorkspace: Record<string, EditorTab[]> },
	workspaceId: string,
	sessionId: string,
): string {
	const tabs = state.tabsByWorkspace[workspaceId] ?? [];
	return tabs.find((tab) => tab.kind === "chat" && tab.sessionId === sessionId)?.name ?? "";
}

export interface ChatFirstPromptState {
	sessions: Record<string, SessionRuntime>;
	sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>>;
	closedChatsByWorkspace: Record<string, ClosedChat[]>;
}

function* userTurnTexts(turns: SessionRuntime["turns"]): Generator<string> {
	for (const turn of turns) if (turn.kind === "user") yield userText(turn.message.content);
}

export function selectKnownChatTitle(
	state: {
		sessionStateByWorkspace: Record<string, Record<string, SessionStateRecord>>;
		layoutDocumentsByWorkspace: Record<string, WorkspaceLayoutDocument>;
		closedChatsByWorkspace: Record<string, ClosedChat[]>;
	},
	workspaceId: string,
	sessionId: string,
): string | null {
	const reported = state.sessionStateByWorkspace[workspaceId]?.[sessionId]?.title;
	if (reported !== undefined) return reported || null;
	const document = state.layoutDocumentsByWorkspace[workspaceId];
	if (document) {
		const visit = (node: WorkspaceLayoutDocument["center"]): string | null => {
			if (node.kind === "split") {
				return visit(node.children[0]) ?? visit(node.children[1]);
			}
			for (const tab of node.tabs) {
				if (tab.kind === "chat" && tab.sessionId === sessionId) return tab.name;
			}
			return null;
		};
		const fromLayout = visit(document.center);
		if (fromLayout) return fromLayout;
	}
	const closed = state.closedChatsByWorkspace[workspaceId] ?? [];
	return closed.find((chat) => chat.sessionId === sessionId)?.title ?? null;
}

export function selectReportedFirstPrompt(
	state: Pick<ChatFirstPromptState, "sessionStateByWorkspace" | "closedChatsByWorkspace">,
	workspaceId: string,
	sessionId: string,
): string | undefined {
	return (
		state.sessionStateByWorkspace[workspaceId]?.[sessionId]?.firstPrompt ??
		state.closedChatsByWorkspace[workspaceId]?.find((chat) => chat.sessionId === sessionId)
			?.firstPrompt
	);
}

export function selectChatFirstPrompt(
	state: ChatFirstPromptState,
	workspaceId: string,
	sessionId: string,
): string | undefined {
	const reported = selectReportedFirstPrompt(state, workspaceId, sessionId);
	if (reported) return reported;
	const runtime = state.sessions[sessionId];
	return runtime ? firstPromptOfTexts(userTurnTexts(runtime.turns)) : undefined;
}

export function selectChatPersisted(
	state: ChatFirstPromptState,
	workspaceId: string,
	sessionId: string,
): boolean {
	if (selectChatFirstPrompt(state, workspaceId, sessionId)) return true;
	return (
		state.sessions[sessionId]?.turns.some(
			(turn) => turn.kind === "user" || turn.kind === "assistant",
		) ?? false
	);
}

export function selectPersistedChatTabs(
	state: { tabsByWorkspace: Record<string, EditorTab[]> } & ChatFirstPromptState,
	workspaceId: string,
): string[] {
	const sessions: string[] = [];
	for (const tab of state.tabsByWorkspace[workspaceId] ?? []) {
		if (tab.kind !== "chat" || sessions.includes(tab.sessionId)) continue;
		if (selectChatPersisted(state, workspaceId, tab.sessionId)) sessions.push(tab.sessionId);
	}
	return sessions;
}

export function selectChatWorkspaceSession(
	state: ChatFirstPromptState,
	workspaceId: string,
): string | null {
	for (const sessionId of Object.keys(state.sessionStateByWorkspace[workspaceId] ?? {})) {
		if (selectChatPersisted(state, workspaceId, sessionId)) return sessionId;
	}
	return null;
}

export function selectChatWorkspaceFirstPrompt(
	state: ChatFirstPromptState,
	workspaceId: string,
): string | undefined {
	for (const sessionId of Object.keys(state.sessionStateByWorkspace[workspaceId] ?? {})) {
		const prompt = selectChatFirstPrompt(state, workspaceId, sessionId);
		if (prompt) return prompt;
	}
	return undefined;
}

export function selectRecordFirstPrompts(state: ChatFirstPromptState): Record<string, string> {
	const prompts: Record<string, string> = {};
	for (const [workspaceId, records] of Object.entries(state.sessionStateByWorkspace)) {
		for (const sessionId of Object.keys(records)) {
			const prompt = selectChatFirstPrompt(state, workspaceId, sessionId);
			if (prompt) prompts[sessionId] = prompt;
		}
	}
	return prompts;
}

export function selectUnnamedChatFirstPrompts(
	state: { tabsByWorkspace: Record<string, EditorTab[]> } & ChatFirstPromptState,
	workspaceId: string,
): Record<string, string> {
	const prompts: Record<string, string> = {};
	for (const tab of state.tabsByWorkspace[workspaceId] ?? []) {
		if ((tab.kind !== "chat" && tab.kind !== "plan") || tab.name.trim()) continue;
		if (tab.sessionId in prompts) continue;
		const prompt = selectChatFirstPrompt(state, workspaceId, tab.sessionId);
		if (prompt) prompts[tab.sessionId] = prompt;
	}
	return prompts;
}

export function selectChatTitle(
	t: Translator,
	state: { tabsByWorkspace: Record<string, EditorTab[]> } & ChatFirstPromptState,
	workspaceId: string,
	sessionId: string,
): string {
	return chatDisplayName(
		t,
		selectChatName(state, workspaceId, sessionId),
		selectChatFirstPrompt(state, workspaceId, sessionId),
	);
}

export function selectOpenChatTitles(
	t: Translator,
	state: { tabsByWorkspace: Record<string, EditorTab[]> } & ChatFirstPromptState,
	workspaceId: string,
): Record<string, string> {
	const titles: Record<string, string> = {};
	for (const tab of state.tabsByWorkspace[workspaceId] ?? []) {
		if (tab.kind === "chat") {
			titles[tab.sessionId] = chatDisplayName(
				t,
				tab.name,
				selectChatFirstPrompt(state, workspaceId, tab.sessionId),
			);
		}
	}
	return titles;
}

export function selectCompactionBlocker(
	state: { sessions: Record<string, SessionRuntime> },
	sessionId: string,
): "missing" | "compacting" | "working" | null {
	const runtime = state.sessions[sessionId];
	if (!runtime) return "missing";
	const last = runtime.turns.at(-1);
	if (last?.kind === "compaction" && last.status === "running") return "compacting";
	if (runtime.isStreaming || (runtime.hostState && isSessionWorking(runtime.hostState)))
		return "working";
	return null;
}

export function selectCompactionTurnIds(
	state: { sessions: Record<string, SessionRuntime> },
	sessionId: string,
): ReadonlySet<string> {
	return new Set(
		(state.sessions[sessionId]?.turns ?? [])
			.filter((turn) => turn.kind === "compaction")
			.map((turn) => turn.id),
	);
}

export function supportsTerminalLinks(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= TERMINAL_LINKS_PROTOCOL_VERSION;
}

export function supportsBrowserView(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= BROWSER_VIEW_PROTOCOL_VERSION;
}

export function supportsArtifactRoles(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= ARTIFACT_ROLES_PROTOCOL_VERSION;
}

const OUTPUTS_EXTENSION = "outputs";

interface ArtifactOutputsState {
	protocolVersion: number | null;
	disabledExtensions: readonly string[];
	extensionCatalog: ExtensionCatalogRead;
}

export function selectArtifactOutputsOffered(state: ArtifactOutputsState): boolean {
	if (state.protocolVersion === null || state.protocolVersion < ARTIFACT_OUTPUTS_PROTOCOL_VERSION)
		return false;
	const enabled = (name: string) => !state.disabledExtensions.includes(name);
	const catalog = Array.isArray(state.extensionCatalog) ? state.extensionCatalog : null;
	const publishers = catalog?.filter((entry) => entry.publishes) ?? [];
	// A host from before `publishes` lists the built-in publisher without it; an unread catalog says nothing.
	const unmarked =
		publishers.length === 0 &&
		(!catalog || catalog.some((entry) => entry.name === OUTPUTS_EXTENSION));
	return unmarked ? enabled(OUTPUTS_EXTENSION) : publishers.some(({ name }) => enabled(name));
}

export function selectArtifactsView(
	state: ArtifactOutputsState & { artifactsView: ArtifactsView | null },
): ArtifactsView {
	const outputs = selectArtifactOutputsOffered(state);
	const smart = supportsArtifactRoles(state.protocolVersion);
	const fallback = outputs ? "outputs" : smart ? "smart" : "list";
	const view = state.artifactsView ?? fallback;
	if (view === "outputs") return outputs ? view : fallback;
	if (view === "smart") return smart ? view : fallback;
	return view;
}

export type ArtifactsRoundFilter = "published" | "results" | "all";

export function selectArtifactsRoundFilter(
	state: ArtifactOutputsState & { artifactsView: ArtifactsView | null },
): ArtifactsRoundFilter {
	const view = selectArtifactsView(state);
	return view === "outputs" ? "published" : view === "smart" ? "results" : "all";
}

export function supportsArtifacts(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= ARTIFACTS_PROTOCOL_VERSION;
}

export function hostLacksArtifacts(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion < ARTIFACTS_PROTOCOL_VERSION;
}

export function artifactsWatermark(
	snapshot: WorkspaceArtifactsSnapshot,
	includeOutputs: boolean,
): number {
	let watermark = 0;
	for (const artifact of snapshot.artifacts) watermark = Math.max(watermark, artifact.firstSeenAt);
	if (!includeOutputs) return watermark;
	for (const output of snapshot.outputs ?? []) watermark = Math.max(watermark, output.changedAt);
	return watermark;
}

export function selectArtifactsUnseen(
	state: {
		artifactsByWorkspace: Record<string, WorkspaceArtifactsSnapshot>;
		artifactsSeenByWorkspace: Record<string, number>;
		artifactsShowIgnored: boolean;
	},
	workspaceId: string,
): boolean {
	const snapshot = state.artifactsByWorkspace[workspaceId];
	return (
		snapshot !== undefined &&
		artifactsWatermark(snapshot, state.artifactsShowIgnored) >
			(state.artifactsSeenByWorkspace[workspaceId] ?? 0)
	);
}

export function selectArtifactsTick(
	state: { artifactsTickByWorkspace: Record<string, number>; connectionGeneration: number },
	workspaceId: string,
): string {
	return `${state.connectionGeneration}:${state.artifactsTickByWorkspace[workspaceId] ?? 0}`;
}

export function selectWorkspaceTick(
	state: { fsChangesByWorkspace: Record<string, { tick: number }> },
	workspaceId: string,
): number {
	return state.fsChangesByWorkspace[workspaceId]?.tick ?? 0;
}

export function fsChangedPaths(change: {
	paths: readonly string[];
	truncated: boolean;
}): readonly string[] | null {
	return change.truncated || change.paths.length === 0 ? null : change.paths;
}

interface FileChangeState {
	connectionGeneration: number;
	fsChangesByWorkspace: Record<string, { paths: readonly string[]; truncated: boolean }>;
}

export function selectFileChangeSince(
	state: FileChangeState,
	previous: FileChangeState,
	workspaceId: string,
): readonly string[] | null | undefined {
	if (state.connectionGeneration !== previous.connectionGeneration) return null;
	const change = state.fsChangesByWorkspace[workspaceId];
	if (!change || change === previous.fsChangesByWorkspace[workspaceId]) return undefined;
	return fsChangedPaths(change);
}

export function selectCurrentRouteChatTarget(state: {
	routeChatTarget: RouteChatTarget | null;
	activeWorkspaceId: string | null;
	navTickByWorkspace: Record<string, number>;
}): RouteChatTarget | null {
	const target = state.routeChatTarget;
	if (!target || state.activeWorkspaceId !== target.workspaceId) return null;
	return selectWorkspaceNavTick(state, target.workspaceId) === target.navTick ? target : null;
}

interface NavigationState {
	activeWorkspaceId: string | null;
	selectedProjectId: string | null;
	navTickByWorkspace: Record<string, number>;
}

/** A change of the active workspace, the selected project or a counted tab switch: it overtakes a pending navigation. */
export function isNavigationChange(state: NavigationState, previous: NavigationState): boolean {
	return (
		state.activeWorkspaceId !== previous.activeWorkspaceId ||
		state.selectedProjectId !== previous.selectedProjectId ||
		state.navTickByWorkspace !== previous.navTickByWorkspace
	);
}

export function selectWorkspaceNavTick(
	state: { navTickByWorkspace: Record<string, number> },
	workspaceId: string,
): number {
	return state.navTickByWorkspace[workspaceId] ?? 0;
}

interface SkillsStaleState {
	skillChangeTickByWorkspace: Record<string, number>;
	skillsSyncedTickBySession: Record<string, number>;
}

export function selectSkillsStale(
	state: SkillsStaleState,
	workspaceId: string,
	sessionId: string,
): boolean {
	return (
		(state.skillChangeTickByWorkspace[workspaceId] ?? 0) >
		(state.skillsSyncedTickBySession[sessionId] ?? 0)
	);
}

/** Whether to ask this connection to reload the chat's skills: they changed on disk, and it may reload them. */
export function selectOffersSkillsReload(
	state: SkillsStaleState & Parameters<typeof selectAllows>[0],
	workspaceId: string,
	sessionId: string,
): boolean {
	return (
		selectSkillsStale(state, workspaceId, sessionId) &&
		selectAllows(state, "session.reloadResources", { workspaceId, sessionId })
	);
}

export interface TerminalState {
	activeWorkspaceId: string | null;
	terminalsByWorkspace: Record<string, TerminalTab[]>;
	activeTerminalByWorkspace: Record<string, string | null>;
}

const NO_TERMINALS: TerminalTab[] = [];

export function selectWorkspaceTerminals(state: TerminalState): TerminalTab[] {
	if (!state.activeWorkspaceId) return NO_TERMINALS;
	return state.terminalsByWorkspace[state.activeWorkspaceId] ?? NO_TERMINALS;
}

export function selectActiveTerminalId(state: TerminalState): string | null {
	if (!state.activeWorkspaceId) return null;
	return state.activeTerminalByWorkspace[state.activeWorkspaceId] ?? null;
}

export function selectReviewDraftCount(
	state: { reviewsByWorkspace: Record<string, { comments: { status: string }[] }> },
	workspaceId: string | null,
): number {
	if (!workspaceId) return 0;
	const snapshot = state.reviewsByWorkspace[workspaceId];
	return snapshot ? snapshot.comments.filter((c) => c.status === "draft").length : 0;
}

export function selectAgentReviewCommentCount(
	state: {
		reviewsByWorkspace: Record<string, { comments: { status: string; author?: string }[] }>;
	},
	workspaceId: string | null,
): number {
	if (!workspaceId) return 0;
	const snapshot = state.reviewsByWorkspace[workspaceId];
	if (!snapshot) return 0;
	return snapshot.comments.filter(
		(c) => c.author === "agent" && c.status !== "resolved" && c.status !== "dismissed",
	).length;
}

export type ModelRef = Pick<WireModel, "provider" | "id">;

export function selectPickerModels(
	models: readonly WireModel[],
	hidden: readonly ModelRef[],
	keep: readonly (ModelRef | null | undefined)[],
): WireModel[] {
	return models.filter(
		(model) =>
			!hidden.some((h) => sameModel(h, model)) || keep.some((kept) => sameModel(kept, model)),
	);
}
