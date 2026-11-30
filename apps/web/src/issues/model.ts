import {
	canonicalIssueInstanceUrl,
	ISSUES_APPROVAL_PROTOCOL_VERSION,
	ISSUES_AUTH_PROTOCOL_VERSION,
	ISSUES_GITHUB_PROTOCOL_VERSION,
	ISSUES_GROUPS_PROTOCOL_VERSION,
	ISSUES_IMPLEMENTATION_PROTOCOL_VERSION,
	ISSUES_PROTOCOL_VERSION,
	ISSUES_REPOSITORIES_PROTOCOL_VERSION,
	ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION,
	ISSUES_SESSION_STARTUP_PROTOCOL_VERSION,
	ISSUES_WORKSPACE_RECOVERY_PROTOCOL_VERSION,
	type IssueConnection,
	type IssueConnectionInput,
	type IssueList,
	type IssueProvider,
	type IssueReference,
	type IssueSessionLaunch,
	type IssueSummary,
	isIssueConnectionInput,
	isIssueSessionLaunch,
	issueProviderForInstanceUrl,
	requiresIssueHttpConsent,
	type WsMethodName,
	type WsParams,
	type WsResult,
} from "@thinkrail/contracts";
import { canonicalLocale, type MessageKey, resolveLocale } from "@thinkrail/locales";
import { useAppStore } from "../store";
import { RequestTimeoutError, wsErrorCode } from "../transport";
import { resolveIssueRepositoryAddress, suggestIssueRepositoryAddress } from "./repositoryAddress";

export function supportsIssues(version: number | null): boolean {
	return version !== null && version >= ISSUES_PROTOCOL_VERSION;
}

export function supportsIssueAuth(version: number | null): boolean {
	return version !== null && version >= ISSUES_AUTH_PROTOCOL_VERSION;
}

export function supportsIssueGroups(version: number | null): boolean {
	return version !== null && version >= ISSUES_GROUPS_PROTOCOL_VERSION;
}

/** The host-side approval surface (design/implementation receipts), v106. */
export function supportsIssueApproval(version: number | null): boolean {
	return version !== null && version >= ISSUES_APPROVAL_PROTOCOL_VERSION;
}

/** The host-side confirmation gate that starts implementation, v108. */
export function supportsIssueImplementation(version: number | null): boolean {
	return version !== null && version >= ISSUES_IMPLEMENTATION_PROTOCOL_VERSION;
}

/** Associated-repository selection is additive at v113; older hosts hide the control. */
export function supportsIssueRepositories(version: number | null): boolean {
	return version !== null && version >= ISSUES_REPOSITORIES_PROTOCOL_VERSION;
}

/** On-demand joins after implementation starts, and cleanup of unchanged joined repositories. */
export function supportsIssueRepositoryJoin(version: number | null): boolean {
	return version !== null && version >= ISSUES_REPOSITORY_JOIN_PROTOCOL_VERSION;
}
export function supportsIssueWorkspaceRecovery(version: number | null): boolean {
	return version !== null && version >= ISSUES_WORKSPACE_RECOVERY_PROTOCOL_VERSION;
}

/** GitHub Issues as a provider; an older host only understands GitLab references. */
export function supportsIssueGithub(version: number | null): boolean {
	return version !== null && version >= ISSUES_GITHUB_PROTOCOL_VERSION;
}

/** Automatic localized agent startup, separate from legacy session creation. */
export function supportsIssueSessionStartup(version: number | null): boolean {
	return version !== null && version >= ISSUES_SESSION_STARTUP_PROTOCOL_VERSION;
}

/** Consume the active translator language, which already resolves the system preference. */
export function issueStartupLocale(language: string, available: readonly string[]): string {
	return canonicalLocale(resolveLocale(language, available, [])) ?? "en";
}

export type ProjectOpenGesture = "open" | "init" | "clone" | "create";

export function shouldPromptAssociation(gesture: ProjectOpenGesture): boolean {
	return gesture !== "create";
}

/**
 * A project holds at most one Issue association, so the post-open prompt appears only while the
 * project has none: switching GitHub and GitLab goes through Disconnect first.
 */
export function shouldOfferAssociation(gesture: ProjectOpenGesture, associated: boolean): boolean {
	return shouldPromptAssociation(gesture) && !associated;
}

/** Which tracker an instance URL belongs to, for the connected state's label. */
export function issueProviderOf(instanceUrl: string): IssueProvider | null {
	return issueProviderForInstanceUrl(instanceUrl);
}

export function safeIssueUrl(value: string): string | undefined {
	try {
		const url = new URL(value);
		return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
			? url.href
			: undefined;
	} catch {
		return undefined;
	}
}

export type IssuePanelError =
	| "read"
	| "connect"
	| "list"
	| "disconnect"
	| "open"
	| IssueActionError;

/** Keyed action failures the host can answer; never transport text or the token. */
export type IssueActionError =
	| "action"
	| "unsupported"
	| "launch-blocked"
	| "launch-release"
	| "launch-wait"
	| "open";

export const ISSUE_ERROR_KEY = {
	read: "issues.failed",
	connect: "issues.error.connect",
	list: "issues.error.list",
	disconnect: "issues.error.disconnect",
	open: "issues.error.open",
	action: "issues.error.action",
	"launch-blocked": "issues.error.launchBlocked",
	"launch-release": "issues.error.launchRelease",
	"launch-wait": "issues.error.launchWait",
	unsupported: "issues.error.unsupported",
} as const satisfies Record<IssuePanelError, MessageKey>;

export type IssueActionId = "implement";

export interface IssueActionProgress {
	issue: string;
	action: IssueActionId;
	phase: "starting" | "opening";
}

/**
 * `needs-newer-host` — the host protocol floor for this action is missing.
 * `needs-trust` — the host refuses stage actions until the project is trusted.
 */
export type IssueActionReason = "needs-newer-host" | "needs-trust";

export interface IssueActionAvailability {
	action: IssueActionId;
	reason: IssueActionReason | null;
	/** This step already happened for the issue, so its control reads as completed. */
	done: boolean;
}

export interface IssueActionCapabilities {
	readOnly?: boolean;
	startupSupported?: boolean;
	implementationSupported: boolean;
	/** The host refuses every stage action for an untrusted project. */
	trusted: boolean;
}

export function filterIssues(
	issues: readonly IssueSummary[],
	filters: { assignee: string; author: string },
): readonly IssueSummary[] {
	const query = (value: string) => value.trim().replace(/^@/, "").toLocaleLowerCase();
	const assignee = query(filters.assignee);
	const author = query(filters.author);
	if (!assignee && !author) return issues;
	const matches = (person: { name: string; username: string }, value: string) =>
		person.name.toLocaleLowerCase().includes(value) ||
		person.username.toLocaleLowerCase().includes(value);
	return issues.filter(
		(issue) =>
			(!assignee || issue.assignees?.some((person) => matches(person, assignee))) &&
			(!author || (issue.author && matches(issue.author, author))),
	);
}

/** One stable key per listed issue, so a failure can be shown on the row that raised it. */
export function issueKey(issue: Pick<IssueSummary, "reference">): string {
	const { instanceUrl, projectId, number } = issue.reference;
	return `${instanceUrl}/${projectId}/${number}`;
}

export const ISSUE_ACTION_KEY = {
	implement: "issues.action.implement",
} as const satisfies Record<IssueActionId, MessageKey>;

export const ISSUE_ACTION_REASON_KEY = {
	"needs-newer-host": "issues.reason.needsNewerHost",
	"needs-trust": "issues.reason.needsTrust",
} as const satisfies Record<IssueActionReason, MessageKey>;

function hostReason(supported: boolean): IssueActionReason | null {
	return supported ? null : "needs-newer-host";
}

function blocked(capabilities: IssueActionCapabilities, supported: boolean) {
	return hostReason(supported) ?? (capabilities.trusted ? null : "needs-trust");
}

/**
 * Pure availability matrix for one issue. Closed issues offer nothing; the panel keeps an
 * unavailable control visible with its reason instead of hiding the capability, and never
 * invents an MR or merge control.
 */
export function issueActions(
	issue: Pick<IssueSummary, "stage">,
	capabilities: IssueActionCapabilities,
): IssueActionAvailability[] {
	if (issue.stage === "closed" || capabilities.readOnly) return [];
	const implemented = issue.stage === "in-review";
	return [
		{
			action: "implement",
			reason: blocked(capabilities, capabilities.implementationSupported),
			done: implemented,
		},
	];
}

export type IssueActionResult =
	| { ok: true; launch: IssueSessionLaunch }
	| { ok: true; confirmationPending: true }
	| { ok: false; error: IssueActionError };

/** The transport calls one action needs; injected so the rules stay pure and testable. */
export interface IssueActionCall {
	/** The v108 confirmation gate: the host owns the label transition, worktree and session. */
	startImplementation: () => Promise<IssueSessionLaunch>;
}

export interface IssueActionRequest {
	locale: string;
	projectId: string;
	reference: IssueReference;
}

/** The exact call set a host at the current capability floor can answer. */
export function issueActionCall(
	request: IssueActionRequest,
	send: <M extends WsMethodName>(method: M, params: WsParams<M>) => Promise<WsResult<M>>,
	version: number | null,
): IssueActionCall {
	const params = { projectId: request.projectId, reference: request.reference };
	if (supportsIssueSessionStartup(version)) {
		const startup = { ...params, locale: request.locale };
		return {
			startImplementation: () => send("issues.beginImplementation", startup),
		};
	}
	return {
		startImplementation: () => send("issues.startImplementation", params),
	};
}

async function launch(
	send: () => Promise<IssueSessionLaunch>,
	onLaunch: (launch: IssueSessionLaunch) => Promise<void> | void,
): Promise<IssueActionResult> {
	try {
		const result = await send();
		if (!isIssueSessionLaunch(result)) return { ok: false, error: "action" };
		try {
			await onLaunch(result);
		} catch {
			return { ok: false, error: "open" };
		}
		return { ok: true, launch: result };
	} catch (error) {
		const code = wsErrorCode(error);
		return {
			ok: false,
			error:
				code === "ISSUE_LAUNCH_BLOCKED"
					? "launch-blocked"
					: code === "ISSUE_LAUNCH_RELEASE_FAILED"
						? "launch-release"
						: error instanceof RequestTimeoutError
							? "launch-wait"
							: "action",
		};
	}
}

/**
 * Runs one confirmed stage action. Each action is exactly one host-side operation: the host owns
 * the label transition, the worktree and the session, so no version is read or minted here.
 */
export async function runIssueAction(
	action: IssueActionId,
	call: IssueActionCall,
	onLaunch: (launch: IssueSessionLaunch) => Promise<void> | void = () => {},
): Promise<IssueActionResult> {
	switch (action) {
		case "implement":
			return launch(() => call.startImplementation(), onLaunch);
	}
}

const SSH_URL = /^(?:ssh|git\+ssh|ssh\+git):\/\//i;
const SCP_LIKE = /^(?:[^@\s/?#:]+@)?[^@\s/?#:]+:(?![/?#])/;

export function isSshRepositoryAddress(value: string): boolean {
	const address = value.trim();
	return SSH_URL.test(address) || SCP_LIKE.test(address);
}

export type IssueAddressChoice =
	| { status: "valid"; instanceUrl: string; projectId: string; scope?: "group" }
	| { status: "needs-instance"; instanceUrl: string; projectId: string; scope?: "group" }
	| { status: "invalid"; reason: "empty" | "ssh" | "unsupported" };

export function resolveIssueConnectionAddress(
	address: string,
	instanceUrl?: string,
): IssueAddressChoice {
	const trimmed = address.trim();
	if (!trimmed) return { status: "invalid", reason: "empty" };
	if (isSshRepositoryAddress(trimmed)) return { status: "invalid", reason: "ssh" };
	const confirmed = instanceUrl?.trim() ?? "";
	const resolved = resolveIssueRepositoryAddress(trimmed, confirmed || undefined);
	if (resolved.status === "valid") return resolved;
	if (resolved.status === "invalid") return { status: "invalid", reason: "unsupported" };
	const prefill = suggestIssueRepositoryAddress(trimmed);
	return prefill
		? { status: "needs-instance", ...prefill }
		: { status: "invalid", reason: "unsupported" };
}

export function issueAddressNotice(choice: IssueAddressChoice): MessageKey | null {
	if (choice.status !== "invalid" || choice.reason === "empty") return null;
	return choice.reason === "ssh" ? "issues.addressSsh" : "issues.addressInvalid";
}

export function issueHttpConsent(
	instanceUrl: string,
	acknowledgedInstance: string | null,
): { instanceUrl: string } | undefined {
	const canonical = canonicalIssueInstanceUrl(instanceUrl);
	if (canonical === null || acknowledgedInstance !== canonical) return undefined;
	return requiresIssueHttpConsent(canonical) ? { instanceUrl: canonical } : undefined;
}

export function issueConnectionInput(
	target: { instanceUrl: string; projectId: string; scope?: "group" },
	token: string,
	acknowledgedInstance: string | null,
): IssueConnectionInput | null {
	const instanceUrl = canonicalIssueInstanceUrl(target.instanceUrl);
	if (instanceUrl === null) return null;
	const consent = issueHttpConsent(instanceUrl, acknowledgedInstance);
	if (requiresIssueHttpConsent(instanceUrl) && !consent) return null;
	const input: IssueConnectionInput = {
		instanceUrl,
		projectId: target.projectId,
		...(target.scope ? { scope: target.scope } : {}),
		token,
		...(consent ? { httpConsent: consent } : {}),
	};
	return isIssueConnectionInput(input) ? input : null;
}

export async function submitConnection<Input, Result>(
	input: Input,
	clearToken: () => void,
	connect: (input: Input) => Promise<Result>,
): Promise<Result> {
	clearToken();
	return connect(input);
}

export async function submitDisconnect(disconnect: () => Promise<unknown>): Promise<boolean> {
	try {
		await disconnect();
		return true;
	} catch {
		return false;
	}
}

export interface AssociationFormFields {
	connection: IssueConnection | null;
	address: string;
	instanceOverride: { address: string; value: string } | null;
	advancedOpen: boolean;
	acknowledged: string | null;
	token: string;
	pending: boolean;
	authSupported: boolean;
	/** False on a host that cannot address GitHub Issue references. */
	githubSupported?: boolean;
	groupsSupported?: boolean;
}

export interface AssociationFormState {
	base: IssueAddressChoice;
	addressNotice: MessageKey | null;
	showAdvanced: boolean;
	advancedToggle: boolean;
	instanceValue: string;
	choice: IssueAddressChoice;
	target: { instanceUrl: string; projectId: string; scope?: "group" } | null;
	projectPath: string;
	canonicalInstance: string | null;
	consentRequired: boolean;
	consentAcknowledged: boolean;
	input: IssueConnectionInput | null;
	canSubmit: boolean;
	authSupported: boolean;
	providerNotice: MessageKey | null;
}

export function associationFormState(fields: AssociationFormFields): AssociationFormState {
	const base = resolveIssueConnectionAddress(fields.address);
	const addressNotice = issueAddressNotice(base);
	const showAdvanced = fields.advancedOpen || base.status === "needs-instance";
	const prefillInstance = base.status === "invalid" ? "" : base.instanceUrl;
	const instanceValue =
		fields.instanceOverride?.address === fields.address
			? fields.instanceOverride.value
			: prefillInstance;
	const choice = fields.connection
		? {
				status: "valid" as const,
				instanceUrl: fields.connection.instanceUrl,
				projectId: fields.connection.remoteProjectId,
				...(fields.connection.scope ? { scope: fields.connection.scope } : {}),
			}
		: showAdvanced && fields.address.trim()
			? resolveIssueConnectionAddress(fields.address, instanceValue)
			: base;
	const target =
		choice.status === "valid"
			? {
					instanceUrl: choice.instanceUrl,
					projectId: choice.projectId,
					...(choice.scope ? { scope: choice.scope } : {}),
				}
			: null;
	const projectPath =
		choice.status === "valid"
			? choice.projectId
			: base.status === "needs-instance"
				? base.projectId
				: "";
	const canonicalInstance = target ? canonicalIssueInstanceUrl(target.instanceUrl) : null;
	const providerNotice: MessageKey | null =
		target?.scope === "group" && fields.groupsSupported === false
			? "issues.groupsUnsupported"
			: canonicalInstance !== null &&
					issueProviderForInstanceUrl(canonicalInstance) === "github" &&
					fields.githubSupported === false
				? "issues.githubUnsupported"
				: null;
	const consentRequired = canonicalInstance !== null && requiresIssueHttpConsent(canonicalInstance);
	const consentAcknowledged =
		canonicalInstance !== null && fields.acknowledged === canonicalInstance;
	const input =
		target && fields.authSupported && providerNotice === null
			? issueConnectionInput(target, fields.token, fields.acknowledged)
			: null;
	return {
		base,
		addressNotice,
		showAdvanced,
		advancedToggle: base.status !== "needs-instance",
		instanceValue,
		choice,
		target,
		projectPath,
		canonicalInstance,
		consentRequired,
		consentAcknowledged,
		input,
		canSubmit: input !== null && !fields.pending,
		authSupported: fields.authSupported,
		providerNotice,
	};
}

export type ConnectResult = { ok: true } | { ok: false; error: "connect" };

export interface AssociationDismissal {
	hideClose: boolean;
	onOpenChange: (open: boolean) => void;
	onEscapeKeyDown: (event: { preventDefault: () => void }) => void;
	onInteractOutside: (event: { preventDefault: () => void }) => void;
}

export function associationDismissal(pending: boolean, close: () => void): AssociationDismissal {
	return {
		hideClose: pending,
		onOpenChange: (open) => {
			if (!open && !pending) close();
		},
		onEscapeKeyDown: (event) => {
			if (pending) event.preventDefault();
		},
		onInteractOutside: (event) => {
			if (pending) event.preventDefault();
		},
	};
}

type IssueAssociationListener = (projectId: string) => void;
const associationListeners = new Set<IssueAssociationListener>();

export function subscribeIssueAssociation(listener: IssueAssociationListener): () => void {
	associationListeners.add(listener);
	return () => {
		associationListeners.delete(listener);
	};
}

export function notifyIssueAssociation(projectId: string): void {
	useAppStore.getState().setIssueRead(projectId, null);
	for (const listener of associationListeners) listener(projectId);
}

export interface AssociationPanelState {
	reconnecting: boolean;
	actionError: IssuePanelError | null;
	snapshotError: IssuePanelError | null;
}

export function associationPanelState(
	snapshotError: IssuePanelError | null,
): AssociationPanelState {
	return { reconnecting: false, actionError: null, snapshotError };
}

export const associationPanelInitialState: AssociationPanelState = associationPanelState(null);

export type AssociationPanelEvent =
	| { type: "startReconnect" }
	| { type: "cancelReconnect" }
	| { type: "connectSucceeded" }
	| { type: "connectFailed"; error: "connect" }
	| { type: "actionFailed"; error: IssuePanelError }
	| { type: "clearActionError" }
	| { type: "snapshotLanded"; error: IssuePanelError | null };

export function reconnectOutcome(
	state: AssociationPanelState,
	event: AssociationPanelEvent,
): AssociationPanelState {
	switch (event.type) {
		case "startReconnect":
			return { ...state, reconnecting: true, actionError: null };
		case "cancelReconnect":
			return { reconnecting: false, actionError: null, snapshotError: null };
		case "connectSucceeded":
			return { reconnecting: false, actionError: null, snapshotError: null };
		case "connectFailed":
			return { ...state, actionError: event.error };
		case "actionFailed":
			return { ...state, actionError: event.error };
		case "clearActionError":
			return { ...state, actionError: null };
		case "snapshotLanded":
			return event.error === null
				? { ...state, actionError: null, snapshotError: null }
				: { ...state, snapshotError: event.error };
	}
}

export interface IssueToolSnapshot {
	identity: string;
	connection: IssueConnection | null;
	issues: IssueSummary[];
	pending: boolean;
	error: IssuePanelError | null;
}

export function issueSnapshotUpdate(
	previous: IssueToolSnapshot | null,
	identity: string,
	patch: Partial<Omit<IssueToolSnapshot, "identity">>,
): IssueToolSnapshot {
	return {
		identity,
		connection: previous?.identity === identity ? previous.connection : null,
		issues: previous?.identity === identity ? previous.issues : [],
		pending: false,
		error: null,
		...patch,
	};
}

export function issueSnapshotAfterLoad(
	previous: IssueToolSnapshot | null,
	identity: string,
	loaded: IssueSnapshot,
): IssueToolSnapshot {
	if (
		loaded.error === "list" &&
		previous?.identity === identity &&
		previous.connection?.instanceUrl === loaded.connection?.instanceUrl &&
		previous.connection?.remoteProjectId === loaded.connection?.remoteProjectId &&
		previous.connection?.scope === loaded.connection?.scope
	)
		return { ...previous, connection: loaded.connection, pending: false, error: loaded.error };
	return loaded.error === "connect"
		? issueSnapshotUpdate(previous, identity, { error: loaded.error })
		: issueSnapshotUpdate(previous, identity, {
				connection: loaded.connection,
				issues: loaded.issues,
				error: loaded.error,
			});
}

export interface IssueSnapshot {
	connection: IssueConnection | null;
	issues: IssueSummary[];
	error: IssuePanelError | null;
}

export interface IssueSnapshotCall {
	connection: () => Promise<IssueConnection | null>;
	connect?: (() => Promise<IssueConnection>) | undefined;
	list: () => Promise<IssueList>;
	trusted?: boolean | undefined;
}

export async function loadIssueSnapshot(
	call: IssueSnapshotCall,
	isCurrent: () => boolean = () => true,
): Promise<IssueSnapshot | null> {
	const connect = call.connect;
	let connection: IssueConnection | null;
	try {
		connection = connect ? await connect() : await call.connection();
	} catch {
		if (!isCurrent()) return null;
		return { connection: null, issues: [], error: connect ? "connect" : "read" };
	}
	if (!isCurrent()) return null;
	if (!connection?.connected || call.trusted === false)
		return { connection, issues: [], error: null };
	try {
		const list = await call.list();
		return isCurrent() ? { connection, issues: list.issues, error: null } : null;
	} catch {
		return isCurrent() ? { connection, issues: [], error: "list" } : null;
	}
}
