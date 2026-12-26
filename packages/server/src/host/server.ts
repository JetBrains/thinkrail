import { createHash } from "node:crypto";
import { join, normalize } from "node:path";
import { type ChannelTransport, ServerSocketTransport } from "@thinkrail/channel";
import type {
	AccessRelayLink,
	HostPlatform,
	HostUpdateAnswer,
	HostUpdateNotice,
	MethodAccess,
	PresenceViewer,
	ServerWelcome,
	SessionCreatedPayload,
	SessionDeletedPayload,
	SessionStateRecord,
	TerminalTabsPush,
	WorkspaceFsChangedPayload,
	WsChannel,
	WsResponse,
} from "@thinkrail/contracts";
import {
	ACCESS_PROTOCOL_VERSION,
	ACCESS_ROUTE,
	ARTIFACTS_PROTOCOL_VERSION,
	accessCookieNames,
	CHANNEL_ROUTE,
	CHAT_ATTACHMENTS_ROUTE,
	CONNECTION_PING_PROTOCOL_VERSION,
	CONTINUATION_PROTOCOL_VERSION,
	EXTENSION_ASSETS_ROUTE,
	FEEDBACK_SURVEY_PROTOCOL_VERSION,
	FONTS_PROTOCOL_VERSION,
	GATEWAY_GUEST_ROUTE,
	GATEWAY_MODELS_ROUTE,
	GITHUB_STAR_PROTOCOL_VERSION,
	IMAGES_ROUTE,
	INSTALLED_EXTENSIONS_PROTOCOL_VERSION,
	LOCALES_PROTOCOL_VERSION,
	MCP_PROTOCOL_VERSION,
	PI_PACKAGES_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	parseRelayUrl,
	SHARE_PROTOCOL_VERSION,
	SPEECH_PROTOCOL_VERSION,
	SPEECH_SOCKET_ROUTE,
	TEXT_SEARCH_PROTOCOL_VERSION,
	USER_FONTS_ROUTE,
	USER_THEMES_PROTOCOL_VERSION,
	WORKSPACE_CREATION_PROTOCOL_VERSION,
	WORKSPACE_VIEW_ROUTE,
	WS_CHANNELS,
	WS_MAX_FRAME_BYTES,
} from "@thinkrail/contracts";
import { errorCodeOf, errorDetailOf } from "@thinkrail/shared/codedError";
import { WORKSPACE_CONTEXT_DIR } from "@thinkrail/shared/paths";
import {
	type AccessResource,
	authorize,
	canReach,
	hasHostAccess,
	hasLapsed,
	holdsGrant,
	type Principal,
} from "../access";
import {
	admissionContextFor,
	bumpPackageSwitchGeneration,
	cancelAllMcpProbes,
	cancelMcpProbesOwnedBy,
	disposeAllSessions,
	getSessionAttribution,
	getSessionWorkspaceId,
	HOST_BUILTIN_EXTENSION_NAMES,
	HOST_INLINE_FACTORIES,
	handlePiSettingsFileChanged,
	handleProjectPiSettingsChanged,
	initializeSessionStates,
	isProjectSkillPath,
	liveSessionIdsOf,
	mayHoldProjectSkills,
	mcpPolicyOf,
	piNpmCommand,
	piTrustsProjectPath,
	primeProjectPiSettings,
	primeUserPiSettings,
	publishPiPackagesChanged,
	reconcileMcpSessions,
	refreshAgentReviewTool,
	refreshExtensionTools,
	refreshInstalledExtensions,
	refreshSkillAdmission,
	refreshSubagentConcurrency,
	refreshSubagentTools,
	sessionImageSource,
	setAgentReviewEnabledResolver,
	setContinueToolHost,
	setDisabledExtensionsResolver,
	setDisabledPackagesResolver,
	setExtensionSettingsResolver,
	setExtUiPublisher,
	setGuestApprovalStore,
	setMcpLoginPublisher,
	setMcpPolicyResolver,
	setMcpStatusPublisher,
	setMcpToolGrantWriter,
	setModelListingPublisher,
	setModelsFilePublisher,
	setPiPackagesPublisher,
	setProjectToolsHost,
	setRequestReviewHandler,
	setReviewCommentHandler,
	setSessionCreatedPublisher,
	setSessionDeletedPublisher,
	setSessionProjectResolver,
	setSessionPublisher,
	setSessionResourcesPublisher,
	setSessionStatePublisher,
	setSkillAdmissionResolver,
	setSpecsEnabledResolver,
	setSubagentConcurrencyResolver,
	setSubagentEnabledResolver,
	setSubagentsEnabledResolver,
	setTitleToolHost,
	settleCredentialWritesForShutdown,
	settleSessionsForShutdown,
	setWorkspaceToolsHost,
	watchUserMcpConfig,
} from "../agent";
import {
	type AnalyticsOptions,
	initializeAnalytics,
	reportError,
	shutdownAnalytics,
	startAttributionClaim,
	surveyEndpoint,
	track,
} from "../analytics";
import {
	checkArtifactFiles,
	noteArtifactPathsChanged,
	observeArtifactSessionEvent,
	setArtifactsPublisher,
} from "../artifacts";
import {
	cancelAllLogins,
	setJbcentralAppliedPublisher,
	setJbcentralChangedPublisher,
	setLoginPublisher,
	setLogoutPublisher,
	stopJbcentralRuntime,
} from "../auth";
import { forgetOpenBranchReview } from "../branch-review";
import {
	artifactTools,
	installedExtensions,
	setArtifactFileCheck,
	startInstalledExtensions,
} from "../extensions";
import {
	configureSurveySource,
	redeliverInvitation,
	refreshInAppSurvey,
	releaseInvitation,
	setFeedbackPublisher,
	setGithubStarPublisher,
} from "../feedback";
import { watchUserFonts } from "../fonts";
import { ignoredPaths } from "../git";
import { forgetImageSession, resetImages, serveImage, setImageSource } from "../images";
import { watchLocalLocales } from "../locales";
import { logger, observeLoggedErrors } from "../log";
import {
	type GatewayLink,
	isCurrentPrincipal,
	liveClaimToken,
	mintClaimToken,
	peopleDevices,
	peopleState,
	resetPeopleState,
	summaryOf,
} from "../people";
import { dataDir, loadWorkspaces } from "../persistence";
import {
	getProjects,
	grantProjectMcpTool,
	listProjects,
	listRecentProjects,
	openProject,
	refreshRecentProjectFolders,
	setPiTrustSeed,
	setProjectPathGuard,
	setProjectPublisher,
} from "../projects";
import type { WebPushFetch } from "../push";
import {
	type PortRange,
	type RelayAssignment,
	type RelayLimits,
	type RunningRelay,
	relayDir,
	startRelay,
} from "../relay";
import { reanchorWorkspace, resolveCommentFromAgent, setReviewPublisher } from "../reviews";
import { getConfig, setSettingsPublisher } from "../settings";
import {
	createSpeechRelay,
	initSpeech,
	setSpeechPublisher,
	speechStatus,
	stopEngine,
	stopSpeechInstall,
} from "../speech";
import { createLocalApi, type LocalApi } from "../tailscale";
import {
	clearTerminalClient,
	closeAllTerminals,
	detachClientTerminals,
	persistTerminalSessions,
	resumeClientTerminals,
	reviveTerminalSessions,
	setTerminalPublisher,
	setTerminalTabsPublisher,
} from "../terminal";
import { watchUserThemes } from "../themes";
import { isTodoToolEnd, maybeAttachChangeArtifacts } from "../todos";
import { setTurnPublisher, TurnTracker } from "../turns";
import {
	ensureWatch,
	setIgnoredPathsResolver,
	setRepoMetaPublisher,
	setSkillPathClassifier,
	setWatchPublisher,
	setWatchStartedPublisher,
	stopAllWatches,
} from "../watch";
import {
	creationOwnsPath,
	ensureChatsContainer,
	getWorkspace,
	interruptWorkspaceCreations,
	isChatsContainer,
	isChatsContainerId,
	isChatWorkspaceId,
	listAllWorkspaceRecords,
	recordWorkspaceHead,
	replayPendingHandoffs,
	seedWorkspaceHead,
	setChatPublishers,
	setWorkspaceCreationHandoff,
	setWorkspaceCreationPublisher,
	setWorkspacePublisher,
	setWorktreeDirectoryResolver,
	stopWorkspaceCreations,
	syncWorkspaceBranch,
	type WorkspaceLifecycleEvent,
} from "../workspaces";
import { AbandonmentReporter } from "./abandonmentReporter";
import {
	isSignedIn,
	ownerRedirect,
	type RequestAccess,
	requestAccess,
	viewTokenPrincipal,
} from "./accessAuth";
import {
	authorizeDialogReply,
	authorizeFileChange,
	canAnswerDialog,
	canReadSession,
	forgetSessionPlacement,
	notePlacement,
	reads,
	readsHost,
	recordFor,
	refusedRoute,
	resourceLocator,
	sees,
	workspaceFor,
} from "./accessGate";
import { type AccessRequest, createAccessRoutes } from "./accessRoutes";
import {
	currentAccessState,
	endAccessAfterReply,
	publishAccessChanged,
	setAccessWireHost,
	viewerOf,
} from "./accessWire";
import { createArtifactEventMapper } from "./artifactEvents";
import { serveChatAttachments } from "./attachments";
import { type ChannelServing, serveChannel } from "./channelEndpoint";
import { seesChats } from "./chats";
import {
	type ClientLifecycle,
	ClientRegistry,
	clientDataOf,
	clientProtocolVersion,
	type HostClient,
	type SideConnection,
} from "./clientRegistry";
import { continueToolHost, observeContinuation, setContinuationPublisher } from "./continuations";
import { serveExtensionAsset } from "./extensionRoutes";
import {
	BLOB_PREFIX,
	FILES_PREFIX,
	serveBlob,
	serveWorktreeFile,
	serveWorktreeView,
} from "./fileRoutes";
import { serveUserFonts } from "./fontRoutes";
import { forwardedRequest } from "./forwarded";
import { setFsNudgePublisher } from "./fsNudge";
import { createGatewayAccess } from "./gatewayAccess";
import { applyGitCeiling } from "./gitCeiling";
import {
	handleRequest,
	releaseDisabledExtensionQueries,
	requestErrorReport,
	requestMethodDiagnostic,
	workspaceCreationHandoff,
} from "./handlers";
import { HeldSnapshots, terminalsMayResume } from "./heldSnapshots";
import { initializeHostRuntime } from "./hostRuntime";
import type { Incoming, SocketData } from "./incoming";
import { provisionInitialTerminal } from "./initialTerminal";
import { certifiedServer, type HostTls, listen } from "./listeners";
import { trackLoginOutcome } from "./loginAnalytics";
import { createPresence, setClientViewHost } from "./presence";
import {
	additionalCapture,
	applyAdditionalAnalyticsSettings,
	captureReviewCommentResolved,
	initialAdditionalAnalyticsEnabled,
	observeCurrentSetup,
	setupObservation,
} from "./productAnalytics";
import { projectToolsHost } from "./projectTools";
import { createPushHost, setPushHost, vapidSubject } from "./push";
import { RateWindow } from "./rateLimit";
import { ReceivedSends } from "./receivedSends";
import { createRelayHosting, type RelayHosting, RelayUrlError } from "./relayHost";
import { type RelayedServing, serveRelayStream } from "./relayStreams";
import {
	allowedHostsFromEnv,
	createRequestGuard,
	type RequestGuard,
	refusalResponse,
	throttledRefusalWarning,
} from "./requestGuard";
import {
	heaviestReplayMethod,
	type ReplayLoad,
	RequestAbandonedError,
	RequestReplayCache,
	RequestReplayOverflowError,
} from "./requestReplayCache";
import {
	installRequestReviewSeam,
	maybeAutoReReview,
	setReviewFailedPublisher,
} from "./requestReview";
import { runObservation } from "./runAnalytics";
import { hostSearch, setSearchTextPublisher } from "./search";
import {
	REVIEW_REFRESH_INTERVAL_MS,
	refreshOpenProjectReviews,
	refreshReviewAfterAgentSettled,
	stampSessionActivity,
} from "./settledLifecycle";
import { socketClient } from "./socketClient";
import {
	announceLargeFrame,
	PONG,
	type SlowConsumerError,
	sendOrQuarantine,
	settleSlowConsumer,
} from "./socketSend";
import { cleanStart, type OnStartFailure } from "./startup";
import { resolveSubagentMaxConcurrent, resolveSubagentsEnabled } from "./subagentPolicy";
import { createTailnetIdentifier } from "./tailnetIdentity";
import { taskObservation } from "./taskAnalytics";
import {
	BACKPRESSURE_RECONCILE_MS,
	drainedClientKeys,
	terminalDeliveryForSendStatus,
} from "./terminalSend";
import { titleToolHost } from "./titleTool";
import { markClientStale, reconcilePendingReviewsOnBoot } from "./todoReview";
import { workspaceToolsHost } from "./workspaceTools";

export interface CreateServerOptions {
	port?: number;
	host?: string;
	staticDir?: string;
	projectPath?: string;
	appVersion?: string;
	analytics?: Pick<
		AnalyticsOptions,
		| "channel"
		| "build"
		| "posthogApiKey"
		| "posthogHost"
		| "appRoot"
		| "remapBase"
		| "mute"
		| "env"
		| "fetchImpl"
		| "openExternal"
		| "attributionEndpoint"
		| "attributionFetch"
		| "attributionSleep"
		| "attributionSchedule"
		| "attributionRequestTimeoutMs"
		| "attributionDeadlineMs"
	>;
	hostUpdate?: {
		intervalMs: number;
		check(): Promise<HostUpdateNotice | null>;
		run(): Promise<void>;
		/** How the installed release gets started; a person must do it unless given (`end`: a service manager will). */
		restart?: { readonly by: "self"; end(): void } | { readonly by: "port" };
	};
	outboundBufferLimitBytes?: number;
	/** The tailscaled LocalAPI Tailscale mode asks; tests pass a fake one. */
	tailscale?: LocalApi;
	tls?: HostTls;
	/** Trust `X-Forwarded-*` from a loopback peer: a reverse proxy in front terminates TLS. */
	behindProxy?: boolean;
	socket?: string;
	/** The origins people reach this host at, advertised by `whoami` and `access.state`. */
	publicUrls?: readonly string[];
	/** Also serve the relay role (`serve --relay`), with the same certificate. */
	relay?: HostRelayOptions;
	/** Pair with this relay and keep a link to it (`serve --relay-url`); else the remembered link. */
	relayLink?: { readonly url: string; readonly token?: string };
	/** How the link to a relay connects; a WebSocket by default (tests trust a self-signed relay). */
	relayConnect?: (url: string) => ChannelTransport;
	/** Web Push delivery; the e2e harness injects a fake push service. */
	push?: { fetch?: WebPushFetch; subject?: string };
	/** A gateway-spawned host: trust this gateway's signed principal on the unix socket. */
	gateway?: GatewayLink;
}

/** `createServer({ relay })`: where the relay role listens and what it lets each host spend. */
export interface HostRelayOptions {
	/** The IP address or domain hosts and browsers reach the relay at. */
	readonly publicHost: string;
	readonly port: number;
	readonly hostPorts: PortRange;
	readonly limits?: Partial<RelayLimits>;
}

export interface RunningServer {
	readonly port: number;
	/** The current owner token, which the launcher hands its own client (`?owner=`). */
	readonly ownerToken: string;
	readonly fingerprint: string;
	/** What the host's claim and invite links carry as `fp`. */
	readonly linkFingerprint: string;
	/** The claim token waiting to be used while the host has no owner, for the launcher's claim link. */
	readonly claimToken: { readonly token: string; readonly expiresAt: number } | null;
	/** The relay this host also serves (`serve --relay`), or null. */
	readonly relay: RunningRelay | null;
	/** The link to this host's relay, as Settings shows it, or null without one. */
	relayLink(): AccessRelayLink | null;
	/** Calls `listener` on every change of the relay link; returns the unsubscribe. */
	onRelayLink(listener: (link: AccessRelayLink | null) => void): () => void;
	startAttributionClaim: () => void;
	stop: () => void;
	shutdown: () => Promise<void>;
}

const CLIENT_REPLAY_RETENTION_MS = 60_000;
const CHANNEL_HANDSHAKES_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const LAPSE_CHECK_MS = 1_000;
const WS_OUTBOUND_BUFFER_LIMIT_BYTES = 256 * 1024 * 1024;
const RECENT_FOLDER_CHECK_BUDGET_MS = 250;

const log = logger("host");

const isRequestId = (id: unknown): id is string => typeof id === "string";

const artifactSessionEvent = createArtifactEventMapper(() => {
	const disabled = new Set(getConfig().disabledExtensions);
	return artifactTools((name) => disabled.has(name));
});

const onScratchDirPath = (path: string) =>
	path === WORKSPACE_CONTEXT_DIR ||
	WORKSPACE_CONTEXT_DIR.startsWith(`${path}/`) ||
	path.startsWith(`${WORKSPACE_CONTEXT_DIR}/`);

function formatReplayLoad(load: ReplayLoad): string {
	const occupancy = ({ pending, settled, abandoned }: ReplayLoad[string]) =>
		pending + settled + abandoned;
	return Object.entries(load)
		.sort(([, a], [, b]) => occupancy(b) - occupancy(a))
		.map(
			([method, { pending, settled, abandoned }]) =>
				`${method} ${pending} pending/${settled} settled/${abandoned} abandoned`,
		)
		.join(", ");
}

function failureReply(id: string, err: unknown): string {
	const code = errorCodeOf(err);
	const detail = errorDetailOf(err);
	return JSON.stringify({
		id,
		ok: false,
		error: err instanceof Error ? err.message : String(err),
		...(code ? { errorCode: code } : {}),
		...(detail ? { errorDetail: detail } : {}),
	} satisfies WsResponse);
}

const warnSlowConsumer = (message: string, error: SlowConsumerError): void =>
	log.warn(message, error);

function sameHostUpdateRelease(
	current: HostUpdateNotice | undefined,
	next: HostUpdateNotice,
): boolean {
	return (
		current !== undefined &&
		current.currentVersion === next.currentVersion &&
		current.availableVersion === next.availableVersion &&
		current.channel === next.channel
	);
}

/** Lets the answer to the device leave before the process ends. */
const HOST_RESTART_DELAY_MS = 1_000;

const tooManyHandshakes = (): Response =>
	new Response("too many channel handshakes; try again in a minute", { status: 429 });

export function createServer(options: CreateServerOptions = {}): Promise<RunningServer> {
	return cleanStart((onFailure) => startServer(options, onFailure));
}

async function startServer(
	options: CreateServerOptions,
	onFailure: OnStartFailure,
): Promise<RunningServer> {
	if (options.relayLink && !parseRelayUrl(options.relayLink.url)) throw new RelayUrlError();
	applyGitCeiling();
	process.env.THINKRAIL_DATA_DIR = dataDir();
	try {
		ensureChatsContainer();
	} catch (error) {
		log.warn(`chats without a project are unavailable: ${String(error)}`);
	}
	await initializeHostRuntime();
	getConfig();
	setPiTrustSeed(piTrustsProjectPath);
	const {
		port = 24242,
		host = "localhost",
		staticDir,
		projectPath,
		appVersion,
		analytics,
		hostUpdate,
		outboundBufferLimitBytes = WS_OUTBOUND_BUFFER_LIMIT_BYTES,
		tls,
		behindProxy = false,
		socket,
		publicUrls = [],
		push,
	} = options;

	setSessionProjectResolver((workspaceId) => {
		try {
			return getWorkspace(workspaceId).projectId;
		} catch {
			return null;
		}
	});
	await initializeSessionStates(
		loadWorkspaces().map((workspace) => ({
			id: workspace.id,
			projectId: workspace.projectId,
			cwd: workspace.worktreePath,
		})),
	);

	setImageSource(sessionImageSource);
	const clients = new ClientRegistry();
	const reapTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const requestReplays = new RequestReplayCache<string>();
	const receivedSends = new ReceivedSends();
	const abandonmentReports = new AbandonmentReporter(log, (method) =>
		reportError(new RequestAbandonedError(), requestErrorReport(method)),
	);
	const terminalBackpressured = new Set<string>();
	let hostUpdateNotice: HostUpdateNotice | undefined;
	let hostUpdateTimer: ReturnType<typeof setInterval> | undefined;
	const reviewRefreshTimer = setInterval(
		() =>
			void refreshOpenProjectReviews().catch(() =>
				log.warn("periodic settled lifecycle refresh failed"),
			),
		REVIEW_REFRESH_INTERVAL_MS,
	);
	reviewRefreshTimer.unref?.();
	onFailure(() => clearInterval(reviewRefreshTimer));
	let hostUpdateActive = hostUpdate !== undefined;
	let hostUpdateCheck: Promise<void> | undefined;
	let hostUpdateRun: Promise<void> | undefined;
	let hostRestarting = false;
	let requestHostUpdate = (): void => {
		throw new Error("Host update is unavailable.");
	};
	let stopping = false;
	let shutdownPromise: Promise<void> | undefined;

	const armClientReap = (clientKey: string): void => {
		reapTimers.set(
			clientKey,
			setTimeout(() => {
				reapTimers.delete(clientKey);
				if (clients.has(clientKey)) return;
				if (!requestReplays.clearClient(clientKey)) {
					armClientReap(clientKey);
					return;
				}
				clearTerminalClient(clientKey);
				releaseInvitation(clientKey);
				cancelMcpProbesOwnedBy(clientKey);
				hostSearch().forgetClient(clientKey);
			}, CLIENT_REPLAY_RETENTION_MS),
		);
	};

	const allowedHosts = [
		...allowedHostsFromEnv(),
		...publicUrls.map((url) => new URL(url).hostname),
	];
	const guardRequest = createRequestGuard({ bindHost: host, allowedHosts });
	const relayGuards = new Map<string, RequestGuard>();
	const relayGuard = ({ browserUrl }: RelayAssignment): RequestGuard => {
		let guard = relayGuards.get(browserUrl);
		if (!guard) {
			guard = createRequestGuard({
				bindHost: host,
				allowedHosts: [...allowedHosts, new URL(browserUrl).hostname],
			});
			relayGuards.set(browserUrl, guard);
		}
		return guard;
	};
	const channelHandshakes = new RateWindow(CHANNEL_HANDSHAKES_PER_MINUTE, MINUTE_MS);
	let relayHosting: RelayHosting | null = null;
	const relayListeners = new Set<(link: AccessRelayLink | null) => void>();
	const currentPublicUrls = (): readonly string[] => {
		const relayed = relayHosting?.browserUrl();
		return relayed && !publicUrls.includes(relayed) ? [...publicUrls, relayed] : publicUrls;
	};
	const warnRefusal = throttledRefusalWarning((message, error) => log.warn(message, error));
	const accessRoutes = createAccessRoutes({
		onChanged: publishAccessChanged,
		onRevoked: endAccessAfterReply,
		publicUrls: currentPublicUrls,
	});
	const tailnetIdentifier = createTailnetIdentifier(options.tailscale ?? createLocalApi());
	const tailnetAttribution = {
		identifier: tailnetIdentifier,
		behindProxy,
		onChanged: publishAccessChanged,
	};
	const sideConnections = new Set<SideConnection>();
	const gatewayAccess = options.gateway ? createGatewayAccess(options.gateway) : null;

	const handle = async (req: Request, url: URL, from: AccessRequest): Promise<Response> => {
		if (url.pathname.startsWith(ACCESS_ROUTE)) return accessRoutes.serve(req, url, from);
		const refused = refusedRoute(from.principal, url, req.method);
		if (refused) return refused;
		if (url.pathname === "/health") {
			return new Response("ok");
		}
		if (url.pathname.startsWith(IMAGES_ROUTE)) {
			return req.method === "GET" || req.method === "HEAD"
				? serveImage(url.pathname)
				: new Response("method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
		}
		if (url.pathname.startsWith(FILES_PREFIX)) {
			return serveWorktreeFile(url.pathname, url.searchParams.get("maxBytes"));
		}
		if (url.pathname.startsWith(BLOB_PREFIX)) {
			return serveBlob(url.pathname, req.signal);
		}
		if (url.pathname.startsWith(USER_FONTS_ROUTE)) {
			return serveUserFonts(req, url.pathname);
		}
		if (url.pathname.startsWith(EXTENSION_ASSETS_ROUTE)) {
			return serveExtensionAsset(req, url.pathname);
		}
		if (url.pathname.startsWith(CHAT_ATTACHMENTS_ROUTE)) {
			return serveChatAttachments(req, url);
		}
		if (url.pathname.startsWith(WORKSPACE_VIEW_ROUTE)) {
			return serveWorktreeView(req.method, url);
		}
		if (staticDir) {
			return serveStatic(url.pathname, staticDir);
		}
		return new Response("not found", { status: 404 });
	};

	let presenceChanged: (sessionId: string, viewers: PresenceViewer[]) => void = () => {};
	const presence = createPresence({
		changed: (sessionId, viewers) => presenceChanged(sessionId, viewers),
	});
	setGuestApprovalStore({
		has: (sessionId, personId) => peopleState().guestApprovals.has(sessionId, personId),
		allow: (sessionId, personId) => peopleState().guestApprovals.allow(sessionId, personId),
		forgetSession: (sessionId) => peopleState().guestApprovals.forgetSession(sessionId),
	});
	setClientViewHost({
		presence: (clientKey, principal, sessionId, typing) =>
			presence.update(clientKey, viewerOf(principal), sessionId, typing),
		interest: (clientKey, sessionIds) => {
			const client = clients.get(clientKey);
			if (!client) return;
			if (sessionIds === null) delete client.data.interest;
			else client.data.interest = new Set(sessionIds);
		},
	});

	/** What a connection leaves behind ends with it, whether it closed or a newer one took its client key. */
	const forgetConnection = (clientKey: string): void => {
		terminalBackpressured.delete(clientKey);
		hostSearch().cancelText(clientKey);
		presence.drop(clientKey);
	};

	const wire: ClientLifecycle = {
		open(client) {
			if (!isCurrentPrincipal(peopleState(), client.data.principal)) {
				client.close();
				return;
			}
			const replaced = clients.attach(client);
			client.data.held = new HeldSnapshots({
				quarantined: () => client.data.slowSince !== undefined,
				getBufferedAmount: () => client.getBufferedAmount(),
				send: (frame) =>
					sendOrQuarantine(client, frame, `${WS_CHANNELS.piEvent} push`, warnSlowConsumer),
			});
			if (replaced) {
				forgetConnection(client.data.clientKey);
				replaced.close();
			}
			const pendingReap = reapTimers.get(client.data.clientKey);
			if (pendingReap !== undefined) {
				clearTimeout(pendingReap);
				reapTimers.delete(client.data.clientKey);
			}
			client.subscribe(WS_CHANNELS.piEvent);
			client.subscribe(WS_CHANNELS.piExtensionUi);
			client.subscribe(WS_CHANNELS.sessionCreated);
			client.subscribe(WS_CHANNELS.sessionDeleted);
			client.subscribe(WS_CHANNELS.sessionResourcesChanged);
			client.subscribe(WS_CHANNELS.sessionState);
			client.subscribe(WS_CHANNELS.providerLogin);
			client.subscribe(WS_CHANNELS.providerChanged);
			client.subscribe(WS_CHANNELS.projectUpdated);
			client.subscribe(WS_CHANNELS.terminalTabs);
			client.subscribe(WS_CHANNELS.workspaceCreated);
			client.subscribe(WS_CHANNELS.workspaceUpdated);
			client.subscribe(WS_CHANNELS.workspaceRemoved);
			client.subscribe(WS_CHANNELS.workspaceFsChanged);
			client.subscribe(WS_CHANNELS.workspaceArtifactsChanged);
			if (client.data.protocolVersion >= WORKSPACE_CREATION_PROTOCOL_VERSION) {
				client.subscribe(WS_CHANNELS.workspaceCreationChanged);
				client.subscribe(WS_CHANNELS.workspaceCreationRemoved);
			}
			if (client.data.protocolVersion >= CONTINUATION_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.chatContinuation);
			client.subscribe(WS_CHANNELS.settingsChanged);
			if (hostUpdate) client.subscribe(WS_CHANNELS.hostUpdateAvailable);
			client.subscribe(WS_CHANNELS.reviewChanged);
			client.subscribe(WS_CHANNELS.reviewFailed);
			client.subscribe(WS_CHANNELS.turnChanged);
			if (client.data.protocolVersion >= MCP_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.mcpStatus);
			if (client.data.protocolVersion >= LOCALES_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.localesChanged);
			if (client.data.protocolVersion >= USER_THEMES_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.themesChanged);
			if (client.data.protocolVersion >= PI_PACKAGES_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.packagesChanged);
			if (client.data.protocolVersion >= INSTALLED_EXTENSIONS_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.extensionsChanged);
			if (client.data.protocolVersion >= FONTS_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.fontsChanged);
			const speech = client.data.protocolVersion >= SPEECH_PROTOCOL_VERSION;
			if (speech) client.subscribe(WS_CHANNELS.speechChanged);
			if (client.data.protocolVersion >= ACCESS_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.accessChanged);
			if (client.data.protocolVersion >= SHARE_PROTOCOL_VERSION)
				client.subscribe(WS_CHANNELS.presenceChanged);
			const hostPlatform: HostPlatform =
				process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";
			const setupCapture = additionalCapture();
			const chats = seesChats(client.data.protocolVersion);
			const { principal } = client.data;
			const welcome: ServerWelcome = {
				protocolVersion: PROTOCOL_VERSION,
				hostPlatform,
				projects: listProjects().filter(
					(project) =>
						(chats || !isChatsContainer(project)) &&
						sees(principal, { kind: "project", id: project.id }),
				),
				recentProjects: readsHost(principal)
					? listRecentProjects().filter((project) => !isChatsContainer(project))
					: [],
				config: getConfig(),
				access: { principal: summaryOf(peopleState(), client.data.principal) },
				...(client.data.pings ? { pings: true } : {}),
				...(speech ? { speech: speechStatus() } : {}),
				...(appVersion ? { appVersion } : {}),
				...(hostUpdateNotice ? { hostUpdate: hostUpdateNotice } : {}),
			};
			setupObservation.observe(setupCapture, {
				project_present: welcome.projects.some((project) => !isChatsContainer(project))
					? "yes"
					: "no",
			});
			const welcomeFrame = JSON.stringify({ channel: WS_CHANNELS.serverWelcome, data: welcome });
			announceLargeFrame(
				client,
				welcomeFrame,
				client.data.protocolVersion >= CONNECTION_PING_PROTOCOL_VERSION,
			);
			const welcomeStatus = client.send(welcomeFrame);
			const welcomeDelivery = terminalDeliveryForSendStatus(welcomeStatus);
			if (welcomeDelivery === "unavailable") {
				client.close();
				return;
			}
			if (welcomeDelivery === "backpressured") {
				terminalBackpressured.add(client.data.clientKey);
			}
			detachClientTerminals(client.data.clientKey, (id) =>
				canReach(principal, "execute", { kind: "workspace", id }, resourceLocator),
			);
			resumeClientTerminals(client.data.clientKey);
			redeliverInvitation(client.data.clientKey);
		},
		async message(client, raw) {
			let req: unknown;
			try {
				req = JSON.parse(raw);
			} catch {
				return;
			}
			if (typeof req !== "object" || req === null) return;
			if ("ping" in req) {
				sendOrQuarantine(client, PONG, "pong", warnSlowConsumer);
				return;
			}
			if ("ack" in req && Array.isArray(req.ack)) {
				abandonmentReports.record(
					requestReplays.acknowledge(client.data.clientKey, req.ack.filter(isRequestId)),
				);
				return;
			}
			if ("resume" in req && Array.isArray(req.resume)) {
				abandonmentReports.record(
					requestReplays.retain(client.data.clientKey, req.resume.filter(isRequestId)),
				);
				return;
			}
			if (
				!("id" in req) ||
				typeof req.id !== "string" ||
				!("method" in req) ||
				typeof req.method !== "string"
			) {
				return;
			}
			const requestId = req.id;
			const method = req.method;
			const methodDiagnostic = requestMethodDiagnostic(method);
			const params = "params" in req ? req.params : undefined;
			const sessionId = "sessionId" in req ? req.sessionId : undefined;
			const fingerprint = createHash("sha256")
				.update(JSON.stringify([method, params, sessionId ?? null]))
				.digest("hex");
			log.debug(`ws ${methodDiagnostic}`);
			try {
				const response = await requestReplays.run(
					client.data.clientKey,
					requestId,
					`${client.data.principal.id} ${fingerprint}`,
					async () => {
						try {
							const { clientKey, protocolVersion, principal } = client.data;
							const result = await receivedSends.run(
								method,
								{ clientKey, id: requestId, fingerprint },
								() =>
									handleRequest(method, params, {
										clientKey,
										protocolVersion,
										principal,
										...(hostUpdate ? { runHostUpdate: requestHostUpdate } : {}),
									}),
							);
							return JSON.stringify({ id: requestId, ok: true, result });
						} catch (err) {
							log.debug(`ws ${methodDiagnostic} failed`);
							reportError(err, requestErrorReport(method));
							return failureReply(requestId, err);
						}
					},
					methodDiagnostic,
					() => {
						authorize(client.data.principal, method, params, resourceLocator);
						authorizeDialogReply(client.data.principal, method, params);
						authorizeFileChange(client.data.principal, method, params);
					},
				);
				sendOrQuarantine(client, response, `${methodDiagnostic} reply`, warnSlowConsumer);
			} catch (err) {
				if (err instanceof RequestReplayOverflowError && err.load) {
					log.warn(`replay namespace full; held requests: ${formatReplayLoad(err.load)}`);
					reportError(err, requestErrorReport(heaviestReplayMethod(err.load) ?? method));
				}
				sendOrQuarantine(
					client,
					failureReply(requestId, err),
					`${methodDiagnostic} reply`,
					warnSlowConsumer,
				);
			}
		},
		drain(client) {
			if (settleSlowConsumer(client) !== "healthy") return;
			if (!clients.isCurrent(client)) return;
			if (!terminalsMayResume(client.data.held?.drain())) return;
			terminalBackpressured.delete(client.data.clientKey);
			resumeClientTerminals(client.data.clientKey);
		},
		close(client) {
			client.data.held?.clear();
			const { clientKey } = client.data;
			if (stopping) return;
			if (clients.detach(client)) forgetConnection(clientKey);
			if (clients.has(clientKey) || reapTimers.has(clientKey)) return;
			armClientReap(clientKey);
		},
	};

	const channelServing: ChannelServing = {
		release: { version: appVersion ?? "source", protocolVersion: PROTOCOL_VERSION },
		outboundLimitBytes: outboundBufferLimitBytes,
		wire,
		connections: sideConnections,
		prepareWire: () => refreshRecentProjectFolders(RECENT_FOLDER_CHECK_BUDGET_MS),
		handle: (request, principal, address) =>
			handle(request, new URL(request.url), { principal, address, cookies: null }),
		update: (principal) => {
			try {
				authorize(principal, "host.update", {}, resourceLocator);
			} catch {
				return Promise.resolve({ ok: false, error: "unavailable" });
			}
			return updateHostForDevice();
		},
	};

	const route = async (incoming: Incoming): Promise<Response | undefined> => {
		const { req, url, address, headers, peer, cookies } = incoming;
		const access = url.pathname.startsWith(ACCESS_ROUTE);
		const refusal = incoming.guard(
			headers,
			url.pathname === "/ws" ||
				url.pathname === SPEECH_SOCKET_ROUTE ||
				(access && req.method !== "GET" && req.method !== "HEAD"),
		);
		if (refusal) {
			warnRefusal(refusal.code);
			return refusalResponse(refusal);
		}
		const signed = gatewayAccess?.signedPerson(req, url, incoming.via);
		if (signed === null) return new Response("unauthorized", { status: 401 });
		if (gatewayAccess && signed !== undefined && url.pathname === GATEWAY_MODELS_ROUTE) {
			return gatewayAccess.serveModels(req, signed);
		}
		if (gatewayAccess && signed !== undefined && url.pathname === GATEWAY_GUEST_ROUTE) {
			return gatewayAccess.serveGuest(req, url, signed);
		}
		if (url.pathname === CHANNEL_ROUTE) {
			if (!channelHandshakes.hit(address)) return tooManyHandshakes();
			return incoming.upgrade({ route: "channel" })
				? undefined
				: new Response("ws upgrade failed", { status: 400 });
		}
		const resolveAccess = async (): Promise<RequestAccess> =>
			gatewayAccess && signed !== undefined
				? gatewayAccess.access(signed)
				: requestAccess(req, url, cookies, peer, tailnetAttribution);
		const redirect = ownerRedirect(req, url, cookies);
		if (redirect) return redirect;
		const view = viewTokenPrincipal(url);
		const resolved = view ? { principal: view } : await resolveAccess();
		const { principal } = resolved;
		if (url.pathname === "/ws" || url.pathname === SPEECH_SOCKET_ROUTE) {
			if (principal.kind === "anonymous") {
				return new Response("unauthorized", { status: 401 });
			}
			const refused = refusedRoute(principal, url, req.method);
			if (refused) return refused;
		}
		if (url.pathname === "/ws") {
			await refreshRecentProjectFolders(RECENT_FOLDER_CHECK_BUDGET_MS);
			const { principal: admitted } = await resolveAccess();
			if (admitted.kind === "anonymous") return new Response("unauthorized", { status: 401 });
			const data = clientDataOf(url.searchParams, admitted);
			const pings = data.protocolVersion >= CONNECTION_PING_PROTOCOL_VERSION;
			return incoming.upgrade({ route: "wire", client: { ...data, pings } })
				? undefined
				: new Response("ws upgrade failed", { status: 400 });
		}
		if (url.pathname === SPEECH_SOCKET_ROUTE) {
			const protocolVersion = clientProtocolVersion(url.searchParams.get("protocol"));
			if (protocolVersion < SPEECH_PROTOCOL_VERSION) {
				return new Response("speech needs a newer client", { status: 400 });
			}
			return incoming.upgrade({ route: "speech", principal })
				? undefined
				: new Response("ws upgrade failed", { status: 400 });
		}
		return handle(req, url, { ...resolved, address, cookies });
	};

	const server = await listen<SocketData>({
		port,
		hostname: host,
		...(tls ? { tls } : {}),
		...(socket ? { socket } : {}),
		fetch(req, srv, via) {
			const peer = srv.requestIP(req);
			const { url, address, headers } = forwardedRequest(req, peer?.address, behindProxy);
			return route({
				req,
				url,
				address,
				headers,
				guard: guardRequest,
				peer,
				cookies: accessCookieNames(srv.port ?? port),
				via,
				upgrade: (data) => srv.upgrade(req, { data }),
			});
		},
		websocket: {
			maxPayloadLength: WS_MAX_FRAME_BYTES,
			backpressureLimit: outboundBufferLimitBytes,
			open(ws) {
				const { data } = ws;
				if (data.route === "channel") {
					data.transport = new ServerSocketTransport(ws);
					void serveChannel(data.transport, channelServing);
					return;
				}
				if (data.route === "speech") {
					if (!isCurrentPrincipal(peopleState(), data.principal)) {
						ws.close();
						return;
					}
					data.connection = {
						principal: data.principal,
						relay: createSpeechRelay(ws),
						close: () => ws.close(),
					};
					sideConnections.add(data.connection);
					return;
				}
				data.host = socketClient(ws, data.client);
				wire.open(data.host);
			},
			async message(ws, message) {
				const { data } = ws;
				if (data.route === "channel") {
					data.transport?.received(message);
					return;
				}
				if (data.route === "speech") {
					data.connection?.relay.message(message);
					return;
				}
				if (data.host) {
					await wire.message(data.host, typeof message === "string" ? message : message.toString());
				}
			},
			drain(ws) {
				const { data } = ws;
				if (data.route === "wire" && data.host) wire.drain(data.host);
			},
			close(ws, code) {
				const { data } = ws;
				if (data.route === "channel") {
					data.transport?.closed(code);
					return;
				}
				if (data.route === "speech") {
					if (data.connection) {
						data.connection.relay.close();
						sideConnections.delete(data.connection);
					}
					return;
				}
				if (data.host) wire.close(data.host);
			},
		},
	});

	onFailure(() => server.stop(true));
	if (mintClaimToken(peopleState())) log.info("this host has no owner yet; a claim link is ready");

	const relayedServing: RelayedServing = {
		channel: channelServing,
		guard: relayGuard,
		admitChannel: (address) => channelHandshakes.hit(address),
		signedIn: isSignedIn,
		route,
	};
	relayHosting = createRelayHosting({
		name: () => peopleState().hostName,
		keys: () => peopleState().channelKey.keys(),
		onStream: (stream, assignment) => serveRelayStream(stream, assignment, relayedServing),
		onChange: () => {
			publishAccessChanged();
			const link = relayHosting?.status() ?? null;
			for (const listener of relayListeners) listener(link);
		},
		...(options.relayLink ? { link: options.relayLink } : {}),
		...(options.relayConnect ? { connect: options.relayConnect } : {}),
	});

	const hosting = relayHosting;
	onFailure(() => hosting.stop());

	let relay: RunningRelay | null = null;
	if (options.relay) {
		const relayOptions = options.relay;
		const running = await startRelay({
			dir: relayDir(),
			publicHost: relayOptions.publicHost,
			port: relayOptions.port,
			hostPorts: relayOptions.hostPorts,
			secure: tls !== undefined,
			...(relayOptions.limits ? { limits: relayOptions.limits } : {}),
			listen: (relayPort, handlers) => {
				const listener = certifiedServer({
					port: relayPort,
					hostname: host,
					certificates: tls?.certificates ?? null,
					...handlers,
				});
				return { port: listener.port ?? relayPort, stop: listener.stop };
			},
		});
		relay = running;
		onFailure(() => running.stop());
	}

	const closeConnections = (matches: (principal: Principal) => boolean): void => {
		for (const client of [...clients.all()]) {
			if (matches(client.data.principal)) client.close();
		}
		for (const connection of [...sideConnections]) {
			if (matches(connection.principal)) connection.close();
		}
	};
	const lapseTimer = setInterval(() => closeConnections((p) => hasLapsed(p)), LAPSE_CHECK_MS);
	onFailure(() => clearInterval(lapseTimer));

	const backpressureReconciler = setInterval(() => {
		for (const client of clients.all()) {
			if (settleSlowConsumer(client) === "healthy") client.data.held?.drain();
			else client.data.held?.clear();
		}
		const drained = drainedClientKeys(terminalBackpressured, (clientKey) =>
			clients.get(clientKey)?.getBufferedAmount(),
		);
		for (const clientKey of drained) {
			log.warn(
				`terminal backpressure latch lifted by reconciler, drain never arrived (${clientKey})`,
			);
			terminalBackpressured.delete(clientKey);
			resumeClientTerminals(clientKey);
		}
	}, BACKPRESSURE_RECONCILE_MS);
	onFailure(() => clearInterval(backpressureReconciler));

	const fanOut = (
		channel: string,
		admits: (socket: HostClient) => boolean,
		deliver: (socket: HostClient) => void,
	): void => {
		for (const client of clients.all()) {
			if (client.isSubscribed(channel) && admits(client)) deliver(client);
		}
	};

	const pushTo =
		(channel: string, frame: string, afterSession?: string) =>
		(socket: HostClient): void => {
			if (afterSession !== undefined && socket.data.held?.barrier(afterSession) === false) return;
			sendOrQuarantine(socket, frame, `${channel} push`, warnSlowConsumer);
		};

	interface PublishScope {
		workspaceId?: string;
		projectId?: string;
		sessionId?: string;
		belowProtocol?: number;
		/** Only principals whose host grant reaches this level hear it. */
		access?: MethodAccess;
		/** A catalog entry: whoever sees it in a catalog hears it, not only those who read it. */
		catalog?: true;
		/** Names no resource and reveals none: any principal with a live grant hears it. */
		shared?: true;
	}

	/** The resource a push is about, most specific first; none for a host-wide push. */
	const resourceOf = (scope: PublishScope): AccessResource | null =>
		scope.sessionId !== undefined
			? { kind: "session", id: scope.sessionId }
			: scope.workspaceId !== undefined
				? { kind: "workspace", id: scope.workspaceId }
				: scope.projectId !== undefined
					? { kind: "project", id: scope.projectId }
					: null;

	/** Whether the principal may hear a push about the scope, by the same grants a request naming it passes. */
	const hears = (principal: Principal, scope: PublishScope): boolean => {
		if (scope.access !== undefined) return hasHostAccess(principal, scope.access);
		if (hasHostAccess(principal, "read")) return true;
		const resource = resourceOf(scope);
		if (!resource) return scope.shared === true && holdsGrant(principal, "read");
		return scope.catalog ? sees(principal, resource) : reads(principal, resource);
	};

	const admitsScope = (scope: PublishScope): ((socket: HostClient) => boolean) => {
		const aboutChats =
			(scope.workspaceId !== undefined && isChatWorkspaceId(scope.workspaceId)) ||
			(scope.projectId !== undefined && isChatsContainerId(scope.projectId));
		const floor = scope.belowProtocol ?? 0;
		return ({ data: { protocolVersion, principal } }) =>
			protocolVersion >= floor &&
			(!aboutChats || seesChats(protocolVersion)) &&
			hears(principal, scope);
	};

	const publishScoped = (
		channel: string,
		data: unknown,
		scope: PublishScope = {},
		afterSession?: string,
	) => {
		fanOut(
			channel,
			admitsScope(scope),
			pushTo(channel, JSON.stringify({ channel, data }), afterSession),
		);
	};

	const publishHostUpdate = (notice: HostUpdateNotice): void => {
		if (!hostUpdateActive) return;
		hostUpdateNotice = notice;
		publishScoped(WS_CHANNELS.hostUpdateAvailable, notice);
	};

	const clearHostUpdateTimer = (): void => {
		if (hostUpdateTimer !== undefined) clearInterval(hostUpdateTimer);
		hostUpdateTimer = undefined;
	};

	const hostUpdateBlocksDiscovery = (): boolean =>
		hostUpdateNotice?.status === "running" || hostUpdateNotice?.status === "succeeded";

	const checkForHostUpdate = (): Promise<void> => {
		hostUpdateCheck ??= discoverHostUpdate().finally(() => {
			hostUpdateCheck = undefined;
		});
		return hostUpdateCheck;
	};

	const discoverHostUpdate = async (): Promise<void> => {
		if (!hostUpdate || !hostUpdateActive || hostUpdateBlocksDiscovery()) return;
		try {
			const result = await hostUpdate.check();
			if (!hostUpdateActive || hostUpdateBlocksDiscovery()) return;
			if (result && !sameHostUpdateRelease(hostUpdateNotice, result)) {
				publishHostUpdate({
					currentVersion: result.currentVersion,
					availableVersion: result.availableVersion,
					channel: result.channel,
					status: "available",
				});
			}
		} catch {}
	};

	requestHostUpdate = (): void => {
		if (!hostUpdate || !hostUpdateActive || !hostUpdateNotice) {
			throw new Error("Host update is unavailable.");
		}
		if (hostUpdateNotice.status === "running" || hostUpdateNotice.status === "succeeded") {
			return;
		}
		publishHostUpdate({ ...hostUpdateNotice, status: "running" });
		hostUpdateRun = (async () => {
			try {
				await hostUpdate.run();
				if (!hostUpdateActive || hostUpdateNotice?.status !== "running") return;
				publishHostUpdate({ ...hostUpdateNotice, status: "succeeded" });
				clearHostUpdateTimer();
			} catch {
				if (!hostUpdateActive || hostUpdateNotice?.status !== "running") return;
				publishHostUpdate({ ...hostUpdateNotice, status: "failed" });
			}
		})();
	};

	/** A device of another release cannot use this host at all, so for it an update includes the restart. */
	const updateHostForDevice = async (): Promise<HostUpdateAnswer> => {
		await checkForHostUpdate();
		if (!hostUpdate || !hostUpdateActive || !hostUpdateNotice) {
			return { ok: false, error: "unavailable" };
		}
		requestHostUpdate();
		await hostUpdateRun;
		if (hostUpdateNotice.status !== "succeeded") return { ok: false, error: "failed" };
		const { restart } = hostUpdate;
		if (restart?.by === "self" && !hostRestarting) {
			hostRestarting = true;
			setTimeout(restart.end, HOST_RESTART_DELAY_MS);
		}
		return { ok: true, restart: restart?.by ?? "manual" };
	};

	const stopHostUpdateChecks = (): void => {
		hostUpdateActive = false;
		clearHostUpdateTimer();
	};

	presenceChanged = (sessionId, viewers) => {
		const workspaceId = getSessionAttribution(sessionId);
		publishScoped(
			WS_CHANNELS.presenceChanged,
			{ sessionId, viewers },
			{
				...(workspaceId !== undefined ? { workspaceId } : {}),
				sessionId,
				belowProtocol: SHARE_PROTOCOL_VERSION,
			},
		);
	};

	const pushHost = createPushHost({
		fetch: push?.fetch ?? fetch,
		subject: push?.subject ?? vapidSubject(publicUrls),
		people: () => peopleDevices(peopleState()),
		canRead: canReadSession,
		projectOf: (workspaceId) => getWorkspace(workspaceId).projectId,
	});
	setPushHost(pushHost);

	setAccessWireHost({
		behindProxy,
		tailscaleStatus: tailnetIdentifier.status,
		get publicUrls() {
			return currentPublicUrls();
		},
		relay: {
			status: () => relayHosting?.status() ?? null,
			link: (url, token) => {
				if (!relayHosting) throw new Error("The host is stopping.");
				relayHosting.link(url, token);
			},
			unlink: () => relayHosting?.unlink(),
			unpair: async () => {
				if (!relayHosting) throw new Error("The host is stopping.");
				await relayHosting.unpair();
			},
		},
		publish: () => {
			const admins = admitsScope({ belowProtocol: ACCESS_PROTOCOL_VERSION, access: "admin" });
			if (![...clients.all()].some(admins)) return;
			publishScoped(WS_CHANNELS.accessChanged, currentAccessState(), {
				belowProtocol: ACCESS_PROTOCOL_VERSION,
				access: "admin",
			});
		},
		close: closeConnections,
	});

	setTerminalPublisher((clientKey, channel, data) => {
		if (terminalBackpressured.has(clientKey)) return "unavailable";
		const ws = clients.get(clientKey);
		if (!ws || ws.data.slowSince !== undefined) return "unavailable";
		try {
			const frame = JSON.stringify({ channel, data });
			announceLargeFrame(ws, frame);
			const delivery = terminalDeliveryForSendStatus(ws.send(frame));
			if (delivery !== "delivered") terminalBackpressured.add(clientKey);
			return delivery;
		} catch {
			terminalBackpressured.add(clientKey);
			ws.close();
			return "unavailable";
		}
	});

	setSearchTextPublisher((clientKey, batch) => {
		const ws = clients.get(clientKey);
		if (!ws || ws.data.protocolVersion < TEXT_SEARCH_PROTOCOL_VERSION) return;
		sendOrQuarantine(
			ws,
			JSON.stringify({ channel: WS_CHANNELS.searchTextResults, data: batch }),
			`${WS_CHANNELS.searchTextResults} push`,
			warnSlowConsumer,
		);
	});

	setFeedbackPublisher((clientKey) => {
		const ws = clients.get(clientKey);
		if (!ws || ws.data.protocolVersion < FEEDBACK_SURVEY_PROTOCOL_VERSION) return false;
		return (
			sendOrQuarantine(
				ws,
				JSON.stringify({ channel: WS_CHANNELS.feedbackInterview, data: {} }),
				`${WS_CHANNELS.feedbackInterview} push`,
				warnSlowConsumer,
			) !== "dropped"
		);
	});

	const githubStarSocket = (clientKey: string) => {
		const ws = clients.get(clientKey);
		return ws && ws.data.protocolVersion >= GITHUB_STAR_PROTOCOL_VERSION ? ws : undefined;
	};
	setGithubStarPublisher({
		canAsk: (clientKey) => githubStarSocket(clientKey) !== undefined,
		ask: (clientKey, ask) => {
			const ws = githubStarSocket(clientKey);
			if (!ws) return false;
			return (
				sendOrQuarantine(
					ws,
					JSON.stringify({ channel: WS_CHANNELS.feedbackGithubStar, data: ask }),
					`${WS_CHANNELS.feedbackGithubStar} push`,
					warnSlowConsumer,
				) !== "dropped"
			);
		},
	});

	setSkillAdmissionResolver((workspaceId) => {
		try {
			const { projectId, skillOverrides } = getWorkspace(workspaceId);
			const project = getProjects().find((p) => p.id === projectId);
			return admissionContextFor(project, skillOverrides ?? {}, getConfig().otherAgentSkills);
		} catch {
			return admissionContextFor(undefined, {}, getConfig().otherAgentSkills);
		}
	});

	setMcpPolicyResolver((workspaceId) => {
		try {
			const { projectId } = getWorkspace(workspaceId);
			return mcpPolicyOf(getProjects().find((p) => p.id === projectId));
		} catch {
			return mcpPolicyOf(undefined);
		}
	});
	setMcpToolGrantWriter((workspaceId, server, target, tool) => {
		grantProjectMcpTool(getWorkspace(workspaceId).projectId, server, target, tool);
	});

	setSubagentEnabledResolver((name) => !getConfig().disabledSubagents.includes(name));
	setSubagentsEnabledResolver((workspaceId) => {
		try {
			return resolveSubagentsEnabled(getConfig().subagentsEnabled, getWorkspace(workspaceId));
		} catch {
			return false;
		}
	});

	setSubagentConcurrencyResolver((workspaceId) => {
		const globalDefault = getConfig().subagentMaxConcurrent;
		try {
			return resolveSubagentMaxConcurrent(globalDefault, getWorkspace(workspaceId));
		} catch {
			return resolveSubagentMaxConcurrent(globalDefault, undefined);
		}
	});

	setAgentReviewEnabledResolver(
		(workspaceId) => !isChatWorkspaceId(workspaceId) && getConfig().agentReviewEnabled !== false,
	);
	setSpecsEnabledResolver((workspaceId) => !isChatWorkspaceId(workspaceId));

	setDisabledExtensionsResolver(() => new Set(getConfig().disabledExtensions));
	setArtifactFileCheck(checkArtifactFiles);
	setExtensionSettingsResolver(() => getConfig().extensionSettings ?? {});

	setProjectPublisher((project) => {
		const capture = additionalCapture();
		if (capture) {
			try {
				setupObservation.observe(capture, {
					project_present: listProjects().some((candidate) => !isChatsContainer(candidate))
						? "yes"
						: "no",
				});
			} catch {}
		}
		publishScoped(WS_CHANNELS.projectUpdated, project, { projectId: project.id, catalog: true });
	});

	setTerminalTabsPublisher((workspaceId, tabs) => {
		const data: TerminalTabsPush = { workspaceId, tabs };
		publishScoped(WS_CHANNELS.terminalTabs, data, { workspaceId });
	});

	interruptWorkspaceCreations();
	setProjectPathGuard((path) => {
		if (creationOwnsPath(path))
			throw new Error("This folder belongs to a workspace ThinkRail is still creating");
	});
	setWorkspaceCreationHandoff(workspaceCreationHandoff);
	setWorktreeDirectoryResolver(() => getConfig().worktreeDirectory);
	void replayPendingHandoffs().catch((err) => log.warn("replaying workspace handoffs failed", err));
	setWorkspaceCreationPublisher((event) => {
		const channel =
			event.kind === "changed"
				? WS_CHANNELS.workspaceCreationChanged
				: WS_CHANNELS.workspaceCreationRemoved;
		publishScoped(channel, event.kind === "changed" ? event.creation : event.removed);
	});

	const publishWorkspaceEvent = (event: WorkspaceLifecycleEvent) => {
		const channel =
			event.kind === "created"
				? WS_CHANNELS.workspaceCreated
				: event.kind === "updated"
					? WS_CHANNELS.workspaceUpdated
					: WS_CHANNELS.workspaceRemoved;
		if (event.kind === "removed") {
			publishScoped(
				channel,
				{ projectId: event.projectId, id: event.id },
				{ projectId: event.projectId, catalog: true },
			);
			return;
		}
		const { workspace } = event;
		const full = JSON.stringify({ channel, data: workspace });
		fanOut(
			channel,
			admitsScope({ workspaceId: workspace.id, projectId: workspace.projectId, catalog: true }),
			(socket) => {
				const shown = workspaceFor(socket.data.principal, workspace);
				const frame = shown === workspace ? full : JSON.stringify({ channel, data: shown });
				pushTo(channel, frame)(socket);
			},
		);
	};
	setWorkspacePublisher(publishWorkspaceEvent);
	setChatPublishers({
		project: (project) =>
			publishScoped(WS_CHANNELS.projectUpdated, project, { projectId: project.id, catalog: true }),
		workspace: publishWorkspaceEvent,
		removed: (projectId, id) =>
			publishScoped(WS_CHANNELS.workspaceRemoved, { projectId, id }, { projectId, catalog: true }),
	});

	const publishFsChanged = (payload: WorkspaceFsChangedPayload) => {
		publishScoped(WS_CHANNELS.workspaceFsChanged, payload, { workspaceId: payload.workspaceId });
		reanchorWorkspace(payload.workspaceId);
		noteArtifactPathsChanged(payload.workspaceId, payload.paths, payload.truncated);
		const changedRoot = loadWorkspaces().find((w) => w.id === payload.workspaceId)?.worktreePath;
		if (changedRoot) hostSearch().invalidateRoot(changedRoot);
		if (
			payload.truncated ||
			payload.paths.some((path) => path === ".pi" || path.startsWith(".pi/"))
		) {
			void reconcileMcpSessions(liveSessionIdsOf(payload.workspaceId));
		}
		if (
			payload.truncated ||
			payload.paths.some((path) => path === ".pi" || path === ".pi/settings.json")
		) {
			const workspace = listAllWorkspaceRecords().find((ws) => ws.id === payload.workspaceId);
			const trusted =
				workspace &&
				getProjects().find((project) => project.id === workspace.projectId)?.piResourceTrust ===
					"granted";
			if (workspace && trusted) handleProjectPiSettingsChanged(workspace.worktreePath);
		}
	};
	primeUserPiSettings();
	for (const workspace of listAllWorkspaceRecords()) primeProjectPiSettings(workspace.worktreePath);
	setPiPackagesPublisher(() => publishScoped(WS_CHANNELS.packagesChanged, {}));
	const stopUserMcpWatch = watchUserMcpConfig({ onSettingsChanged: handlePiSettingsFileChanged });
	const stopInstalledExtensions = startInstalledExtensions({
		dataDir: dataDir(),
		npmCommand: piNpmCommand,
		hostExtensionNames: HOST_BUILTIN_EXTENSION_NAMES,
		hostToolFactories: HOST_INLINE_FACTORIES,
		onChange: () => {
			releaseDisabledExtensionQueries();
			refreshInstalledExtensions();
			publishPiPackagesChanged();
			publishScoped(WS_CHANNELS.extensionsChanged, {}, { shared: true });
		},
	});
	const nudge = (channel: WsChannel) => () => publishScoped(channel, {}, { shared: true });
	const stopLocalesWatch = watchLocalLocales({ onChange: nudge(WS_CHANNELS.localesChanged) });
	const stopThemesWatch = watchUserThemes({ onChange: nudge(WS_CHANNELS.themesChanged) });
	const stopFontsWatch = watchUserFonts({ onChange: nudge(WS_CHANNELS.fontsChanged) });
	setSpeechPublisher((status) => publishScoped(WS_CHANNELS.speechChanged, status));
	void initSpeech().catch((err) => log.warn("voice input state could not be read", err));
	setWatchPublisher(publishFsChanged);
	setSkillPathClassifier(isProjectSkillPath);
	setIgnoredPathsResolver((worktreePath, paths) =>
		ignoredPaths(
			worktreePath,
			paths.filter((path) => !mayHoldProjectSkills(path) && !onScratchDirPath(path)),
		),
	);
	setFsNudgePublisher(publishFsChanged);

	setWatchStartedPublisher(seedWorkspaceHead);
	setRepoMetaPublisher((workspaceId) => {
		recordWorkspaceHead(workspaceId);
		syncWorkspaceBranch(workspaceId);
		const workspace = loadWorkspaces().find((w) => w.id === workspaceId);
		if (workspace) forgetOpenBranchReview(workspace.worktreePath);
		publishFsChanged({ workspaceId, paths: [], truncated: false, skillChange: "none" });
	});

	setReviewPublisher((payload) => {
		publishScoped(WS_CHANNELS.reviewChanged, markClientStale(payload, payload.workspaceId), {
			workspaceId: payload.workspaceId,
		});
	});
	setReviewFailedPublisher((payload) => {
		publishScoped(WS_CHANNELS.reviewFailed, payload, {
			workspaceId: payload.workspaceId,
			sessionId: payload.sessionId,
		});
	});
	setReviewCommentHandler((sessionId, commentId, note) => {
		const capture = additionalCapture();
		const resolved = resolveCommentFromAgent(sessionId, commentId, note);
		captureReviewCommentResolved(capture, "agent", "resolved");
		return { resolvedBody: resolved.body };
	});
	installRequestReviewSeam();
	setTitleToolHost(titleToolHost);
	setContinueToolHost(continueToolHost);
	setContinuationPublisher((continuation) =>
		publishScoped(WS_CHANNELS.chatContinuation, continuation, {
			workspaceId: continuation.sourceWorkspaceId,
			belowProtocol: CONTINUATION_PROTOCOL_VERSION,
		}),
	);
	setWorkspaceToolsHost(workspaceToolsHost);
	setProjectToolsHost(projectToolsHost);
	reconcilePendingReviewsOnBoot();

	setSettingsPublisher((config, appliedUpdate) => {
		publishScoped(WS_CHANNELS.settingsChanged, config, { shared: true });
		if (applyAdditionalAnalyticsSettings(config, appliedUpdate)) {
			setupObservation.clear();
			runObservation.clear();
			taskObservation.clear();
			void observeCurrentSetup();
		}
		if (
			config.analyticsEnabled &&
			config.analyticsConsentConfirmed &&
			(appliedUpdate.analyticsEnabled === true || appliedUpdate.analyticsConsentConfirmed === true)
		) {
			startAttributionClaim();
		}
		if (appliedUpdate.subagentsEnabled !== undefined) refreshSubagentTools();
		if (appliedUpdate.subagentMaxConcurrent !== undefined) refreshSubagentConcurrency();
		if (appliedUpdate.agentReviewEnabled !== undefined) refreshAgentReviewTool();
		if (appliedUpdate.disabledPackages !== undefined) bumpPackageSwitchGeneration();
		if (appliedUpdate.disabledExtensions !== undefined) releaseDisabledExtensionQueries();
		if (
			appliedUpdate.disabledExtensions !== undefined ||
			appliedUpdate.extensionSettings !== undefined ||
			appliedUpdate.disabledPackages !== undefined
		) {
			refreshExtensionTools();
		}
		if (
			appliedUpdate.disabledPackages !== undefined ||
			appliedUpdate.disabledExtensions !== undefined
		) {
			publishPiPackagesChanged();
		}
		if (appliedUpdate.otherAgentSkills !== undefined) void refreshSkillAdmission();
	});

	setSessionCreatedPublisher((payload: SessionCreatedPayload) => {
		publishScoped(WS_CHANNELS.sessionCreated, payload, {
			workspaceId: payload.workspaceId,
			sessionId: payload.sessionId,
		});
	});

	setSessionStatePublisher((record: SessionStateRecord) => {
		stampSessionActivity(record);
		pushHost.observe(record);
		notePlacement(record.sessionId, record.workspaceId);
		const frame = (shown: SessionStateRecord) =>
			JSON.stringify({ channel: WS_CHANNELS.sessionState, data: shown });
		const full = frame(record);
		let redacted: string | undefined;
		fanOut(
			WS_CHANNELS.sessionState,
			admitsScope({ workspaceId: record.workspaceId, sessionId: record.sessionId }),
			(socket) => {
				const shown = recordFor(socket.data.principal, record);
				let data = full;
				if (shown !== record) {
					redacted ??= frame(shown);
					data = redacted;
				}
				pushTo(WS_CHANNELS.sessionState, data, record.sessionId)(socket);
			},
		);
	});

	setSessionDeletedPublisher((payload: SessionDeletedPayload) => {
		forgetImageSession(payload.sessionId);
		pushHost.forget(payload.sessionId);
		runObservation.forget(payload.sessionId);
		taskObservation.forget(payload.sessionId);
		for (const client of clients.all()) client.data.held?.forgetSession(payload.sessionId);
		publishScoped(WS_CHANNELS.sessionDeleted, payload, {
			workspaceId: payload.workspaceId,
			sessionId: payload.sessionId,
		});
		forgetSessionPlacement(payload.sessionId);
	});

	setMcpLoginPublisher((push, ownerClientKey) => {
		const ws = clients.get(ownerClientKey);
		if (!ws) return;
		sendOrQuarantine(
			ws,
			JSON.stringify({ channel: WS_CHANNELS.providerLogin, data: push }),
			`${WS_CHANNELS.providerLogin} push`,
			warnSlowConsumer,
		);
	});

	setMcpStatusPublisher((snapshot) => {
		publishScoped(WS_CHANNELS.mcpStatus, snapshot, {
			workspaceId: snapshot.workspaceId,
			sessionId: snapshot.sessionId,
		});
	});

	setSessionResourcesPublisher((payload) => {
		publishScoped(WS_CHANNELS.sessionResourcesChanged, payload, {
			workspaceId: payload.workspaceId,
			sessionId: payload.sessionId,
		});
	});

	const turnTracker = new TurnTracker((sessionId) => {
		const workspaceId = getSessionWorkspaceId(sessionId);
		if (!workspaceId || isChatWorkspaceId(workspaceId)) return null;
		try {
			return { workspaceId, worktreePath: getWorkspace(workspaceId).worktreePath };
		} catch {
			return null;
		}
	});
	setTurnPublisher((turn) => {
		publishScoped(WS_CHANNELS.turnChanged, turn, { workspaceId: turn.workspaceId });
	});
	setArtifactsPublisher((workspaceId) => {
		publishScoped(
			WS_CHANNELS.workspaceArtifactsChanged,
			{ workspaceId },
			{ workspaceId, belowProtocol: ARTIFACTS_PROTOCOL_VERSION },
		);
	});
	setSessionPublisher((payload, workspaceId) => {
		runObservation.observe(payload.sessionId, payload.event);
		observeContinuation(payload.sessionId, payload.event);
		void turnTracker.observe(payload.sessionId, payload.event);
		if (payload.event.type === "agent_settled") {
			void refreshReviewAfterAgentSettled(workspaceId).catch((error) =>
				log.warn("settled review refresh failed", error),
			);
		}
		const artifactEvent = artifactSessionEvent(payload.sessionId, payload.event);
		if (artifactEvent) {
			if (artifactEvent.type === "agent_start") void ensureWatch(workspaceId, { prewarm: true });
			void observeArtifactSessionEvent(workspaceId, payload.sessionId, artifactEvent).catch(
				(error) => log.warn("artifacts observation failed", error),
			);
		}
		if (payload.event.type === "tool_execution_start") {
			taskObservation.toolStarted(workspaceId, payload.sessionId, payload.event);
		}
		const frame = JSON.stringify({ channel: WS_CHANNELS.piEvent, data: payload });
		const admits = admitsScope({ workspaceId, sessionId: payload.sessionId });
		fanOut(
			WS_CHANNELS.piEvent,
			(socket) =>
				(socket.data.interest === undefined || socket.data.interest.has(payload.sessionId)) &&
				admits(socket),
			(socket) => {
				if (socket.data.held) socket.data.held.deliver(payload, frame);
				else pushTo(WS_CHANNELS.piEvent, frame)(socket);
			},
		);
		if (isTodoToolEnd(payload.event)) {
			const observeCompletion = taskObservation.toolFinished(payload.sessionId, payload.event);
			if (isChatWorkspaceId(workspaceId)) void observeCompletion();
			else
				void maybeAttachChangeArtifacts(workspaceId, payload.sessionId).then(async () => {
					await observeCompletion();
					await maybeAutoReReview(workspaceId, payload.sessionId);
				});
		}
	});

	setExtUiPublisher((request, audience) => {
		const workspaceId = getSessionAttribution(request.sessionId);
		const aboutChat = workspaceId !== undefined && isChatWorkspaceId(workspaceId);
		const dialog =
			request.kind === "select" ||
			request.kind === "confirm" ||
			request.kind === "input" ||
			request.kind === "editor"
				? request
				: null;
		fanOut(
			WS_CHANNELS.piExtensionUi,
			({ data: { protocolVersion, principal } }) =>
				(!audience ||
					((audience.belowProtocol === undefined || protocolVersion < audience.belowProtocol) &&
						(audience.atLeastProtocol === undefined ||
							protocolVersion >= audience.atLeastProtocol))) &&
				(!aboutChat || seesChats(protocolVersion)) &&
				canReadSession(principal, request.sessionId) &&
				(dialog === null || canAnswerDialog(principal, dialog)),
			pushTo(
				WS_CHANNELS.piExtensionUi,
				JSON.stringify({ channel: WS_CHANNELS.piExtensionUi, data: request }),
				request.sessionId,
			),
		);
	});

	const publishProviderChanged = () => {
		publishScoped(WS_CHANNELS.providerChanged, {}, { shared: true });
	};
	setLoginPublisher((push, generation) => {
		publishScoped(WS_CHANNELS.providerLogin, push, { access: "admin" });
		if (push.frame.kind === "success" && !push.target) publishProviderChanged();
		trackLoginOutcome(push, generation);
	});
	setJbcentralAppliedPublisher(() => {
		track({
			name: "provider_login",
			params: { provider: "jbcentral", method: "central", auth_method: "central" },
		});
	});
	setJbcentralChangedPublisher(publishProviderChanged);
	setLogoutPublisher(publishProviderChanged);
	setModelsFilePublisher(publishProviderChanged);
	setModelListingPublisher(publishProviderChanged);

	const initialConfig = getConfig();
	initializeAnalytics({
		...(appVersion ? { appVersion } : {}),
		...(analytics ?? {}),
		foreignFrameRoots: () => installedExtensions()?.codeRoots() ?? [join(dataDir(), "extensions")],
		additionalEnabled: initialAdditionalAnalyticsEnabled(initialConfig),
	});
	configureSurveySource(surveyEndpoint());
	void refreshInAppSurvey();
	observeLoggedErrors((scope, error) =>
		reportError(error, { source: "host_logged", handled: true, scope }),
	);
	reviveTerminalSessions();
	for (const workspace of loadWorkspaces()) provisionInitialTerminal(workspace);

	if (projectPath) {
		try {
			openProject(projectPath);
		} catch {
			log.warn("could not open requested project");
		}
	}

	void observeCurrentSetup();

	const stop = (): void => {
		if (stopping) return;
		stopping = true;
		clearInterval(reviewRefreshTimer);
		clearInterval(abandonmentSummaryTimer);
		abandonmentReports.flush();
		setupObservation.clear();
		runObservation.reset();
		taskObservation.clear();
		observeLoggedErrors(null);
		void shutdownAnalytics();
		stopHostUpdateChecks();
		cancelAllLogins();
		cancelAllMcpProbes();
		stopJbcentralRuntime();
		stopAllWatches();
		stopUserMcpWatch();
		stopInstalledExtensions();
		releaseDisabledExtensionQueries();
		stopLocalesWatch();
		stopThemesWatch();
		stopFontsWatch();
		stopSpeechInstall();
		void stopEngine();
		disposeAllSessions();
		for (const timer of reapTimers.values()) clearTimeout(timer);
		reapTimers.clear();
		clients.clear();
		presence.clear();
		clearInterval(lapseTimer);
		clearInterval(backpressureReconciler);
		terminalBackpressured.clear();
		requestReplays.clear();
		persistTerminalSessions();
		closeAllTerminals();
		restoreSeamDefaults();
		relayHosting?.stop();
		relayHosting = null;
		relayListeners.clear();
		relay?.stop();
		resetPeopleState();
		server.stop(true);
	};
	const shutdown = (): Promise<void> => {
		shutdownPromise ??= (async () => {
			stopHostUpdateChecks();
			await Promise.allSettled([
				settleSessionsForShutdown(),
				shutdownAnalytics(),
				stopWorkspaceCreations(),
			]);
			await turnTracker.drain();
			await settleCredentialWritesForShutdown();
			stop();
		})();
		return shutdownPromise;
	};

	if (hostUpdate) {
		void checkForHostUpdate();
		hostUpdateTimer = setInterval(() => void checkForHostUpdate(), hostUpdate.intervalMs);
	}

	const startAttributionClaimWhenReady = (): void => {
		const config = getConfig();
		if (config.analyticsEnabled && config.analyticsConsentConfirmed) startAttributionClaim();
	};

	const abandonmentSummaryTimer = setInterval(() => abandonmentReports.flush(), 60_000);
	abandonmentSummaryTimer.unref?.();

	return {
		get port() {
			return server.port ?? port;
		},
		get ownerToken() {
			return peopleState().ownerToken.value;
		},
		get fingerprint() {
			return peopleState().identity.fingerprint;
		},
		get linkFingerprint() {
			return peopleState().identity.linkFingerprint;
		},
		get claimToken() {
			const live = liveClaimToken(peopleState());
			return live && { token: live.token, expiresAt: live.expiresAt };
		},
		relay,
		relayLink: () => relayHosting?.status() ?? null,
		onRelayLink(listener) {
			relayListeners.add(listener);
			return () => relayListeners.delete(listener);
		},
		startAttributionClaim: startAttributionClaimWhenReady,
		stop,
		shutdown,
	};
}

function restoreSeamDefaults(): void {
	setAccessWireHost(null);
	setClientViewHost(null);
	setGuestApprovalStore(null);
	setPushHost(null);
	resetImages();
	setPiTrustSeed(null);
	setSessionProjectResolver(() => null);
	setTerminalPublisher(() => "unavailable");
	setFeedbackPublisher(null);
	setGithubStarPublisher(null);
	setSearchTextPublisher(null);
	configureSurveySource(null);
	setSkillAdmissionResolver(null);
	setMcpPolicyResolver(null);
	setMcpToolGrantWriter(() => {});
	setSubagentEnabledResolver(null);
	setSubagentsEnabledResolver(null);
	setSubagentConcurrencyResolver(null);
	setAgentReviewEnabledResolver(null);
	setDisabledExtensionsResolver(null);
	setExtensionSettingsResolver(null);
	setDisabledPackagesResolver(null);
	setProjectPublisher(null);
	setTerminalTabsPublisher(() => {});
	setWorkspacePublisher(null);
	setWorkspaceCreationPublisher(null);
	setWorkspaceCreationHandoff(null);
	setWorktreeDirectoryResolver(null);
	setProjectPathGuard(null);
	setPiPackagesPublisher(null);
	setSpeechPublisher(null);
	setWatchPublisher(null);
	setSkillPathClassifier(null);
	setIgnoredPathsResolver(null);
	setFsNudgePublisher(null);
	setWatchStartedPublisher(null);
	setRepoMetaPublisher(null);
	setReviewPublisher(() => {});
	setReviewFailedPublisher(() => {});
	setReviewCommentHandler(null);
	setRequestReviewHandler(null);
	setTitleToolHost(null);
	setProjectToolsHost(null);
	setSettingsPublisher(null);
	setSessionCreatedPublisher(() => {});
	setSessionStatePublisher(() => {});
	setSessionDeletedPublisher(() => {});
	setMcpLoginPublisher(() => {});
	setMcpStatusPublisher(() => {});
	setSessionResourcesPublisher(() => {});
	setTurnPublisher(() => {});
	setArtifactsPublisher(null);
	setSessionPublisher(() => {});
	setExtUiPublisher(() => {});
	setLoginPublisher(() => {});
	setJbcentralAppliedPublisher(() => {});
	setJbcentralChangedPublisher(() => {});
	setLogoutPublisher(() => {});
	setModelsFilePublisher(null);
	setModelListingPublisher(null);
}

async function serveStatic(pathname: string, staticDir: string): Promise<Response> {
	const safe = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
	const requested = safe === "/" || safe === "" ? "index.html" : safe;
	const file = Bun.file(join(staticDir, requested));
	if (await file.exists()) return new Response(file);
	const index = Bun.file(join(staticDir, "index.html"));
	if (await index.exists()) return new Response(index);
	return new Response("not found", { status: 404 });
}
