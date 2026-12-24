import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type {
	Ack,
	OpenBranchReview,
	Project,
	ReviewComment,
	ReviewFixDetails,
	ReviewSendResult,
	SettledRemovalResult,
	TemplateReadLocation,
	ThinkingLevel,
	WireModel,
	Workspace,
	WsMethodName,
	WsParams,
	WsResult,
} from "@thinkrail/contracts";
import {
	BRANCH_STATUS_PROTOCOL_VERSION,
	isControlMessage,
	isSpeechModel,
	PR_COMPARE_BODY_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	AccessDeniedError,
	type AccessResource,
	canReach,
	hasHostAccess,
	type Principal,
} from "../access";
import {
	abortSession,
	acknowledgeCompletion,
	admissionContextFor,
	applyPiResourceTrust,
	cancelMcpProbe,
	clampThinkingForModel,
	clearQueueSession,
	compactSession,
	deleteSession,
	disableAnthropicExtraUsageWarning,
	disableSessionServerFallback,
	ensureSessionAttached,
	followUpSession,
	type GuestDriver,
	getContextBreakdown,
	getResourceHistoryPage,
	getSessionCommands,
	getSessionMessages,
	getSessionResources,
	getSessionStats,
	getSessionWorkspaceId,
	hasActivelyWorkingSession,
	hasBusySession,
	hasPendingInputSession,
	hasSession,
	isHostLoadedPath,
	isHostResourceId,
	isMcpLoginId,
	isPiSessionId,
	isSessionStateInitialized,
	listAvailableModels,
	listCustomEndpoints,
	listModelContextSettings,
	listProjectAliasSkillNames,
	listSessionStates,
	listSessions,
	listSkillCatalog,
	listSkillCommands,
	listSubagentCatalog,
	markWorkspaceRead,
	markWorkspaceUnread,
	noteDialogAnswer,
	notifyExtUi,
	nudgeSession,
	PROJECT_SKILL_ROOTS,
	pendingExtUiRequest,
	probeCustomEndpoint,
	projectTrustSummary,
	promptSession,
	readBackgroundCommandOutput,
	readCacheWarmingSetting,
	readChildTranscript,
	refreshAvailableModels,
	refreshSubagentConcurrency,
	refreshSubagentTools,
	reloadSessionResources,
	removeCustomEndpoint,
	removeQueuedSession,
	removeSession,
	removeWorkspaceSessions,
	renameSession,
	replyMcpProbe,
	resolveExtUi,
	respondToTool,
	type StageInput,
	saveCustomEndpoint,
	sendReviewFixToSession,
	sessionStateRecordOf,
	setModelContextWindow,
	setSessionModel,
	setSessionThinkingLevel,
	steerSession,
	stopAllSubagents,
	stopBackgroundCommand,
	stopSubagent,
	type TurnSender,
	withGuests,
	writeCacheWarmingMode,
} from "../agent";
import {
	type AdditionalAnalyticsCapture,
	captureSurveyResponse,
	type ErrorReport,
	reportClientError,
	type SendMode,
	track,
} from "../analytics";
import {
	discardArtifact,
	listArtifacts,
	prepareArtifactsDestination,
	removeWorkspaceArtifacts,
	restoreArtifact,
	withUserRemoval,
} from "../artifacts";
import { suggestPrDescription } from "../assist";
import {
	cancelLogin,
	connectJbcentral,
	detectAccounts,
	disconnectJbcentral,
	getJbcentralQuota,
	getProviderStatus,
	jbcentralLogin,
	logoutProvider,
	resolveLogin,
	startLogin,
	startProxyJbcentral,
	updateJbcentral,
} from "../auth";
import {
	getPullRequest,
	listPullRequestAuthors,
	listPullRequests,
	providerFromRemoteUrl,
	pullRequestSizes,
} from "../branch-review";
import { forgetWorkspaceChanges, revertChange, undoChange } from "../changes";
import { selectDirectory } from "../dialog";
import {
	listAvailableEditors,
	openEditor,
	openWithDefaultApp,
	revealInFileManager,
	revealItemInFileManager,
} from "../editors";
import { hostEnvironmentStatus, updateHostEnvironment } from "../environment";
import { createExtensionQueries, listExtensionCatalog } from "../extensions";
import {
	completeSurvey,
	confirmInAppSurvey,
	currentInAppSurvey,
	localizeSurvey,
	parseSurveySubmission,
	recordAcceptedMessage,
	refreshInAppSurvey,
	respondToInvitation,
	surveyIsCompleted,
	surveyResponse,
} from "../feedback";
import { fontsDir, listInstalledFonts, readUserFonts } from "../fonts";
import {
	copyWorktreeEntry,
	deleteWorktreeEntry,
	moveWorktreeEntry,
	readDir,
	readFile,
	renameWorktreeEntry,
	resolveWorktreeEntry,
	resolveWorktreeFile,
} from "../fs";
import {
	commitsAheadOf,
	countPushDivergence,
	countPushTargetDivergence,
	gitDiffFile,
	gitStatus,
	ignoredPaths,
	listBranches,
	listCommits,
	originUrls,
	type PushTargetStatus,
	prefetchBranch,
	remoteRefOidAsync,
} from "../git";
import { githubAuthStatus, githubRefresh } from "../github";
import { clampLimit, getHistoryIndex } from "../history";
import { localesDir, readLocalLocales } from "../locales";
import { logger } from "../log";
import {
	deleteRemoteBranch,
	mergePr,
	onBaseBranch,
	openPr,
	prDraftInput,
	previewPr,
	pushBranch,
	readyPr,
	reopenPr,
} from "../pr";
import {
	acknowledgeProjectSkills,
	cancelProjectClone,
	closeProject,
	createProject,
	initProject,
	inspectCloneDestination,
	inspectProjectPath,
	listProjects,
	moveProject,
	openProject,
	renameProject,
	setProjectGroupEnabled,
	setProjectSkillEnabled,
	setProjectTrust,
	startProjectClone,
} from "../projects";
import {
	addComment,
	buildReviewFixDetails,
	buildSendPackage,
	clearReview,
	commentGuests,
	deleteComment,
	fileReviewSession,
	getReviewSnapshot,
	markCommentsSent,
	markFileDone,
	REVIEW_LEVEL_KEY,
	removeWorkspaceReviews,
	reviewSessionKey,
	rollbackSend,
	sendableComments,
	updateComment,
} from "../reviews";
import { getConfig, noteRecentModel, setSubagentEnabled, updateConfig } from "../settings";
import { evictSpecIndex, evictSpecRoot, projectHasSpecs, specGraph } from "../spec";
import { cancelSpeechInstall, installSpeech, removeSpeech } from "../speech";
import {
	deleteTemplate,
	getTemplate,
	listTemplates,
	PROJECT_TEMPLATE_ROOT,
	saveTemplate,
	templateDirs,
} from "../templates";
import {
	attachTerminal,
	closeTerminalTab,
	closeWorkspaceTerminals,
	listTerminals,
	reserveTerminal,
	resizeTerminal,
	writeTerminal,
} from "../terminal";
import { readUserThemes, themesDir } from "../themes";
import {
	addTodo,
	approveTodoReview,
	countOpenTodos,
	generateTodoSummary,
	listTodos,
	removeSessionTodoWindows,
	removeTodo,
	requestTodoFix,
	rollbackTodoFix,
	settleChangeArtifacts,
	type TodoReviewRecord,
	updateTodo,
} from "../todos";
import { forgetWorkspaceTurns, listTurns } from "../turns";
import { ensureWatch, notifyWorkspacePathsChanged, stopWatch } from "../watch";
import {
	assertNotChatsContainer,
	assertNotChatWorkspace,
	assertWorkspaceAcceptsInput,
	awaitWorkspaceCreation,
	type CreationHandoff,
	checkWorkspaceRemoval,
	clearWorkspaceSettledOverride,
	createWorkspace,
	dismissWorkspaceCreation,
	forgetWorkspace,
	getWorkspace,
	isChatsContainer,
	isChatsContainerId,
	isChatWorkspace,
	isChatWorkspaceId,
	listAllWorkspaceRecords,
	listExistingWorktrees,
	listWorkspaceCreations,
	listWorkspaceRecords,
	listWorkspaces,
	observedWorkspaceActivity,
	openExistingWorktree,
	previewRefPaths,
	reclaimWorktree,
	recordWorkspaceActivity,
	renameWorkspace,
	resolveWorkspacePath,
	retryWorkspaceCreation,
	settleWorkspace,
	setWorkspaceDiffBase,
	setWorkspaceReview,
	setWorkspaceSkillOverride,
	setWorkspaceSubagentMaxConcurrent,
	setWorkspaceSubagentsOverride,
	stageWorktreeRemoval,
	startWorkspaceCreation,
	unsettleWorkspace,
	workspaceDiffStats,
} from "../workspaces";
import {
	notePlacement,
	reads,
	readsHost,
	recordFor,
	resourceLocator,
	sees,
	senderOf,
	stateFor,
	workspaceFor,
} from "./accessGate";
import { accessWire, authorOf } from "./accessWire";
import { ackSend } from "./ackSend";
import { copyLocalAttachment } from "./attachments";
import { sessionProviderAnalytics } from "./authAnalytics";
import { startChatSession } from "./chatSession";
import {
	assertChatOpen,
	assertSessionDeletable,
	createChat,
	deleteChat,
	historyHiddenCwd,
	inspectChat,
	recoverChatSession,
	seesChats,
} from "./chats";
import { continuationStatus, startContinuation } from "./continuations";
import { extensionHostServices } from "./extensionHost";
import {
	extensionsBrowse,
	extensionsCheckUpdates,
	extensionsRemove,
	extensionsUpdate,
} from "./extensions";
import { nudgeBaseRefWorkspaces } from "./fsNudge";
import { assertHistoryScope, buildHistoryScope } from "./historyScope";
import { provisionInitialTerminal } from "./initialTerminal";
import { dropLogin, recordLoginStart } from "./loginAnalytics";
import {
	mcpAdd,
	mcpApprove,
	mcpList,
	mcpLogin,
	mcpLogout,
	mcpReadLog,
	mcpReadOutput,
	mcpReconnect,
	mcpRemove,
	mcpRevokeToolGrant,
	mcpSetProjectOverride,
	mcpSetSessionOverride,
	mcpSetUserServer,
	mcpShareWithRepo,
	mcpTestConnection,
	mcpUpdate,
} from "./mcp";
import { resolveNewChatModel } from "./newChatModel";
import {
	packagesCheckUpdates,
	packagesInstall,
	packagesList,
	packagesRemove,
	packagesReveal,
	packagesSetResourceEnabled,
	packagesUpdate,
} from "./packages";
import { planReviewRunning } from "./planReviewQueue";
import { clientViewWire } from "./presence";
import {
	additionalCapture,
	captureAdditional,
	captureReviewCommentAdded,
	captureReviewCommentResolved,
	captureReviewCommentsSent,
	centralConnectOutcome,
	directoryPickOutcome,
	observePrAction,
	observeSetupAction,
	observeSetupRead,
	providerAvailability,
} from "./productAnalytics";
import { pushWire } from "./push";
import {
	appendRuleFor,
	authoringTargetsFor,
	checkRepeat,
	createSkillFor,
	reloadAfterSave,
	reportRepeatHint,
} from "./repeatHint";
import { startPlanReview } from "./requestReview";
import { withChangeLock, withReviewLock } from "./reviewLock";
import { runObservation } from "./runAnalytics";
import { hostSearch, publishSearchText } from "./search";
import { trailingSingleFlight } from "./sessionStateList";
import {
	checkSettledRemoval,
	findWorkspaceReviewOutcome,
	reviewOpen,
	scheduleLifecyclePass,
	stampTerminalActivity,
} from "./settledLifecycle";
import { taskObservation } from "./taskAnalytics";
import { resolveTerminalPaths } from "./terminalPaths";
import {
	claimItemFix,
	clearChangesRequestedIfResolved,
	isItemUnderActiveReview,
	itemFixFindings,
	markClientStale,
	releaseItemFix,
	reviewDeliveryFailure,
} from "./todoReview";

const log = logger("host");

const extensionQueries = createExtensionQueries({
	isDisabled: (name) => getConfig().disabledExtensions.includes(name),
	services: extensionHostServices,
});

/** After a switch or registry change: stops and drops disabled, replaced and removed query tables. */
export function releaseDisabledExtensionQueries(): void {
	extensionQueries.releaseDisabled();
}

export interface RequestContext {
	clientKey: string;
	/** The socket's advertised protocol; absent for in-process callers, who speak the current one. */
	protocolVersion?: number;
	/** Who the socket acts as; absent for in-process callers. */
	principal?: Principal;
	runHostUpdate?: () => void;
}

type WsHandler<M extends WsMethodName> = (
	params: WsParams<M>,
	ctx: RequestContext,
) => WsResult<M> | Promise<WsResult<M>>;

type WsHandlers = { [M in WsMethodName]: WsHandler<M> };

async function archiveTeardown(ws: Workspace, reclaim: boolean): Promise<void> {
	try {
		await removeWorkspaceSessions(ws.id, ws.worktreePath);
		await settleChangeArtifacts(ws.id);
		if (reclaim) await reclaimWorktree(ws);
	} catch {
		log.warn(`workspace archive teardown failed for ${ws.id}`);
	}
}

function archiveWorkspace(id: string, reclaim = true): void {
	const ws = forgetWorkspace(id);
	if (!ws) return;
	evictSpecIndex(ws.id);
	evictSpecRoot(ws.worktreePath);
	removeWorkspaceReviews(ws.id);
	forgetWorkspaceChanges(ws.id);
	forgetWorkspaceTurns(ws.id);
	removeWorkspaceArtifacts(ws.id);
	stopWatch(ws.id);
	closeWorkspaceTerminals(ws.id);
	void archiveTeardown(ws, reclaim);
}

function removeSettledWorkspace(
	id: string,
	seenActiveAt: number | undefined,
): Promise<SettledRemovalResult> {
	const known = Math.max(seenActiveAt ?? 0, observedWorkspaceActivity(id) ?? 0);
	return withChangeLock(id, async (): Promise<SettledRemovalResult> => {
		const current = () => listAllWorkspaceRecords().find((workspace) => workspace.id === id);
		const ws = current();
		if (!ws) return { removed: true };
		if (ws.kind === "default" || isChatWorkspace(ws)) return { removed: false, reason: "unsafe" };
		const changed = (record: Workspace, seen = known) =>
			record.settledOverride === "active" || (record.lastActiveAt ?? 0) > seen;
		if (changed(ws, seenActiveAt ?? 0)) return { removed: false, reason: "changed" };
		if (hasBusySession(id)) return { removed: false, reason: "running" };
		try {
			if (await hasPendingInputSession(sessionStateWorkspace(ws))) {
				return { removed: false, reason: "running" };
			}
		} catch (error) {
			log.warn(`could not verify pending input before removing workspace ${id}`, error);
			return { removed: false, reason: "unsafe" };
		}
		const review = await findWorkspaceReviewOutcome(ws, { fresh: true });
		const open = reviewOpen(review);
		if (open === null) return { removed: false, reason: "unsafe" };
		setWorkspaceReview(id, review.value, ws.branch);
		if (open) return { removed: false, reason: "changed" };
		await settleChangeArtifacts(id);
		const [check] = await checkWorkspaceRemoval([id]);
		if (check?.dirty !== 0 || check.unpushed !== 0 || check.movable !== true) {
			return { removed: false, reason: "unsafe" };
		}
		const latest = current();
		if (!latest) return { removed: true };
		if (latest.branch !== ws.branch || changed(latest))
			return { removed: false, reason: "changed" };
		if (hasBusySession(id)) return { removed: false, reason: "running" };
		const staged = await stageWorktreeRemoval(latest);
		if (!staged) return { removed: false, reason: "unsafe" };
		const after = current();
		const busy = hasBusySession(id);
		if (after && (busy || changed(after))) {
			if (!(await staged.restore())) {
				log.warn(`worktree was not restored after a cancelled removal of ${id}`);
			}
			return { removed: false, reason: busy ? "running" : "changed" };
		}
		if (!(await staged.discard())) {
			if (!(await staged.restore())) {
				log.warn(`worktree was not restored after a refused removal of ${id}`);
			}
			return { removed: false, reason: "unsafe" };
		}
		archiveWorkspace(id, false);
		return { removed: true };
	});
}

async function sendUserMessage(
	mode: SendMode,
	sessionId: string,
	text: string,
	clientKey: string,
	operation: (stage: StageInput) => Promise<void>,
): Promise<{ ok: true }> {
	const workspaceId = getSessionWorkspaceId(sessionId);
	if (workspaceId !== undefined) assertWorkspaceAcceptsInput(workspaceId);
	const control = isControlMessage(text);
	const provider = control ? undefined : sessionProviderAnalytics(sessionId);
	await ackSend(runObservation.send(sessionId, control ? "internal" : "user", operation));
	if (provider) {
		track({
			name: "message_sent",
			params: { mode, provider: provider.provider, auth_method: provider.auth_method },
		});
		recordAcceptedMessage(clientKey);
	}
	return { ok: true };
}

const creationClients = new Map<string, string>();

export const workspaceCreationHandoff: CreationHandoff = async (
	workspace,
	kickoff,
	origin,
	sender,
) => {
	const clientKey = creationClients.get(workspace.id) ?? "";
	creationClients.delete(workspace.id);
	provisionInitialTerminal(workspace);
	if (!kickoff) return {};
	await ensureWatch(workspace.id, { prewarm: false });
	const internal = origin === "agent";
	const chat = await startChatSession(
		workspace,
		{
			...(kickoff.model ? { model: kickoff.model } : {}),
			...(kickoff.thinkingLevel ? { thinkingLevel: kickoff.thinkingLevel } : {}),
		},
		{ pick: !internal },
	);
	const { sessionId } = chat;
	if (!kickoff.text && !kickoff.images?.length) return chat;
	let preflighted: () => void = () => {};
	const preflight = new Promise<void>((resolve) => {
		preflighted = resolve;
	});
	const send = (stage: StageInput) =>
		promptSession(sessionId, sender, kickoff.text, kickoff.images, {
			onPreflight: preflighted,
			stage,
		});
	const sent = internal
		? ackSend(runObservation.send(sessionId, "internal", send))
		: sendUserMessage("prompt", sessionId, kickoff.text, clientKey, send);
	sent.catch(() => {});
	try {
		await Promise.race([preflight, sent]);
		return chat;
	} catch (err) {
		return { ...chat, kickoffError: err instanceof Error ? err.message : String(err) };
	}
};

function revealDataFolder(dir: string) {
	mkdirSync(dir, { recursive: true });
	revealInFileManager(dir);
	return { ok: true } as const;
}

const REF_PREVIEW_ROOTS = [...PROJECT_SKILL_ROOTS, PROJECT_TEMPLATE_ROOT];

function knownProject(projectId: string): Project {
	const project = listProjects().find((candidate) => candidate.id === projectId);
	if (!project) throw new Error(`Unknown project: ${projectId}`);
	return project;
}

async function projectPreviewCwd(project: Project, baseRef: string | undefined): Promise<string> {
	const ref = baseRef?.trim();
	if (!ref) return project.path;
	return (await previewRefPaths(project, ref, REF_PREVIEW_ROOTS)) ?? project.path;
}

async function resolveTemplateReadDirs(params: TemplateReadLocation) {
	const { workspaceId, projectId } = params;
	if (workspaceId !== undefined && projectId !== undefined) {
		throw new Error("Template reads accept either workspaceId or projectId, not both");
	}
	if (workspaceId !== undefined) return templateDirs(getWorkspace(workspaceId).worktreePath);
	if (projectId === undefined) return templateDirs();
	return templateDirs(await projectPreviewCwd(knownProject(projectId), params.baseRef));
}

/** A chat without a project has no project to save into: its folder is private and trashed with it. */
function authoringCwd(
	location: { workspaceId?: string; projectId?: string },
	saving = false,
): { cwd?: string } {
	if (location.workspaceId !== undefined && location.projectId !== undefined) {
		throw new Error("Pass either workspaceId or projectId, not both");
	}
	if (location.workspaceId !== undefined) {
		const workspace = getWorkspace(location.workspaceId);
		return saving && isChatWorkspace(workspace) ? {} : { cwd: workspace.worktreePath };
	}
	if (location.projectId !== undefined) return { cwd: knownProject(location.projectId).path };
	return {};
}

function fireReviewPrompt(
	workspaceId: string,
	comments: readonly ReviewComment[],
	sessionId: string,
	sender: TurnSender,
	pkg: string,
	capture: AdditionalAnalyticsCapture | null,
	send: typeof followUpSession = promptSession,
): void {
	const ids = comments.map((c) => c.id);
	let accepted = false;
	const rollback = reviewDeliveryFailure((err) => {
		if (accepted) return;
		rollbackSend(workspaceId, ids, sessionId);
		notifyExtUi(
			sessionId,
			`Review send failed: ${err instanceof Error ? err.message : String(err)}`,
			"error",
		);
	});
	void runObservation
		.send(sessionId, "internal", (stage) =>
			send(sessionId, withGuests(sender, commentGuests(comments)), pkg, undefined, {
				stage,
				onPreflightFailure: rollback,
				onPreflight: () => {
					accepted = true;
					captureReviewCommentsSent(capture, comments);
				},
			}),
		)
		.catch(rollback);
}

function fireTodoFixPrompt(
	p: { workspaceId: string; sessionId: string; id: string },
	sender: TurnSender,
	pkg: string,
	details: ReviewFixDetails,
	previous: TodoReviewRecord | undefined,
	requested: TodoReviewRecord,
	findings: readonly ReviewComment[],
	capture: AdditionalAnalyticsCapture | null,
): void {
	const findingIds = findings.map((c) => c.id);
	const rollback = reviewDeliveryFailure((err) => {
		try {
			rollbackTodoFix(p, previous, requested);
		} finally {
			if (findingIds.length > 0) rollbackSend(p.workspaceId, findingIds, p.sessionId);
		}
		notifyExtUi(
			p.sessionId,
			`Fix request send failed: ${err instanceof Error ? err.message : String(err)}`,
			"error",
		);
	});
	void ackSend(
		runObservation.send(p.sessionId, "internal", (stage) =>
			sendReviewFixToSession(
				p.sessionId,
				withGuests(sender, commentGuests(findings)),
				pkg,
				details,
				{
					stage,
					onDropped: rollback,
					onDelivered: () => captureReviewCommentsSent(capture, findings),
				},
			),
		),
	)
		.then(() => {
			captureAdditional(capture, {
				name: "review_decided",
				params: { actor: "user", verdict: "changes_requested" },
			});
		}, rollback)
		.catch((err) => {
			log.warn("todo fix acknowledgement failed", err);
		})
		.finally(() => releaseItemFix(p.sessionId, p.id));
}

function reviewSendGroups(
	comments: ReviewComment[],
	sessionId: string | undefined,
): ReviewComment[][] {
	if (comments.length === 0) return [];
	if (sessionId) return [comments];
	const groups = new Map<string, ReviewComment[]>();
	for (const comment of comments) {
		const key = reviewSessionKey(comment);
		groups.set(key, [...(groups.get(key) ?? []), comment]);
	}
	return [...groups.values()];
}

async function sendToFileChat(
	workspaceId: string,
	comments: ReviewComment[],
	opts: { model?: WireModel; thinkingLevel?: ThinkingLevel; sessionId?: string },
	principal: Principal | undefined,
	capture: AdditionalAnalyticsCapture | null,
): Promise<ReviewSendResult> {
	const ids = comments.map((c) => c.id);
	const pkg = await buildSendPackage(workspaceId, comments);
	const ws = getWorkspace(workspaceId);
	const first = comments[0];
	const path = first ? reviewSessionKey(first) : REVIEW_LEVEL_KEY;
	const existing = opts.sessionId ?? (await fileReviewSession(workspaceId, path));
	if (existing && (await ensureSessionAttached(existing, workspaceId, ws.worktreePath))) {
		await markCommentsSent(workspaceId, ids, existing);
		const sender = messageSender(existing, principal);
		fireReviewPrompt(workspaceId, comments, existing, sender, pkg, capture, followUpSession);
		return {
			sessionId: existing,
			model: null,
			thinkingLevel: "medium",
			reused: true,
		};
	}
	if (existing) {
		log.warn(
			`review ${workspaceId}: linked chat ${existing} is no longer on disk — starting a new review chat`,
		);
	}
	const created = await startChatSession(ws, opts);
	await markCommentsSent(workspaceId, ids, created.sessionId);
	const sender = messageSender(created.sessionId, principal);
	fireReviewPrompt(workspaceId, comments, created.sessionId, sender, pkg, capture);
	return { ...created, reused: false };
}

function searchAudience({ principal, protocolVersion }: RequestContext) {
	const chats = seesChats(protocolVersion);
	if (readsHost(principal)) return { chats };
	return { chats, readsSession: (id: string) => reads(principal, { kind: "session", id }) };
}

const sharedSessionStateList = trailingSingleFlight(() =>
	listSessionStates(listAllWorkspaceRecords().map(sessionStateWorkspace)),
);

function sessionStateWorkspace(workspace: Workspace) {
	return { id: workspace.id, projectId: workspace.projectId, cwd: workspace.worktreePath };
}

function repositoryProject(projectId: string) {
	const project = listProjects().find((candidate) => candidate.id === projectId);
	if (!project) throw new Error(`Unknown project: ${projectId}`);
	assertNotChatsContainer(project);
	return project;
}

function repositoryWorkspace(workspaceId: string, action: string): Workspace {
	const workspace = getWorkspace(workspaceId);
	assertNotChatWorkspace(workspace, action);
	return workspace;
}

function resourceCwd(workspaceId: string): string {
	try {
		return getWorkspace(workspaceId).worktreePath;
	} catch {
		throw new CodedError("RESOURCE_UNAVAILABLE", "Session resources unavailable");
	}
}

function resourceParams<K extends string>(params: unknown, keys: K[]): Record<K, string> {
	if (!params || typeof params !== "object" || Array.isArray(params))
		throw new Error("Invalid resource ids");
	if (Object.keys(params).some((key) => !keys.some((allowed) => allowed === key)))
		throw new Error("Invalid resource ids");
	const result = {} as Record<K, string>;
	for (const key of keys) {
		const value: unknown = Reflect.get(params, key);
		const sessionId = key === "sessionId" || key === "parentSessionId" || key === "childSessionId";
		if (typeof value !== "string" || !(sessionId ? isPiSessionId(value) : isHostResourceId(value)))
			throw new Error("Invalid resource ids");
		result[key] = value;
	}
	return result;
}

function resourceHistoryParams(params: unknown): WsParams<"session.resourceHistory"> {
	if (!params || typeof params !== "object" || Array.isArray(params))
		throw new Error("Invalid resource history request");
	const { kind, before, limit, ...scope } = params as Record<string, unknown>;
	const { workspaceId, sessionId } = resourceParams(scope, ["workspaceId", "sessionId"]);
	if (kind !== "command" && kind !== "subagent") throw new Error("Invalid resource history kind");
	if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
		throw new Error("Invalid resource history limit");
	const request: WsParams<"session.resourceHistory"> = {
		workspaceId,
		sessionId,
		kind,
		...(limit === undefined ? {} : { limit }),
	};
	if (before === undefined) return request;
	if (!before || typeof before !== "object" || Array.isArray(before))
		throw new Error("Invalid resource history cursor");
	const { at, id, ...extra } = before as Record<string, unknown>;
	if (
		Object.keys(extra).length > 0 ||
		typeof at !== "number" ||
		!Number.isFinite(at) ||
		typeof id !== "string" ||
		!(kind === "subagent" ? isPiSessionId(id) : isHostResourceId(id))
	)
		throw new Error("Invalid resource history cursor");
	return { ...request, before: { at, id } };
}

async function deliverToolResponse(
	sessionId: string,
	toolCallId: string,
	response: unknown,
	principal: Principal | undefined,
): Promise<Ack> {
	if (!hasSession(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
	if (response === undefined) throw new Error("A tool response must carry a value");
	const sender = messageSender(sessionId, principal);
	await ackSend(respondToTool(sessionId, toolCallId, response, sender));
	return { ok: true };
}

/** Unread belongs to the host's owner: only a principal with a host write grant reads a chat or marks it. */
const keepsUnread = (principal: Principal | undefined): boolean =>
	principal === undefined || hasHostAccess(principal, "write");

/** Who sends this message: its author entry and whether the turn it drives needs the owner for commands. */
const messageSender = (sessionId: string, principal: Principal | undefined) =>
	senderOf(principal, { kind: "session", id: sessionId }, authorOf(principal));

/** The requester, when they may not run commands in the resource. */
function requestGuests(
	principal: Principal | undefined,
	resource: AccessResource,
): readonly GuestDriver[] {
	const sender = senderOf(principal, resource, authorOf(principal));
	return sender === "host" ? [] : sender.guests;
}

const copiedTo = (p: { sourcePath: string; destinationDirectory: string }): string =>
	join(p.destinationDirectory, basename(p.sourcePath));

/** Refuses a guest's change to the folders the host loads code from: it would run there without the owner. */
function refuseHostLoaded(
	principal: Principal | undefined,
	workspaceId: string,
	...paths: string[]
): void {
	if (
		!principal ||
		canReach(principal, "execute", { kind: "workspace", id: workspaceId }, resourceLocator)
	)
		return;
	const root = getWorkspace(workspaceId).worktreePath;
	if (paths.some((path) => isHostLoadedPath(path || ".", root))) throw new AccessDeniedError();
}

function invalidSurveyOnThrow<T>(build: () => T): T {
	try {
		return build();
	} catch {
		throw new CodedError("SURVEY_INVALID", "Invalid survey submission");
	}
}

const handlers: WsHandlers = {
	"access.state": accessWire.state,
	"access.invite": accessWire.invite,
	"access.cancelInvite": accessWire.cancelInvite,
	"access.approveJoin": accessWire.approveJoin,
	"access.denyJoin": accessWire.denyJoin,
	"access.renamePerson": accessWire.renamePerson,
	"access.renameDevice": accessWire.renameDevice,
	"access.setRole": accessWire.setRole,
	"access.revokeDevice": accessWire.revokeDevice,
	"access.removePerson": accessWire.removePerson,
	"access.rotateOwnerToken": accessWire.rotateOwnerToken,
	"access.viewToken": accessWire.viewToken,
	"access.tailscaleStatus": accessWire.tailscaleStatus,
	"access.setTailscale": accessWire.setTailscale,
	"access.relayLink": accessWire.relayLink,
	"access.relayUnlink": accessWire.relayUnlink,
	"access.relayUnpair": accessWire.relayUnpair,
	"access.revokeGrant": accessWire.revokeGrant,
	"presence.update": clientViewWire.presence,
	"client.subscribe": clientViewWire.subscribe,
	"push.vapidKey": pushWire.vapidKey,
	"push.subscribe": pushWire.subscribe,
	"push.unsubscribe": pushWire.unsubscribe,
	"push.test": pushWire.test,
	"push.openChat": pushWire.openChat,
	"project.open": (params) => observeSetupAction("project_open", () => openProject(params.path)),
	"project.inspect": (params) => inspectProjectPath(params.path),
	"project.init": (params) => observeSetupAction("project_init", () => initProject(params.path)),
	"project.create": (params) =>
		observeSetupAction("project_create", () =>
			createProject(params.parentPath, params.name, params.displayName),
		),
	"project.cloneDestination": (params) => ({
		path: inspectCloneDestination(params.parentPath, params.name),
	}),
	"project.clone": (params, ctx) => startProjectClone(params, ctx.clientKey),
	"project.cancelClone": (params, ctx) => {
		cancelProjectClone(params.operationId, ctx.clientKey);
		return { ok: true };
	},
	"project.list": (_params, ctx) =>
		observeSetupRead(
			() =>
				listProjects().filter(
					(project) =>
						(seesChats(ctx.protocolVersion) || !isChatsContainer(project)) &&
						sees(ctx.principal, { kind: "project", id: project.id }),
				),
			(projects) => ({
				project_present: projects.some((project) => !isChatsContainer(project)) ? "yes" : "no",
			}),
		),
	"project.hasSpecs": (params) => {
		const { projectId } = params;
		const project = listProjects().find((p) => p.id === projectId);
		return { hasSpecs: project ? projectHasSpecs(project.path) : false };
	},
	"project.close": (params) => {
		repositoryProject(params.id);
		closeProject(params.id);
		return { ok: true } as const;
	},
	"project.rename": (params) => {
		repositoryProject(params.id);
		return renameProject(params.id, params.name);
	},
	"project.move": (params) => {
		repositoryProject(params.id);
		repositoryProject(params.targetId);
		return moveProject(params.id, params.targetId, params.placement);
	},
	"project.setTrust": async (p) => {
		const project = repositoryProject(p.id);
		const acknowledged =
			p.trusted && project.trusted !== true
				? await listProjectAliasSkillNames(project.path)
				: undefined;
		const updated = setProjectTrust(p.id, p.trusted, acknowledged, {
			resources: p.resources === true,
		});
		const reloads = await applyPiResourceTrust(
			listWorkspaceRecords(p.id).map((workspace) => workspace.id),
		);
		const failed = Object.values(reloads).filter((disposition) => disposition === "failed").length;
		if (failed > 0) {
			throw new Error(
				`Trust was ${p.trusted ? "granted" : "revoked"}, but ${failed} open ${failed === 1 ? "chat" : "chats"} could not reload and still ${failed === 1 ? "runs" : "run"} with the previous trust — close or reload ${failed === 1 ? "it" : "them"}.`,
			);
		}
		return updated;
	},
	"workspace.create": (p) =>
		observeSetupAction("worktree_create", () => createWorkspace(p.projectId, p.name, p.baseRef)),
	"workspace.startCreate": (p, ctx) => {
		const creation = startWorkspaceCreation(p.projectId, {
			...(p.name ? { name: p.name } : {}),
			...(p.baseRef ? { baseRef: p.baseRef } : {}),
			...(p.kickoff
				? {
						kickoff: p.kickoff,
						sender: senderOf(
							ctx.principal,
							{ kind: "project", id: p.projectId },
							authorOf(ctx.principal),
						),
					}
				: {}),
		});
		creationClients.set(creation.id, ctx.clientKey);
		void observeSetupAction("worktree_create", () => awaitWorkspaceCreation(creation.id)).catch(
			() => {},
		);
		return creation;
	},
	"workspace.listCreations": () => listWorkspaceCreations(),
	"workspace.retryCreation": (p, ctx) => {
		const projectId = listWorkspaceCreations().find(({ id }) => id === p.id)?.projectId ?? "";
		const guests = requestGuests(ctx.principal, { kind: "project", id: projectId });
		const creation = retryWorkspaceCreation(p.id, guests);
		creationClients.set(creation.id, ctx.clientKey);
		return creation;
	},
	"workspace.dismissCreation": async (p) => {
		const dismissed = await dismissWorkspaceCreation(p.id);
		creationClients.delete(p.id);
		return dismissed;
	},
	"workspace.listExisting": (params) => {
		repositoryProject(params.projectId);
		return listExistingWorktrees(params.projectId);
	},
	"workspace.openExisting": async (p) => {
		return provisionInitialTerminal(
			await observeSetupAction("worktree_attach", () => openExistingWorktree(p.projectId, p.path)),
		);
	},
	"workspace.rename": (p) => {
		return renameWorkspace(p.id, p.name).workspace;
	},
	"workspace.resolvePath": async (p) => {
		const match = await resolveWorkspacePath(p.path);
		if (match) provisionInitialTerminal(getWorkspace(match.workspaceId));
		return match;
	},
	"workspace.list": async (p, ctx) => {
		if (!seesChats(ctx.protocolVersion) && isChatsContainerId(p.projectId)) return [];
		const rows = (
			await listWorkspaces(p.projectId, { includeDiffStats: p.includeDiffStats ?? true })
		)
			.filter((workspace) => sees(ctx.principal, { kind: "workspace", id: workspace.id }))
			.map((workspace) =>
				workspaceFor(ctx.principal, { ...workspace, ...provisionInitialTerminal(workspace) }),
			);
		void scheduleLifecyclePass(p.projectId).catch(() =>
			log.warn(`settled lifecycle pass failed for project ${p.projectId}`),
		);
		return rows;
	},
	"workspace.openReview": async (p, ctx) => {
		const ws = repositoryWorkspace(p.workspaceId, "reviewed");
		const fresh = shouldRefreshOpenReview(p.allowCached);
		const [outcome, divergence] = await Promise.all([
			findWorkspaceReviewOutcome(ws, { fresh }),
			// Only pay the network fetch on a fresh lookup (focus / explicit refresh), not a cached activation.
			countPushDivergence(ws.worktreePath, ws.branch, { fetch: fresh }),
		]);
		if (outcome.reliable) setWorkspaceReview(ws.id, outcome.value, ws.branch);
		const review = openReviewForClient(outcome.value, ctx.protocolVersion);
		if (!review) return review;
		const { details: _details, ...reference } = review;
		return {
			...reference,
			...(divergence && divergence.ahead > 0 ? { unpushedCommits: divergence.ahead } : {}),
			...(divergence && divergence.behind > 0 ? { behindCommits: divergence.behind } : {}),
		};
	},
	"workspace.branchStatus": async (p, ctx) => {
		const ws = repositoryWorkspace(p.workspaceId, "given a branch status");
		const fresh = shouldRefreshOpenReview(p.allowCached);
		const origin = await originUrls(ws.worktreePath);
		const splitPushUrl = origin.push !== origin.fetch ? origin.push : null;
		const [outcome, measured, aheadOfBase] = await Promise.all([
			findWorkspaceReviewOutcome(ws, { fresh }),
			(splitPushUrl
				? countPushTargetDivergence(ws.worktreePath, ws.branch, splitPushUrl)
				: countPushDivergence(ws.worktreePath, ws.branch, {
						fetch: fresh && p.skipFetch !== true,
					}).then(
						(divergence): PushTargetStatus =>
							divergence ? { published: true, ...divergence } : { published: false },
					)
			).catch(() => undefined),
			commitsAheadOf(ws.worktreePath, ws.baseBranch),
		]);
		if (outcome.reliable) setWorkspaceReview(ws.id, outcome.value, ws.branch);
		return {
			hasOrigin: origin.push !== null,
			provider: origin.push ? providerFromRemoteUrl(origin.push) : null,
			pushesElsewhere: splitPushUrl !== null,
			published:
				measured?.published ??
				(splitPushUrl
					? null
					: (await remoteRefOidAsync(ws.worktreePath, `origin/${ws.branch}`)) !== null),
			...(measured?.published && measured.ahead !== undefined && measured.behind !== undefined
				? { ahead: measured.ahead, behind: measured.behind }
				: {}),
			aheadOfBase,
			onBase: onBaseBranch(ws),
			review: openReviewForClient(outcome.value, ctx.protocolVersion),
		};
	},
	"workspace.push": async (p) => {
		repositoryWorkspace(p.workspaceId, "pushed");
		recordWorkspaceActivity(p.workspaceId);
		return pushBranch(p);
	},
	"workspace.deleteRemoteBranch": async (p) => {
		repositoryWorkspace(p.workspaceId, "pushed");
		recordWorkspaceActivity(p.workspaceId);
		await deleteRemoteBranch(p);
		return { ok: true } as const;
	},
	"workspace.settle": (params, ctx) => {
		const assertNotWorking = () => {
			if (hasActivelyWorkingSession(params.id)) throw new Error("Workspace has an active agent");
		};
		assertNotWorking();
		const initial = listAllWorkspaceRecords().find((row) => row.id === params.id);
		const seenActivity = Math.max(
			initial?.lastActiveAt ?? 0,
			observedWorkspaceActivity(params.id) ?? 0,
		);
		return withChangeLock(params.id, async () => {
			const current = getWorkspace(params.id);
			if (current.kind === "default") throw new Error("The Default workspace cannot be settled");
			assertNotChatWorkspace(current, "settled");
			const activityAdvanced = () => {
				const latest = listAllWorkspaceRecords().find((row) => row.id === params.id);
				return (
					!latest ||
					Math.max(latest.lastActiveAt ?? 0, observedWorkspaceActivity(params.id) ?? 0) >
						seenActivity
				);
			};
			assertNotWorking();
			if (activityAdvanced()) return current;
			let questions: Workspace["settledQuestions"];
			if (isSessionStateInitialized()) {
				const confirmed = await markWorkspaceRead(sessionStateWorkspace(current), {
					observedUnread: keepsUnread(ctx.principal) ? (params.observedUnread ?? {}) : {},
					observedQuestions: params.observedQuestions ?? {},
					shouldCommit: () => {
						assertNotWorking();
						return !activityAdvanced();
					},
				});
				if (confirmed === null) return getWorkspace(params.id);
				questions = confirmed;
			}
			assertNotWorking();
			if (activityAdvanced()) return getWorkspace(params.id);
			return settleWorkspace(params.id, questions);
		});
	},
	"workspace.unsettle": (params) =>
		withChangeLock(params.id, async () => unsettleWorkspace(params.id)),
	"workspace.markUnread": (params, ctx) =>
		withChangeLock(params.id, async () => {
			if (!keepsUnread(ctx.principal)) return { record: null };
			const workspace = getWorkspace(params.id);
			const record = await markWorkspaceUnread(sessionStateWorkspace(workspace));
			if (record) clearWorkspaceSettledOverride(params.id);
			return { record: record && recordFor(ctx.principal, record) };
		}),
	"workspace.markRead": async (params, ctx) => {
		if (!keepsUnread(ctx.principal)) return { records: [] };
		const records = await markWorkspaceRead(sessionStateWorkspace(getWorkspace(params.id)));
		return { records: records.map((record) => recordFor(ctx.principal, record)) };
	},
	"workspace.remove": (params) => {
		archiveWorkspace(params.id);
		return { ok: true } as const;
	},
	"workspace.removalCheck": (params) => checkSettledRemoval(params.ids),
	"workspace.removeSettled": (params) => removeSettledWorkspace(params.id, params.lastActiveAt),
	"workspace.diffStats": (params) => workspaceDiffStats(params.id),
	"chat.create": (params) => createChat(params),
	"chat.delete": async (params) => {
		await deleteChat(params.workspaceId);
		return { ok: true } as const;
	},
	"chat.inspect": (params) => inspectChat(params.workspaceId),
	"chat.continue": (params, ctx) =>
		startContinuation(params.workspaceId, params.projectId, (sessionId) =>
			messageSender(sessionId, ctx.principal),
		),
	"chat.continuationStatus": (params) => continuationStatus(params.operationId),
	"workspace.openIn": async (p) => {
		await openEditor(p.editor, getWorkspace(p.id).worktreePath);
		return { ok: true } as const;
	},
	"workspace.reveal": (params) => {
		revealInFileManager(getWorkspace(params.id).worktreePath);
		return { ok: true } as const;
	},
	"editor.list": () => listAvailableEditors(),
	"git.listBranches": (params) => {
		repositoryProject(params.projectId);
		return listBranches(params.projectId);
	},
	"git.prefetch": async (p) => {
		repositoryProject(p.projectId);
		const { ok, moved } = await prefetchBranch(p.projectId, p.ref);
		if (moved) nudgeBaseRefWorkspaces(p.projectId, p.ref);
		return { ok };
	},
	"pr.list": (params) =>
		listPullRequests(repositoryProject(params.projectId).path, {
			filter: params.filter,
			...(params.query ? { query: params.query } : {}),
			...(params.cursor ? { cursor: params.cursor } : {}),
		}),
	"pr.get": (params) => getPullRequest(repositoryProject(params.projectId).path, params.number),
	"pr.authors": (params) =>
		listPullRequestAuthors(repositoryProject(params.projectId).path, params.cursor),
	"pr.sizes": (params) =>
		pullRequestSizes(
			repositoryProject(params.projectId).path,
			Array.isArray(params.numbers) ? params.numbers : [],
		),
	"github.authStatus": () => githubAuthStatus(),
	"github.refresh": () => githubRefresh(),
	"pr.preview": (params, ctx) =>
		previewPr(
			params.sessionId && !params.source && !supportsBranchStatus(ctx.protocolVersion)
				? { ...params, source: "plan" }
				: params,
		),
	"pr.generate": async (params) => ({
		body: await suggestPrDescription(await prDraftInput(params)),
	}),
	"pr.ready": async (p) => {
		recordWorkspaceActivity(p.workspaceId);
		await readyPr(p);
		return { ok: true } as const;
	},
	"pr.merge": (p) => {
		recordWorkspaceActivity(p.workspaceId);
		return mergePr(p);
	},
	"pr.reopen": async (p) => {
		recordWorkspaceActivity(p.workspaceId);
		await reopenPr(p);
		return { ok: true } as const;
	},
	"pr.open": async (p, ctx) => {
		recordWorkspaceActivity(p.workspaceId);
		const { branch, ...result } = await observePrAction(async () => {
			const opened = await openPr(p);
			if (
				opened.action === "compare" &&
				opened.omittedBody !== undefined &&
				ctx.protocolVersion !== undefined &&
				ctx.protocolVersion < PR_COMPARE_BODY_PROTOCOL_VERSION
			) {
				throw new Error(
					"Your branch was pushed, but the review page was not opened: the description is too long for the link and this client cannot show it separately. Copy or save your description before reloading ThinkRail, then try again.",
				);
			}
			return opened;
		}, p.source ?? "other");
		if (result.review) {
			setWorkspaceReview(
				p.workspaceId,
				{
					...result.review,
					state: "open",
					...(result.url ? { url: result.url } : {}),
				},
				branch,
			);
		}
		return result;
	},
	"dialog.selectDirectory": () =>
		observeSetupAction("directory_pick", selectDirectory, directoryPickOutcome),
	"fs.readDir": async (p) => {
		void ensureWatch(p.workspaceId);
		const nodes = readDir(p.workspaceId, p.path);
		const workspace = getWorkspace(p.workspaceId);
		if (isChatWorkspace(workspace)) return nodes;
		const ignored = await ignoredPaths(
			workspace.worktreePath,
			nodes.map((node) => node.path),
		);
		return ignored.size === 0
			? nodes
			: nodes.map((node) => (ignored.has(node.path) ? { ...node, gitignored: true } : node));
	},
	"fs.readFile": (p) => {
		void ensureWatch(p.workspaceId);
		return readFile(
			p.workspaceId,
			p.path,
			p.maxBytes === undefined ? {} : { maxBytes: p.maxBytes },
		);
	},
	"fs.copy": (p, ctx) => {
		refuseHostLoaded(ctx.principal, p.destinationWorkspaceId, copiedTo(p));
		void ensureWatch(p.destinationWorkspaceId);
		return withChangeLock(p.destinationWorkspaceId, async () => {
			prepareArtifactsDestination(p.destinationWorkspaceId, p.destinationDirectory);
			const { path, written } = await copyWorktreeEntry(p);
			notifyWorkspacePathsChanged(p.destinationWorkspaceId, written);
			return { path };
		});
	},
	"fs.delete": (p, ctx) => {
		refuseHostLoaded(ctx.principal, p.workspaceId, p.path);
		void ensureWatch(p.workspaceId);
		return withChangeLock(p.workspaceId, async () => {
			const { path, directory } = await withUserRemoval(p.workspaceId, p.path, () =>
				deleteWorktreeEntry(p.workspaceId, p.path),
			);
			notifyWorkspacePathsChanged(p.workspaceId, [path], { subtrees: directory });
			return { ok: true } as const;
		});
	},
	"fs.rename": (p, ctx) => {
		refuseHostLoaded(ctx.principal, p.workspaceId, p.path, join(dirname(p.path), p.name));
		void ensureWatch(p.workspaceId);
		return withChangeLock(p.workspaceId, async () => {
			const moved = await withUserRemoval(p.workspaceId, p.path, async () =>
				renameWorktreeEntry(p.workspaceId, p.path, p.name),
			);
			notifyWorkspacePathsChanged(p.workspaceId, [moved.from, ...moved.written], {
				subtrees: moved.directory,
			});
			return { path: moved.path };
		});
	},
	"fs.move": (p, ctx) => {
		refuseHostLoaded(ctx.principal, p.sourceWorkspaceId, p.sourcePath);
		refuseHostLoaded(ctx.principal, p.destinationWorkspaceId, copiedTo(p));
		void ensureWatch(p.sourceWorkspaceId);
		void ensureWatch(p.destinationWorkspaceId);
		const [first, second] =
			p.sourceWorkspaceId < p.destinationWorkspaceId
				? [p.sourceWorkspaceId, p.destinationWorkspaceId]
				: [p.destinationWorkspaceId, p.sourceWorkspaceId];
		const locked = <T>(operation: () => Promise<T>) =>
			first === second
				? withChangeLock(first, operation)
				: withChangeLock(first, () => withChangeLock(second, operation));
		return locked(async () => {
			prepareArtifactsDestination(p.destinationWorkspaceId, p.destinationDirectory);
			const moved = await withUserRemoval(p.sourceWorkspaceId, p.sourcePath, async () =>
				moveWorktreeEntry(p),
			);
			notifyWorkspacePathsChanged(p.sourceWorkspaceId, [moved.from], {
				subtrees: moved.directory,
			});
			notifyWorkspacePathsChanged(p.destinationWorkspaceId, moved.written);
			return { path: moved.path };
		});
	},
	"fs.reveal": (p) => {
		revealItemInFileManager(resolveWorktreeEntry(p.workspaceId, p.path).abs);
		return { ok: true };
	},
	"fs.openExternally": (p) => {
		openWithDefaultApp(resolveWorktreeFile(p.workspaceId, p.path));
		return { ok: true };
	},
	"artifacts.list": (p) => {
		void ensureWatch(p.workspaceId);
		return listArtifacts(p.workspaceId);
	},
	"artifacts.restore": (p) =>
		withChangeLock(p.workspaceId, async () => {
			restoreArtifact(p.workspaceId, p.path);
			notifyWorkspacePathsChanged(p.workspaceId, [p.path]);
			return { ok: true } as const;
		}),
	"artifacts.discard": async (p) => {
		await discardArtifact(p.workspaceId, p.path);
		return { ok: true } as const;
	},
	"spec.graph": (p) => {
		void ensureWatch(p.workspaceId);
		return specGraph(p.workspaceId);
	},
	"todo.list": (p) => {
		if (p.opened)
			captureAdditional(additionalCapture(), {
				name: "plan_opened",
				params: { surface: p.opened },
			});
		return listTodos(p);
	},
	"todo.add": async (p) => {
		const capture = additionalCapture();
		const result = await addTodo(p);
		captureAdditional(capture, {
			name: "plan_item_added",
			params: { surface: p.surface ?? "chat" },
		});
		return result;
	},
	"todo.update": async (p) => {
		const observeCompletion = taskObservation.begin(p.workspaceId, p.sessionId);
		const result = await updateTodo(p);
		if (p.status === "done") await observeCompletion();
		return result;
	},
	"todo.remove": (p) => removeTodo(p, () => isItemUnderActiveReview(p.sessionId, p.id)),
	"todo.review": (params) => {
		const capture = additionalCapture();
		const result = approveTodoReview(params);
		captureAdditional(capture, {
			name: "review_decided",
			params: { actor: "user", verdict: "approved" },
		});
		return result;
	},
	"todo.startReview": async (p, ctx) => {
		const ws = getWorkspace(p.workspaceId);
		if (!(await ensureSessionAttached(p.sessionId, p.workspaceId, ws.worktreePath)))
			throw new Error("This plan's chat is no longer on disk — can't review.");
		const guests = requestGuests(ctx.principal, { kind: "session", id: p.sessionId });
		if (!startPlanReview(p.workspaceId, p.sessionId, p.id, guests))
			throw new Error("This step is already being reviewed.");
		return { ok: true };
	},
	"todo.reviewAll": async (p, ctx) => {
		const ws = getWorkspace(p.workspaceId);
		if (!(await ensureSessionAttached(p.sessionId, p.workspaceId, ws.worktreePath)))
			throw new Error("This plan's chat is no longer on disk — can't review.");
		const plan = await listTodos({ workspaceId: p.workspaceId, sessionId: p.sessionId });
		const items = [
			...plan.todos,
			...plan.groups.flatMap((g) => g.todos),
			...(plan.adoptedCommits ?? []),
		];
		const targets = items.filter((it) => {
			const r = it.review;
			return (
				r !== undefined &&
				!(r.state === "reviewed" && (r.unreviewedShas?.length ?? 0) === 0) &&
				r.reviewing !== true
			);
		});
		const guests = requestGuests(ctx.principal, { kind: "session", id: p.sessionId });
		const started = targets.filter((it) =>
			startPlanReview(p.workspaceId, p.sessionId, it.id, guests),
		);
		if (started.length === 0 && planReviewRunning(p.workspaceId, p.sessionId))
			return { ok: true, total: 0, alreadyRunning: true };
		return { ok: true, total: started.length };
	},
	"todo.generateSummary": (params) => generateTodoSummary(params),
	"todo.requestFix": async (p, ctx) => {
		const capture = additionalCapture();
		if (!claimItemFix(p.sessionId, p.id))
			throw new Error(`A fix request is already active for ${p.id}.`);
		try {
			const ws = getWorkspace(p.workspaceId);
			if (!(await ensureSessionAttached(p.sessionId, p.workspaceId, ws.worktreePath))) {
				throw new Error("This plan's chat is no longer on disk — can't send the fix request.");
			}
			const prepared = await withReviewLock(p.workspaceId, async () => {
				const request = requestTodoFix(p);
				try {
					const reviewId = (await getReviewSnapshot(p.workspaceId)).review.id;
					const findings = await itemFixFindings(p);
					const details = buildReviewFixDetails({
						itemId: p.id,
						itemTitle: request.itemTitle,
						reviewId,
						note: p.feedback.trim(),
						comments: findings,
					});
					if (findings.length === 0) return { ...request, fixText: request.pkg, details, findings };
					const fixText = `${request.pkg}\n\n${await buildSendPackage(p.workspaceId, findings)}`;
					await markCommentsSent(
						p.workspaceId,
						findings.map((c) => c.id),
						p.sessionId,
					);
					return { ...request, fixText, details, findings };
				} catch (error) {
					rollbackTodoFix(p, request.previous, request.requested);
					throw error;
				}
			});
			try {
				fireTodoFixPrompt(
					p,
					messageSender(p.sessionId, ctx.principal),
					prepared.fixText,
					prepared.details,
					prepared.previous,
					prepared.requested,
					prepared.findings,
					capture,
				);
			} catch (error) {
				if (prepared.findings.length > 0)
					rollbackSend(
						p.workspaceId,
						prepared.findings.map((c) => c.id),
						p.sessionId,
					);
				rollbackTodoFix(p, prepared.previous, prepared.requested);
				throw error;
			}
			return { ok: true } as const;
		} catch (error) {
			releaseItemFix(p.sessionId, p.id);
			throw error;
		}
	},
	"git.status": (p) => {
		void ensureWatch(p.workspaceId);
		return gitStatus(p.workspaceId, p.scope);
	},

	"git.diffFile": (p) => {
		void ensureWatch(p.workspaceId);
		return gitDiffFile(p.workspaceId, p.path, p.scope);
	},
	"git.listCommits": (params) => listCommits(params.workspaceId),
	"workspace.turns": (p) => {
		getWorkspace(p.workspaceId);
		return { turns: listTurns(p.workspaceId) };
	},
	"change.revert": (p) => {
		void ensureWatch(p.workspaceId);
		return withChangeLock(p.workspaceId, async () => ({ receipt: await revertChange(p) }));
	},
	"change.undo": (p) => {
		void ensureWatch(p.workspaceId);
		return withChangeLock(p.workspaceId, async () => ({ receipt: await undoChange(p) }));
	},
	"terminal.reserve": (p) => {
		getWorkspace(p.workspaceId);
		return { tab: reserveTerminal(p.workspaceId, p.tabKey, p.title) };
	},
	"terminal.attach": (p, ctx) => {
		return attachTerminal(p.workspaceId, p.tabKey, ctx.clientKey, p);
	},
	"terminal.list": (params) => ({
		tabs: listTerminals(params.workspaceId),
	}),
	"terminal.write": (p, ctx) => {
		const workspaceId = writeTerminal(p.id, p.data, ctx.clientKey, assertWorkspaceAcceptsInput);
		stampTerminalActivity(workspaceId, p.data);
		return { ok: true } as const;
	},
	"terminal.resize": (p, ctx) => {
		resizeTerminal(p.id, p.cols, p.rows, ctx.clientKey);
		return { ok: true } as const;
	},
	"terminal.close": (p) => {
		return closeTerminalTab(p.workspaceId, p.tabKey, p.force ?? false);
	},
	"terminal.resolvePaths": async (p, ctx) => ({
		targets: await resolveTerminalPaths(p.id, p.candidates, ctx.clientKey),
	}),
	"skill.list": async (params) => {
		const project = knownProject(params.projectId);
		return listSkillCommands(
			await projectPreviewCwd(project, params.baseRef),
			admissionContextFor(project, {}, getConfig().otherAgentSkills),
		);
	},
	"skills.state": (params) => {
		const { workspaceId } = params;
		const ws = getWorkspace(workspaceId);
		const project = listProjects().find((p) => p.id === ws.projectId);
		return listSkillCatalog(
			ws.worktreePath,
			admissionContextFor(project, ws.skillOverrides ?? {}, getConfig().otherAgentSkills),
		);
	},
	"subagent.setEnabled": (p) => {
		setSubagentEnabled(p?.name, p?.enabled);
		return { ok: true };
	},
	"subagent.list": (p) => {
		if (p.workspaceId === undefined) return listSubagentCatalog();
		const ws = getWorkspace(p.workspaceId);
		const project = listProjects().find((candidate) => candidate.id === ws.projectId);
		const admission = admissionContextFor(
			project,
			ws.skillOverrides ?? {},
			getConfig().otherAgentSkills,
		);
		return listSubagentCatalog(ws.worktreePath, admission.piResourceTrusted);
	},
	"extension.list": () => listExtensionCatalog(new Set(getConfig().disabledExtensions)),
	"extension.query": (p) => extensionQueries.query(p),
	"packages.list": (p) => packagesList(p),
	"packages.install": (p) => packagesInstall(p),
	"packages.remove": (p) => packagesRemove(p),
	"packages.update": (p) => packagesUpdate(p),
	"packages.checkUpdates": (p) => packagesCheckUpdates(p),
	"packages.setResourceEnabled": (p) => packagesSetResourceEnabled(p),
	"packages.reveal": (p) => packagesReveal(p),
	"extensions.remove": (p) => extensionsRemove(p),
	"extensions.update": (p) => extensionsUpdate(p),
	"extensions.checkUpdates": (p) => extensionsCheckUpdates(p),
	"extensions.browse": (p) => extensionsBrowse(p),
	"locales.list": () => readLocalLocales(),
	"locales.reveal": () => revealDataFolder(localesDir()),
	"themes.list": () => readUserThemes(),
	"themes.reveal": () => revealDataFolder(themesDir()),
	"fonts.list": () => readUserFonts(),
	"attachments.copyLocal": (p) => copyLocalAttachment(p.workspaceId, p.path),
	"fonts.installed": () => listInstalledFonts(),
	"fonts.reveal": () => revealDataFolder(fontsDir()),
	"speech.install": (p) => {
		if (!isSpeechModel(p.model)) throw new Error("unknown voice model");
		installSpeech(p.model);
		return { ok: true };
	},
	"speech.cancelInstall": () => {
		cancelSpeechInstall();
		return { ok: true };
	},
	"speech.remove": async () => {
		await removeSpeech();
		return { ok: true };
	},
	"project.acknowledgeSkills": (p) => {
		repositoryProject(p.id);
		return acknowledgeProjectSkills(p.id, p.names);
	},
	"project.setSkillEnabled": (p) => {
		repositoryProject(p.id);
		return setProjectSkillEnabled(p.id, p.name, p.enabled);
	},
	"project.aliasSkills": (params) => {
		const { projectId } = params;
		const project = listProjects().find((p) => p.id === projectId);
		if (!project) throw new Error(`Unknown project: ${projectId}`);
		return listProjectAliasSkillNames(project.path);
	},
	"project.trustSummary": (params) => {
		const { projectId } = params;
		const project = listProjects().find((p) => p.id === projectId);
		if (!project) throw new Error(`Unknown project: ${projectId}`);
		return projectTrustSummary(project.path);
	},
	"project.setGroupEnabled": (p) => {
		repositoryProject(p.id);
		return setProjectGroupEnabled(p.id, p.group, p.enabled);
	},
	"project.skills": (params) => {
		const { projectId } = params;
		const project = listProjects().find((p) => p.id === projectId);
		if (!project) throw new Error(`Unknown project: ${projectId}`);
		return listSkillCatalog(
			project.path,
			admissionContextFor(project, {}, getConfig().otherAgentSkills),
		);
	},
	"workspace.setSkillOverride": (p) => {
		return setWorkspaceSkillOverride(p.id, p.name, p.override);
	},
	"workspace.setSubagentsOverride": (p) => {
		const workspace = setWorkspaceSubagentsOverride(p.id, p.override);
		refreshSubagentTools(p.id);
		return workspace;
	},
	"workspace.setSubagentMaxConcurrent": (p) => {
		const workspace = setWorkspaceSubagentMaxConcurrent(p.id, p.value);
		refreshSubagentConcurrency(p.id);
		return workspace;
	},
	"workspace.setDiffBase": (p) => {
		return setWorkspaceDiffBase(p.id, p.ref);
	},
	"workspace.watchReady": (p) => {
		return ensureWatch(p.workspaceId, { prewarm: p.prewarm === true });
	},
	"session.reloadResources": async (params) => {
		await reloadSessionResources(params.sessionId);
		return { ok: true } as const;
	},
	"session.create": async (p) => {
		const ws = getWorkspace(p.workspaceId);
		if (isChatWorkspace(ws)) {
			const { workspace: _workspace, ...created } = await recoverChatSession(ws.id, p);
			return created;
		}
		return startChatSession(ws, p, { pick: true });
	},
	"session.prompt": (p, ctx) => {
		const sender = messageSender(p.sessionId, ctx.principal);
		return sendUserMessage("prompt", p.sessionId, p.text, ctx.clientKey, (stage) =>
			promptSession(p.sessionId, sender, p.text, p.images, { stage }),
		);
	},
	"session.steer": (p, ctx) => {
		const sender = messageSender(p.sessionId, ctx.principal);
		return sendUserMessage("steer", p.sessionId, p.text, ctx.clientKey, (stage) =>
			steerSession(p.sessionId, sender, p.text, p.images, { stage }),
		);
	},
	"session.followUp": (p, ctx) => {
		const sender = messageSender(p.sessionId, ctx.principal);
		return sendUserMessage("follow_up", p.sessionId, p.text, ctx.clientKey, (stage) =>
			followUpSession(p.sessionId, sender, p.text, p.images, { stage }),
		);
	},
	"session.clearQueue": (p) => clearQueueSession(p.sessionId, p.requireTextOnly),
	"session.removeQueued": (p) => removeQueuedSession(p.sessionId, p.kind, p.index),
	"session.abort": async (p) => {
		const stopping = abortSession(p.sessionId, p.restoreQueue);
		if (p.restoreQueue) runObservation.clearQueue(p.sessionId);
		const restoredQueue = await stopping;
		return {
			ok: true,
			...(restoredQueue ? { restoredQueue } : {}),
		} as const;
	},
	"session.dispose": async (params) => {
		const { sessionId } = params;
		await removeSession(sessionId);
		runObservation.forget(sessionId);
		taskObservation.forget(sessionId);
		return { ok: true } as const;
	},
	"session.delete": async (p) => {
		assertSessionDeletable(p.workspaceId);
		await deleteSession(p.sessionId, p.workspaceId, getWorkspace(p.workspaceId).worktreePath);
		await removeSessionTodoWindows(p);
		return { ok: true } as const;
	},
	"session.rename": async (p) => {
		await renameSession(
			p.sessionId,
			p.workspaceId,
			getWorkspace(p.workspaceId).worktreePath,
			p.title,
		);
		return { ok: true } as const;
	},
	"session.setModel": async (p) => {
		noteRecentModel(await setSessionModel(p.sessionId, p.model));
		return { ok: true } as const;
	},
	"session.disableServerFallback": (p) => disableSessionServerFallback(p.sessionId),
	"session.setThinkingLevel": (p) => {
		setSessionThinkingLevel(p.sessionId, p.level);
		return { ok: true } as const;
	},
	"session.compact": async (p) => {
		await compactSession(p.sessionId, p.instructions);
		return { ok: true } as const;
	},
	"session.getStats": (params) => getSessionStats(params.sessionId),
	"session.getContextBreakdown": (params) => getContextBreakdown(params.sessionId),
	"session.getCommands": (params) => getSessionCommands(params.sessionId),
	"session.list": async (params, ctx) => {
		const { workspaceId } = params;
		if (!seesChats(ctx.protocolVersion) && isChatWorkspaceId(workspaceId)) {
			throw new Error(`Unknown workspace: ${workspaceId}`);
		}
		const summaries = (await listSessions(workspaceId, getWorkspace(workspaceId).worktreePath))
			.filter((summary) => {
				notePlacement(summary.sessionId, workspaceId);
				return reads(ctx.principal, { kind: "session", id: summary.sessionId });
			})
			.map((summary) =>
				summary.state ? { ...summary, state: stateFor(ctx.principal, summary.state) } : summary,
			);
		return summaries.map((summary) => {
			try {
				return {
					...summary,
					openTodos: countOpenTodos({ workspaceId, sessionId: summary.sessionId }),
				};
			} catch {
				return summary;
			}
		});
	},
	"session.stateList": async (_params, ctx) => {
		const records = await sharedSessionStateList();
		for (const record of records) notePlacement(record.sessionId, record.workspaceId);
		return records
			.filter(
				(record) =>
					(seesChats(ctx.protocolVersion) || !isChatWorkspaceId(record.workspaceId)) &&
					reads(ctx.principal, { kind: "session", id: record.sessionId }),
			)
			.map((record) => recordFor(ctx.principal, record));
	},
	"session.acknowledgeCompletion": (p, ctx) => {
		if (!keepsUnread(ctx.principal)) {
			return {
				acknowledged: false,
				record: recordFor(ctx.principal, sessionStateRecordOf(p.sessionId)),
			};
		}
		const acknowledged = acknowledgeCompletion(p.sessionId, p.completionId);
		return { ...acknowledged, record: recordFor(ctx.principal, acknowledged.record) };
	},
	"session.nudge": async (p, ctx) => {
		const workspace = getWorkspace(p.workspaceId);
		const attachedWorkspaceId = getSessionWorkspaceId(p.sessionId);
		if (
			(attachedWorkspaceId !== undefined && attachedWorkspaceId !== p.workspaceId) ||
			(attachedWorkspaceId === undefined &&
				!(await ensureSessionAttached(p.sessionId, p.workspaceId, workspace.worktreePath)))
		) {
			throw new Error(`Unknown session: ${p.sessionId}`);
		}
		if (!isControlMessage(p.text)) throw new Error("Session nudge must be a control message");
		const nudge = nudgeSession(
			p.sessionId,
			messageSender(p.sessionId, ctx.principal),
			p.text,
			p.images,
		);
		if (nudge.disposition !== "needs_input") {
			await ackSend(runObservation.send(p.sessionId, "internal", nudge.send));
		}
		return { disposition: nudge.disposition };
	},
	"session.activityList": () => [],
	"session.getMessages": async (p, ctx) => {
		const read = await getSessionMessages(
			p.sessionId,
			p.workspaceId,
			getWorkspace(p.workspaceId).worktreePath,
		);
		const { state } = read.summary;
		return state
			? { ...read, summary: { ...read.summary, state: stateFor(ctx.principal, state) } }
			: read;
	},
	"mcp.list": (params) => mcpList(params),
	"mcp.add": (params) => mcpAdd(params),
	"mcp.update": (params) => mcpUpdate(params),
	"mcp.remove": (params) => mcpRemove(params),
	"mcp.setProjectOverride": (params) => mcpSetProjectOverride(params),
	"mcp.revokeToolGrant": (params) => mcpRevokeToolGrant(params),
	"mcp.setSessionOverride": (params) => mcpSetSessionOverride(params),
	"mcp.approve": (params) => mcpApprove(params),
	"mcp.shareWithRepo": (params) => mcpShareWithRepo(params),
	"mcp.setUserServer": (params) => mcpSetUserServer(params),
	"mcp.reconnect": (params) => mcpReconnect(params),
	"mcp.login": (params, ctx) => mcpLogin(params, ctx.clientKey),
	"mcp.logout": (params, ctx) => mcpLogout(params, ctx.clientKey),
	"mcp.readOutput": (params) => mcpReadOutput(params),
	"mcp.readLog": (params) => mcpReadLog(params),
	"mcp.testConnection": (params, ctx) => mcpTestConnection(params, ctx.clientKey),
	"session.resources": (params) => {
		const p = resourceParams(params, ["workspaceId", "sessionId"]);
		return getSessionResources(p.workspaceId, p.sessionId, resourceCwd(p.workspaceId));
	},
	"session.resourceHistory": (params) => {
		const { workspaceId, sessionId, ...request } = resourceHistoryParams(params);
		return getResourceHistoryPage(workspaceId, sessionId, resourceCwd(workspaceId), request);
	},
	"backgroundCommand.output": (params) => {
		const p = resourceParams(params, ["workspaceId", "sessionId", "commandId"]);
		return readBackgroundCommandOutput(
			p.workspaceId,
			p.sessionId,
			p.commandId,
			resourceCwd(p.workspaceId),
		);
	},
	"backgroundCommand.stop": async (params) => {
		const p = resourceParams(params, ["workspaceId", "sessionId", "commandId"]);
		await stopBackgroundCommand(
			p.workspaceId,
			p.sessionId,
			p.commandId,
			resourceCwd(p.workspaceId),
		);
		return { ok: true } as const;
	},
	"subagent.stop": async (params) => {
		const p = resourceParams(params, ["workspaceId", "parentSessionId", "childSessionId"]);
		await stopSubagent(
			p.workspaceId,
			p.parentSessionId,
			p.childSessionId,
			resourceCwd(p.workspaceId),
		);
		return { ok: true } as const;
	},
	"subagent.stopAll": async (params) => {
		const p = resourceParams(params, ["workspaceId", "parentSessionId"]);
		const targeted = await stopAllSubagents(
			p.workspaceId,
			p.parentSessionId,
			resourceCwd(p.workspaceId),
		);
		return { ok: true, targeted } as const;
	},
	"subagent.getTranscript": async (p) => {
		const workspace = getWorkspace(p.workspaceId);
		await ensureSessionAttached(p.parentSessionId, p.workspaceId, workspace.worktreePath).catch(
			() => false,
		);
		return readChildTranscript(p.workspaceId, p.parentSessionId, p.childSessionId);
	},
	"session.extUiReply": (params, ctx) => {
		const request = pendingExtUiRequest(params.response.id);
		if (request) {
			const sender = messageSender(request.sessionId, ctx.principal);
			noteDialogAnswer(request.sessionId, request.toolCallId, sender);
		}
		resolveExtUi(params.response);
		return { ok: true } as const;
	},
	"session.respondToTool": (p, ctx) =>
		deliverToolResponse(p.sessionId, p.toolCallId, p.response, ctx.principal),
	"session.answerQuestion": (p, ctx) =>
		deliverToolResponse(p.sessionId, p.toolCallId, p.result, ctx.principal),
	"model.list": () =>
		observeSetupRead(listAvailableModels, (models) => ({
			model_available: models.length > 0 ? "yes" : "no",
		})),
	"model.clampThinking": async (p) => {
		return { level: await clampThinkingForModel({ provider: p.provider, id: p.id }, p.level) };
	},
	"model.refresh": (p) => {
		return observeSetupRead(
			() => refreshAvailableModels(p.force === true),
			(result) => ({
				model_available: result.models.length > 0 ? "yes" : result.complete ? "no" : "unknown",
			}),
		);
	},
	"model.contextSettings": () => listModelContextSettings(),
	"model.setContextWindow": (p) => {
		return setModelContextWindow(p.target, p.contextWindow);
	},
	"cacheWarming.get": () => readCacheWarmingSetting(),
	"cacheWarming.set": (p) => writeCacheWarmingMode(p.mode),
	"customEndpoints.list": () => listCustomEndpoints(),
	"customEndpoints.probe": (p) => probeCustomEndpoint(p),
	"customEndpoints.save": (p) => saveCustomEndpoint(p),
	"customEndpoints.remove": (p) => removeCustomEndpoint(p.id),
	"model.default": () =>
		observeSetupRead(
			() => resolveNewChatModel({}),
			(result) => (result.model ? { model_available: "yes" } : {}),
		),
	"provider.status": () =>
		observeSetupRead(getProviderStatus, (report) => ({
			provider_available: providerAvailability(report),
		})),
	"provider.detect": async () => ({ accounts: await detectAccounts() }),
	"provider.loginStart": (p) => {
		const type = p.type ?? "oauth";
		const capture = additionalCapture();
		const handle = startLogin(p.providerId, type, dropLogin);
		recordLoginStart(handle.loginId, type, capture);
		return handle;
	},
	"provider.loginReply": (reply, ctx) => {
		if (isMcpLoginId(reply.loginId)) replyMcpProbe(reply.loginId, ctx.clientKey, reply.value);
		else resolveLogin(reply);
		return { ok: true } as const;
	},
	"provider.loginCancel": (params, ctx) => {
		const { loginId } = params;
		if (isMcpLoginId(loginId)) {
			cancelMcpProbe(loginId, ctx.clientKey);
			return { ok: true } as const;
		}
		dropLogin(loginId);
		cancelLogin(loginId);
		return { ok: true } as const;
	},
	"provider.logout": async (params) => {
		await logoutProvider(params.providerId);
		return { ok: true } as const;
	},
	"provider.disableWarning": async () => {
		await disableAnthropicExtraUsageWarning();
		return { ok: true } as const;
	},
	"provider.jbcentralConnect": () =>
		observeSetupAction("provider_connect", connectJbcentral, centralConnectOutcome),
	"provider.jbcentralDisconnect": () => disconnectJbcentral(),
	"provider.jbcentralStartProxy": () => startProxyJbcentral(),
	"provider.jbcentralLogin": () => jbcentralLogin(),
	"provider.jbcentralUpdate": () => updateJbcentral(),
	"provider.jbcentralQuota": (params) => {
		const config = getConfig();
		if (!config.jbcentralQuotaEnabled) return { state: "hidden" } as const;
		return getJbcentralQuota({
			maxAgeMs: config.jbcentralQuotaRefreshSeconds * 1_000,
			force: params.force === true,
		});
	},
	"host.update": (_params, ctx) => {
		if (!ctx.runHostUpdate) throw new Error("Host update is unavailable.");
		ctx.runHostUpdate();
		return { ok: true } as const;
	},
	"settings.update": (params) => {
		const config = params.config;
		return updateConfig(config);
	},
	"environment.get": () => hostEnvironmentStatus(),
	"environment.update": (params) => updateHostEnvironment(params.environment),
	"feedback.respond": (params) => {
		respondToInvitation(params.action);
		return { ok: true } as const;
	},
	"feedback.survey": async (params) => {
		await refreshInAppSurvey();
		const survey = currentInAppSurvey();
		if (!survey || surveyIsCompleted(survey.id, survey.iteration)) return { survey: null };
		const language =
			typeof params?.language === "string" && params.language.length <= 35
				? params.language
				: undefined;
		return { survey: localizeSurvey(survey, language) };
	},
	"feedback.survey.submit": async (params) => {
		const submission = invalidSurveyOnThrow(() => parseSurveySubmission(params));
		const survey = await confirmInAppSurvey().catch(() => {
			throw new CodedError("SURVEY_NOT_SENT", "Survey could not be confirmed");
		});
		if (!survey || surveyIsCompleted(survey.id, survey.iteration)) {
			throw new CodedError("SURVEY_UNAVAILABLE", "Survey is unavailable");
		}
		if (
			survey.id !== submission.surveyId ||
			survey.iteration !== submission.iteration ||
			localizeSurvey(survey, submission.language).language !== submission.language
		) {
			throw new CodedError("SURVEY_CHANGED", "Survey changed");
		}
		const properties = invalidSurveyOnThrow(() => surveyResponse(survey, submission));
		if (!captureSurveyResponse(properties)) {
			throw new CodedError("SURVEY_NOT_SENT", "Survey answers were not sent");
		}
		try {
			completeSurvey(survey.id, survey.iteration);
		} catch (error) {
			log.warn("survey completion was not persisted", error);
		}
		return { ok: true } as const;
	},
	"client.reportError": (params) => {
		reportClientError(typeof params === "object" && params !== null ? params : {});
		return { ok: true } as const;
	},
	"history.search": (p, ctx) => {
		assertHistoryScope(p.scope);
		const { filter, labels } = buildHistoryScope(
			p.scope,
			listProjects(),
			(projectId) => listWorkspaceRecords(projectId),
			historyHiddenCwd(ctx.protocolVersion),
		);
		return getHistoryIndex().search({
			query: p.query,
			filter: readsHost(ctx.principal)
				? filter
				: (cwd, sessionId) =>
						filter(cwd, sessionId) && reads(ctx.principal, { kind: "session", id: sessionId }),
			labels,
			limit: clampLimit(p.limit),
		});
	},

	"history.repeat": (p) =>
		checkRepeat({
			text: p.text,
			...(p.sessionId ? { sessionId: p.sessionId } : {}),
			...authoringCwd(p),
		}),
	"repeatHint.report": (p) => {
		reportRepeatHint(p.action, p.fingerprint);
		return { ok: true } as const;
	},
	"authoring.targets": (p) => authoringTargetsFor(authoringCwd(p, true).cwd),
	"skill.create": (p) =>
		createSkillFor({
			scope: p.scope,
			name: p.name,
			content: p.content,
			...authoringCwd(p, true),
			...(p.sessionId ? { sessionId: p.sessionId } : {}),
		}),
	"rule.append": (p) =>
		appendRuleFor({
			scope: p.scope,
			text: p.text,
			...authoringCwd(p, true),
			...(p.sessionId ? { sessionId: p.sessionId } : {}),
		}),

	"search.query": (p, ctx) => hostSearch().query(p, searchAudience(ctx)),
	"search.text": (p, ctx) =>
		hostSearch().text(ctx.clientKey, p, (batch) => publishSearchText(ctx.clientKey, batch)),
	"search.preview": (p, ctx) => hostSearch().preview(p, searchAudience(ctx)),

	"review.get": async (p) => {
		void ensureWatch(p.workspaceId);
		return markClientStale(await getReviewSnapshot(p.workspaceId), p.workspaceId);
	},
	"review.commentAdd": (p, ctx) => {
		const capture = additionalCapture();
		return withReviewLock(p.workspaceId, async () => {
			const comment = await addComment({
				...p,
				guests: requestGuests(ctx.principal, { kind: "workspace", id: p.workspaceId }),
			});
			captureReviewCommentAdded(capture, comment);
			return comment;
		});
	},
	"review.commentUpdate": (p, ctx) => {
		const capture = additionalCapture();
		return withReviewLock(p.workspaceId, async () => {
			const terminal = p.status === "resolved" || p.status === "dismissed" ? p.status : null;
			const before = terminal
				? (await getReviewSnapshot(p.workspaceId)).comments.find((c) => c.id === p.id)?.status
				: undefined;
			const updated = await updateComment({
				...p,
				guests: requestGuests(ctx.principal, { kind: "workspace", id: p.workspaceId }),
			});
			if (terminal && before !== terminal && updated.status === terminal)
				captureReviewCommentResolved(capture, "user", terminal);
			// Resolving/dismissing the item's last open finding must clear its changes_requested verdict
			// too (no-op while findings remain), the same invariant as commentDelete.
			if (updated.origin?.todoId)
				await clearChangesRequestedIfResolved({
					workspaceId: p.workspaceId,
					sessionId: updated.origin.sessionId,
					id: updated.origin.todoId,
				});
			return updated;
		});
	},
	"review.commentDelete": (p) => {
		return withReviewLock(p.workspaceId, async () => {
			const origin = (await getReviewSnapshot(p.workspaceId)).comments.find(
				(c) => c.id === p.id,
			)?.origin;
			await deleteComment(p.workspaceId, p.id);
			// A changes_requested verdict must not outlive its findings: if this was the item's last open
			// finding, drop the verdict back to unreviewed.
			if (origin?.todoId)
				await clearChangesRequestedIfResolved({
					workspaceId: p.workspaceId,
					sessionId: origin.sessionId,
					id: origin.todoId,
				});
			return { ok: true } as const;
		});
	},
	"review.fileDone": (p) => {
		return withReviewLock(p.workspaceId, async () => {
			await markFileDone(p.workspaceId, p.path);
			return { ok: true } as const;
		});
	},
	"review.close": (p) => {
		return withReviewLock(p.workspaceId, async () => {
			await clearReview(p.workspaceId);
			return { ok: true } as const;
		});
	},
	"review.sendComment": (p, ctx) => {
		const capture = additionalCapture();
		return withReviewLock(p.workspaceId, async () =>
			sendToFileChat(
				p.workspaceId,
				await sendableComments(p.workspaceId, [p.id]),
				p,
				ctx.principal,
				capture,
			),
		);
	},
	"review.sendBatch": (p, ctx) => {
		const capture = additionalCapture();
		return withReviewLock(p.workspaceId, async () => {
			const comments = await sendableComments(p.workspaceId, p.commentIds);
			const sessions: ReviewSendResult[] = [];
			for (const group of reviewSendGroups(comments, p.sessionId)) {
				sessions.push(await sendToFileChat(p.workspaceId, group, p, ctx.principal, capture));
			}
			if (sessions.length === 0) throw new Error("No draft comments to send.");
			return { sessions };
		});
	},
	"template.list": async (params) => ({
		templates: listTemplates(await resolveTemplateReadDirs(params)),
	}),
	"template.get": async (p) => getTemplate(await resolveTemplateReadDirs(p), p.name, p.scope),
	"template.save": async (p) => {
		const dirs = templateDirs(p.workspaceId ? getWorkspace(p.workspaceId).worktreePath : undefined);
		const template = saveTemplate(dirs, p.scope, p.name, p.content, { create: p.create === true });
		if (!p.sessionId) return template;
		const expect = { command: template.name, path: template.filePath };
		return { ...template, reload: await reloadAfterSave(p.sessionId, expect) };
	},
	"template.delete": (p) => {
		const dirs = templateDirs(p.workspaceId ? getWorkspace(p.workspaceId).worktreePath : undefined);
		deleteTemplate(dirs, p.scope, p.name);
		return { ok: true } as const;
	},
};

function isWsMethod(method: string): method is WsMethodName {
	return Object.hasOwn(handlers, method);
}

function dispatch<M extends WsMethodName>(method: M, params: WsParams<M>, ctx: RequestContext) {
	return handlers[method](params, ctx);
}

export function requestMethodDiagnostic(method: string): string {
	return isWsMethod(method) ? method : "unknown method";
}

export function requestErrorReport(method: string): ErrorReport {
	return {
		source: "request",
		handled: true,
		...(isWsMethod(method) ? { requestMethod: method } : {}),
	};
}

function supportsBranchStatus(protocolVersion: number | undefined): boolean {
	return protocolVersion === undefined || protocolVersion >= BRANCH_STATUS_PROTOCOL_VERSION;
}

export function shouldRefreshOpenReview(allowCached: boolean | undefined): boolean {
	return allowCached !== true;
}

export function openReviewForClient(
	review: OpenBranchReview | null,
	protocolVersion: number | undefined,
): OpenBranchReview | null {
	if (
		!review ||
		protocolVersion === undefined ||
		protocolVersion >= WORKSPACE_SETTLE_PROTOCOL_VERSION
	)
		return review;
	return review.state === undefined || review.state === "open" ? review : null;
}

/** Git- and review-backed methods keyed by a workspace: a chat without a project is refused at the door, before any git work. */
const REPOSITORY_ONLY_METHODS: ReadonlySet<WsMethodName> = new Set<WsMethodName>([
	"git.status",
	"git.diffFile",
	"git.listCommits",
	"workspace.turns",
	"workspace.diffStats",
	"workspace.setDiffBase",
	"change.revert",
	"change.undo",
	"pr.preview",
	"pr.generate",
	"pr.ready",
	"pr.merge",
	"pr.reopen",
	"pr.open",
	"review.get",
	"review.commentAdd",
	"review.commentUpdate",
	"review.commentDelete",
	"review.fileDone",
	"review.close",
	"review.sendComment",
	"review.sendBatch",
	"todo.review",
	"todo.startReview",
	"todo.reviewAll",
	"todo.requestFix",
	"spec.graph",
]);

/** Doors that start or attach a session or a terminal: a chat being deleted, or whose deletion is pending, refuses them. */
const CHAT_RESOURCE_DOORS: ReadonlySet<WsMethodName> = new Set<WsMethodName>([
	"chat.continue",
	"session.create",
	"session.getMessages",
	"session.nudge",
	"session.resources",
	"backgroundCommand.output",
	"backgroundCommand.stop",
	"subagent.stop",
	"subagent.stopAll",
	"terminal.reserve",
	"terminal.attach",
]);

function paramWorkspaceId(params: unknown, orId: boolean): string | null {
	if (!params || typeof params !== "object") return null;
	const { workspaceId, id } = params as { workspaceId?: unknown; id?: unknown };
	if (typeof workspaceId === "string") return workspaceId;
	return orId && typeof id === "string" ? id : null;
}

function refuseRepositoryOnlyForChats(method: WsMethodName, params: unknown): void {
	if (!REPOSITORY_ONLY_METHODS.has(method)) return;
	const candidate = paramWorkspaceId(params, true);
	if (candidate === null) return;
	let workspace: Workspace;
	try {
		workspace = getWorkspace(candidate);
	} catch {
		return;
	}
	assertNotChatWorkspace(workspace, "asked about git, changes, reviews or pull requests");
}

export async function handleRequest(
	method: string,
	params: unknown,
	ctx: RequestContext,
): Promise<unknown> {
	if (!isWsMethod(method)) throw new Error(`Unknown method: ${method}`);
	refuseRepositoryOnlyForChats(method, params);
	if (CHAT_RESOURCE_DOORS.has(method)) {
		const workspaceId = paramWorkspaceId(params, false);
		if (workspaceId !== null) assertChatOpen(workspaceId);
	}
	return dispatch(method, params as WsParams<typeof method>, ctx);
}
