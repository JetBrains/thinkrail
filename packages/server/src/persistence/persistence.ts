import { randomUUID } from "node:crypto";
import {
	closeSync,
	fchmodSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
	type AppConfig,
	DEFAULT_CONFIG,
	type ExtensionSettingValues,
	type HostEnvironment,
	isComposerGrowthLimit,
	isJbcentralQuotaRefreshSeconds,
	isKeybindingChord,
	isLineWidth,
	isLocalePreference,
	isProjectsFolder,
	isPullRequestFilter,
	isQuestionPanelHeight,
	isReviewAutoFixRounds,
	isSettledRemovalDays,
	isSettleIdleDays,
	isSubagentAccess,
	isSubagentAdvisorModel,
	isSubagentDepth,
	isSubagentHostMaxConcurrent,
	isSubagentIsolatedMax,
	isSubagentMaxConcurrent,
	isSubagentTierModel,
	isSubagentTreeCostUsd,
	isSubagentTreeTurns,
	isSubagentTreeTurnsMax,
	isTerminalWindowsShell,
	isWorktreeDirectory,
	type KeybindingOverrides,
	normalizeFontSettings,
	normalizeThemePreference,
	type Project,
	type PullRequestFilter,
	type SessionCompletion,
	type SubagentBatch,
	type SubagentIsolatedState,
	type TurnChangeSet,
	type WireModel,
	type Workspace,
	type WorkspaceCreation,
	type WorkspaceKickoff,
} from "@thinkrail/contracts";
import {
	claimBrowserAttributionAttemptIn,
	readAcquisitionIn,
	replaceAcquisitionWithTerminalMarkerIn,
	saveAcquisitionIn,
} from "./attribution";
import { type AcquisitionRecord, isRecord } from "./attributionProtocol";
import { claimAppInstalledIn, ensureInstallationIn, type InstallationRecord } from "./installation";

export {
	type AcquisitionRecord,
	ATTRIBUTION_LIFETIME_MS,
	ATTRIBUTION_MAX_POLLS,
	ATTRIBUTION_ORIGIN,
	ATTRIBUTION_POLL_INTERVAL_MS,
	type AttributionTouch,
	claimIdPattern,
	hasExactKeys,
	isRecord,
	parseRedeemedAttribution,
	type RedeemedAttribution,
} from "./attributionProtocol";
export type { InstallationRecord } from "./installation";

/**
 * The app state root. `THINKRAIL_DATA_DIR` relocates it (a supported override). Blank means unset; any other
 * value is used as written, surrounding spaces included. A leading `~` is the home directory, since launchers
 * that set it outside a shell never expand it.
 */
export function dataDir(): string {
	const override = process.env.THINKRAIL_DATA_DIR;
	if (!override?.trim()) return join(homedir(), ".thinkrail");
	if (override === "~") return homedir();
	if (override.startsWith("~/") || override.startsWith("~\\"))
		return join(homedir(), override.slice(2));
	return resolve(override);
}

/** Where chats without a project keep their folders; never a repository root for `project.open`. */
export function chatsRoot(): string {
	return join(dataDir(), "chats");
}

function within(root: string, path: string): boolean {
	return path === root || path.startsWith(root + sep);
}

/** Lexical, for the spellings ThinkRail stored or pi recorded (both resolved, architecture Decision 22). */
export function isUnderChatsRoot(path: string): boolean {
	return within(chatsRoot(), resolve(path));
}

function realThroughAncestors(path: string): string {
	const rest: string[] = [];
	for (let current = resolve(path); ; ) {
		try {
			return join(realpathSync.native(current), ...rest);
		} catch {
			const parent = dirname(current);
			if (parent === current) return resolve(path);
			rest.unshift(basename(current));
			current = parent;
		}
	}
}

/**
 * The reserved-root policy for a path someone typed or picked: inside the chats root lexically, or once
 * the nearest existing ancestor of each is resolved through `realpath` (an alias spelling, a symlink).
 */
export function landsInChatsRoot(path: string): boolean {
	return (
		isUnderChatsRoot(path) || within(realThroughAncestors(chatsRoot()), realThroughAncestors(path))
	);
}

function storedDirectory(path: string): string {
	if (typeof path !== "string" || !isAbsolute(path)) return path;
	return resolve(path);
}

function setAside(path: string): string | null {
	const setAsidePath = `${path}.corrupt-${Date.now()}`;
	try {
		renameSync(path, setAsidePath);
		return setAsidePath;
	} catch {
		return null;
	}
}

function readJson<T>(file: string, fallback: T, accepts: (raw: unknown) => boolean): T {
	const path = join(dataDir(), file);
	try {
		const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (accepts(raw)) return raw as T;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
	}
	setAside(path);
	return fallback;
}

const NEW_FILE_MODE = 0o600;

function replacementMode(target: string): number {
	const existing = statSync(target, { throwIfNoEntry: false });
	return existing ? existing.mode & 0o777 : NEW_FILE_MODE;
}

function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
	mkdirSync(dataDir(), { recursive: true });
	const target = join(dataDir(), file);
	const temporary = `${target}.${randomUUID()}.tmp`;
	const permissions = mode ?? replacementMode(target);
	try {
		const fd = openSync(temporary, "w", permissions);
		try {
			fchmodSync(fd, permissions);
			writeFileSync(fd, `${JSON.stringify(value, null, "\t")}\n`);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
}

function stringRecord(value: unknown): Record<string, string> | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const entries = Object.entries(value);
	return entries.every(([, item]) => typeof item === "string") ? Object.fromEntries(entries) : null;
}

export type SessionMetadataLoad<T> =
	| { kind: "loaded"; value: T }
	| { kind: "missing" }
	| { kind: "set-aside"; file: string; error: unknown; setAsidePath: string | null };

function loadSessionMetadata<T>(
	file: string,
	parse: (raw: unknown) => T | null,
): SessionMetadataLoad<T> {
	const path = join(dataDir(), file);
	let error: unknown;
	try {
		const value = parse(JSON.parse(readFileSync(path, "utf8")));
		if (value !== null) return { kind: "loaded", value };
		error = new Error(`Invalid ${file}`);
	} catch (caught) {
		if ((caught as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
		error = caught;
	}
	return { kind: "set-aside", file, error, setAsidePath: setAside(path) };
}

export const SESSION_RECEIPTS_VERSION = 1;

export interface SessionReceipts {
	version: typeof SESSION_RECEIPTS_VERSION;
	baselineComplete: boolean;
	handledCompletionBySession: Record<string, string>;
}

function parseSessionReceipts(raw: unknown): SessionReceipts | null {
	if (!isRecord(raw)) return null;
	const handledCompletionBySession = stringRecord(raw.handledCompletionBySession);
	if (
		raw.version !== SESSION_RECEIPTS_VERSION ||
		typeof raw.baselineComplete !== "boolean" ||
		handledCompletionBySession === null
	) {
		return null;
	}
	return {
		version: SESSION_RECEIPTS_VERSION,
		baselineComplete: raw.baselineComplete,
		handledCompletionBySession,
	};
}

export function loadSessionReceipts(): SessionMetadataLoad<SessionReceipts> {
	return loadSessionMetadata("session-receipts.json", parseSessionReceipts);
}

export function saveSessionReceipts(receipts: SessionReceipts): void {
	writeJsonAtomic("session-receipts.json", receipts);
}

export const SESSION_LIFECYCLE_VERSION = 1;

export interface PersistedSessionCompletion {
	runId: string;
	completion: SessionCompletion;
}

export interface SessionLifecycle {
	version: typeof SESSION_LIFECYCLE_VERSION;
	completionBySession: Record<string, PersistedSessionCompletion>;
	cancelledRunBySession: Record<string, string>;
}

function sessionCompletion(value: unknown): PersistedSessionCompletion | null {
	if (!value || typeof value !== "object") return null;
	const runId = Reflect.get(value, "runId");
	const completion = Reflect.get(value, "completion");
	const completionId = completion && Reflect.get(completion, "completionId");
	const outcome = completion && Reflect.get(completion, "outcome");
	if (typeof runId !== "string" || typeof completionId !== "string") return null;
	if (outcome === "failed") {
		const failure = Reflect.get(completion, "failure");
		if (failure !== "error" && failure !== "length") return null;
		return { runId, completion: { completionId, outcome, failure } };
	}
	if (outcome !== "succeeded" && outcome !== "interrupted" && outcome !== "cancelled") return null;
	return { runId, completion: { completionId, outcome } };
}

function parseSessionLifecycle(raw: unknown): SessionLifecycle | null {
	if (!isRecord(raw)) return null;
	const cancelledRunBySession = stringRecord(raw.cancelledRunBySession);
	const rawCompletions = raw.completionBySession;
	if (
		raw.version !== SESSION_LIFECYCLE_VERSION ||
		!isRecord(rawCompletions) ||
		cancelledRunBySession === null
	) {
		return null;
	}
	const completionBySession: Record<string, PersistedSessionCompletion> = {};
	for (const [sessionId, value] of Object.entries(rawCompletions)) {
		const parsed = sessionCompletion(value);
		if (!parsed) return null;
		completionBySession[sessionId] = parsed;
	}
	return {
		version: SESSION_LIFECYCLE_VERSION,
		completionBySession,
		cancelledRunBySession,
	};
}

export function loadSessionLifecycle(): SessionMetadataLoad<SessionLifecycle> {
	return loadSessionMetadata("session-lifecycle.json", parseSessionLifecycle);
}

export function saveSessionLifecycle(lifecycle: SessionLifecycle): void {
	writeJsonAtomic("session-lifecycle.json", lifecycle);
}

export const TURNS_VERSION = 1;

export interface PersistedTurns {
	version: typeof TURNS_VERSION;
	byWorkspace: Record<string, TurnChangeSet[]>;
}

const TURN_STATUSES = new Set(["added", "modified", "deleted", "renamed", "untracked"]);

function turnChangeSet(value: unknown): TurnChangeSet | null {
	if (!isRecord(value) || !Array.isArray(value.changes)) return null;
	const { id, workspaceId, sessionId, startedAt, settledAt, baseTree, headTree } = value;
	if (
		typeof id !== "string" ||
		typeof workspaceId !== "string" ||
		typeof sessionId !== "string" ||
		typeof startedAt !== "number" ||
		typeof settledAt !== "number" ||
		typeof baseTree !== "string" ||
		typeof headTree !== "string"
	) {
		return null;
	}
	const changes: TurnChangeSet["changes"] = [];
	for (const change of value.changes) {
		if (
			!isRecord(change) ||
			typeof change.path !== "string" ||
			typeof change.status !== "string" ||
			!TURN_STATUSES.has(change.status)
		) {
			return null;
		}
		changes.push({
			path: change.path,
			status: change.status as TurnChangeSet["changes"][number]["status"],
			...(typeof change.added === "number" ? { added: change.added } : {}),
			...(typeof change.removed === "number" ? { removed: change.removed } : {}),
		});
	}
	return { id, workspaceId, sessionId, startedAt, settledAt, baseTree, headTree, changes };
}

function parseTurns(raw: unknown): PersistedTurns | null {
	if (!isRecord(raw) || raw.version !== TURNS_VERSION || !isRecord(raw.byWorkspace)) return null;
	const byWorkspace: Record<string, TurnChangeSet[]> = {};
	for (const [workspaceId, list] of Object.entries(raw.byWorkspace)) {
		if (!Array.isArray(list)) return null;
		const turns: TurnChangeSet[] = [];
		for (const item of list) {
			const turn = turnChangeSet(item);
			if (!turn) return null;
			turns.push(turn);
		}
		byWorkspace[workspaceId] = turns;
	}
	return { version: TURNS_VERSION, byWorkspace };
}

export function loadTurns(): PersistedTurns {
	const loaded = loadSessionMetadata("turns.json", parseTurns);
	return loaded.kind === "loaded" ? loaded.value : { version: TURNS_VERSION, byWorkspace: {} };
}

export function saveTurns(turns: PersistedTurns): void {
	writeJsonAtomic("turns.json", turns);
}

export const CHATS_FILE_VERSION = 1;

/** The Chats container and its chat workspaces live apart from the repository records, so an older host never sees them. */
export interface PersistedChats {
	version: typeof CHATS_FILE_VERSION;
	container: Project | null;
	chats: Workspace[];
}

const EMPTY_CHATS: PersistedChats = { version: CHATS_FILE_VERSION, container: null, chats: [] };

const isText = (value: unknown): value is string => typeof value === "string";
const isAbsolutePath = (value: unknown): value is string => isText(value) && isAbsolute(value);
const optional = (value: unknown, valid: (value: unknown) => boolean): boolean =>
	value === undefined || valid(value);

function isChatsContainerRecord(raw: unknown): raw is Project {
	return (
		isRecord(raw) &&
		raw.kind === "chats" &&
		isText(raw.id) &&
		raw.id !== "" &&
		isText(raw.name) &&
		isAbsolutePath(raw.path) &&
		isText(raw.slug) &&
		Number.isFinite(raw.lastOpened) &&
		optional(raw.closed, (value) => value === true) &&
		optional(raw.trusted, (value) => typeof value === "boolean")
	);
}

function isChatRecord(raw: unknown, containerId: string): raw is Workspace {
	return (
		isRecord(raw) &&
		raw.kind === "chat" &&
		isText(raw.id) &&
		raw.id !== "" &&
		raw.projectId === containerId &&
		isText(raw.name) &&
		isText(raw.branch) &&
		isText(raw.baseBranch) &&
		isAbsolutePath(raw.worktreePath) &&
		optional(raw.renamed, (value) => typeof value === "boolean") &&
		optional(raw.deletionPending, (value) => value === true) &&
		optional(raw.initialTerminalPending, (value) => value === true) &&
		optional(raw.lastActiveAt, Number.isFinite)
	);
}

function parseChats(raw: unknown): PersistedChats | null {
	if (!isRecord(raw) || raw.version !== CHATS_FILE_VERSION || !Array.isArray(raw.chats)) {
		return null;
	}
	const { container, chats } = raw;
	if (container === null) return chats.length === 0 ? EMPTY_CHATS : null;
	if (!isChatsContainerRecord(container)) return null;
	if (!chats.every((chat) => isChatRecord(chat, container.id))) return null;
	if (new Set(chats.map((chat) => chat.id)).size !== chats.length) return null;
	return {
		version: CHATS_FILE_VERSION,
		container: { ...container, path: storedDirectory(container.path) },
		chats: chats.map((chat) => ({ ...chat, worktreePath: storedDirectory(chat.worktreePath) })),
	};
}

/** Why chat writes are refused: set aside as unreadable (until restart), written by a newer host, or a read that failed now. */
export type ChatsStoreProblem = "set-aside" | "newer" | "unreadable";

type FileIdentity = { ino: number; size: number; mtimeMs: number } | null;

type ChatsStore =
	| { kind: "ready"; value: PersistedChats; identity: FileIdentity }
	| { kind: "newer"; identity: FileIdentity }
	| { kind: "set-aside" }
	| { kind: "unreadable" };

/**
 * The parsed store, valid while `chats.json` keeps the identity it was read at. `unreadable` is no cache:
 * the next load reads again, but no partitioning save builds on a read that failed.
 */
let chatsStore: { root: string; store: ChatsStore } | null = null;

/** Tests swap data dirs under one process; the next ask re-reads the store instead of keeping a set-aside latch. */
export function resetChatsStoreForTests(): void {
	chatsStore = null;
}

function chatsFileIdentity(path: string): FileIdentity | undefined {
	try {
		const { ino, size, mtimeMs } = statSync(path);
		return { ino, size, mtimeMs };
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
	}
}

function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
	return (
		a === b ||
		(a !== null && b !== null && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs)
	);
}

function remember(root: string, store: ChatsStore): ChatsStore {
	chatsStore = { root, store };
	return store;
}

function readChatsStore(): ChatsStore {
	const root = dataDir();
	const path = join(root, "chats.json");
	const cached = chatsStore?.root === root ? chatsStore.store : null;
	if (cached?.kind === "set-aside") return cached;
	const identity = chatsFileIdentity(path);
	if (identity === undefined) return remember(root, { kind: "unreadable" });
	if (cached && cached.kind !== "unreadable" && sameIdentity(cached.identity, identity)) {
		return cached;
	}
	if (identity === null) return remember(root, { kind: "ready", value: EMPTY_CHATS, identity });
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return remember(root, { kind: "unreadable" });
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return setAsideChats(root, path);
	}
	const version = isRecord(raw) ? raw.version : undefined;
	if (typeof version === "number" && Number.isInteger(version) && version > CHATS_FILE_VERSION) {
		return remember(root, { kind: "newer", identity });
	}
	const value = parseChats(raw);
	return value ? remember(root, { kind: "ready", value, identity }) : setAsideChats(root, path);
}

function setAsideChats(root: string, path: string): ChatsStore {
	setAside(path);
	return remember(root, { kind: "set-aside" });
}

export function chatsStoreProblem(): ChatsStoreProblem | null {
	const store = readChatsStore();
	return store.kind === "ready" ? null : store.kind;
}

export function loadChats(): PersistedChats {
	const store = readChatsStore();
	return structuredClone(store.kind === "ready" ? store.value : EMPTY_CHATS);
}

/** What a partitioning save may build on: the store as last read, only while the file still is what was read. */
function writableChats(): PersistedChats | null {
	const root = dataDir();
	const cached = chatsStore?.root === root ? chatsStore.store : null;
	if (cached === null) {
		const store = readChatsStore();
		return store.kind === "ready" ? store.value : null;
	}
	if (cached.kind !== "ready") return null;
	const identity = chatsFileIdentity(join(root, "chats.json"));
	return identity !== undefined && sameIdentity(cached.identity, identity) ? cached.value : null;
}

function saveChats(chats: PersistedChats): void {
	writeJsonAtomic("chats.json", chats);
	const root = dataDir();
	const identity = chatsFileIdentity(join(root, "chats.json"));
	remember(
		root,
		identity === undefined
			? { kind: "unreadable" }
			: { kind: "ready", value: structuredClone(chats), identity },
	);
}

export function isChatsContainer(project: Pick<Project, "kind">): boolean {
	return project.kind === "chats";
}

export function isChatWorkspace(workspace: Pick<Workspace, "kind">): boolean {
	return workspace.kind === "chat";
}

export function loadProjects(): Project[] {
	const repositories = readJson<Project[]>("projects.json", [], Array.isArray).map((project) => ({
		...project,
		path: storedDirectory(project.path),
	}));
	const { container } = loadChats();
	return container ? [...repositories, container] : repositories;
}

/** Partitions on save: repository projects to `projects.json`, the Chats container to `chats.json`. */
export function saveProjects(projects: Project[]): void {
	writeJsonAtomic(
		"projects.json",
		projects.filter((project) => !isChatsContainer(project)),
	);
	const container = projects.find(isChatsContainer) ?? null;
	const stored = writableChats();
	if (!stored || (!container && !stored.container)) return;
	saveChats({ ...stored, container });
}

export function loadWorkspaces(): Workspace[] {
	const repositories = readJson<Workspace[]>("workspaces.json", [], Array.isArray).map(
		(workspace) => ({
			...workspace,
			worktreePath: storedDirectory(workspace.worktreePath),
		}),
	);
	return [...repositories, ...loadChats().chats];
}

/** Partitions on save: repository workspaces to `workspaces.json`, chat workspaces to `chats.json`. */
export function saveWorkspaces(workspaces: Workspace[]): void {
	writeJsonAtomic(
		"workspaces.json",
		workspaces.filter((workspace) => !isChatWorkspace(workspace)),
	);
	const chats = workspaces.filter(isChatWorkspace);
	const stored = writableChats();
	if (!stored || (chats.length === 0 && stored.chats.length === 0)) return;
	saveChats({ ...stored, chats });
}

export type CreationOrigin = "agent";

export type WorkspaceCreationRecord = Omit<WorkspaceCreation, "kickoff"> & {
	worktreePath: string;
	managedRoot: string;
	renamed?: true;
	baseOid?: string;
	kickoff?: WorkspaceKickoff;
	origin?: CreationOrigin;
};

export function loadWorkspaceCreations(): WorkspaceCreationRecord[] {
	return readJson<WorkspaceCreationRecord[]>("workspace-creations.json", [], Array.isArray).map(
		(creation) => ({
			...creation,
			worktreePath: storedDirectory(creation.worktreePath),
			managedRoot: isAbsolutePath(creation.managedRoot)
				? creation.managedRoot
				: join(dataDir(), "worktrees"),
		}),
	);
}

export function saveWorkspaceCreations(creations: WorkspaceCreationRecord[]): void {
	writeJsonAtomic("workspace-creations.json", creations);
}

/** An isolated subagent's worktree and the changes it holds (`workspaces`' isolated worktrees). */
export interface SubagentWorktreeRecord {
	id: string;
	workspaceId: string;
	/** The chat at the top of the subagent's tree; its Resources show the run. */
	rootSessionId: string;
	spawnerSessionId: string;
	childSessionId?: string;
	roleName: string;
	/** The worktree the changes apply to (the spawner's cwd). */
	targetPath: string;
	/** The repository's common git dir: worktree, ref and merge commands run there. */
	gitDir: string;
	worktreePath: string;
	baseCommit: string;
	baseTree: string;
	headCommit?: string;
	headTree?: string;
	files?: number;
	added?: number;
	removed?: number;
	conflicts?: string[];
	unmarkable?: string[];
	state: SubagentIsolatedState;
	appliedBy?: "user" | "agent";
	applyDelta?: { before: string; after: string };
	worktreeRemoved?: true;
	dependencies?: "missing";
	createdAt: number;
	updatedAt: number;
}

function isSubagentWorktreeRecord(value: unknown): value is SubagentWorktreeRecord {
	if (!isRecord(value)) return false;
	const record = value as Record<string, unknown>;
	return [
		"id",
		"workspaceId",
		"rootSessionId",
		"targetPath",
		"gitDir",
		"worktreePath",
		"baseCommit",
	].every((key) => typeof record[key] === "string");
}

export function loadSubagentWorktrees(): SubagentWorktreeRecord[] {
	return readJson<unknown[]>("subagent-worktrees.json", [], Array.isArray).filter(
		isSubagentWorktreeRecord,
	);
}

export function saveSubagentWorktrees(records: SubagentWorktreeRecord[]): void {
	writeJsonAtomic("subagent-worktrees.json", records);
}

function isSubagentBatch(value: unknown): value is SubagentBatch {
	if (!isRecord(value)) return false;
	const batch = value as Record<string, unknown>;
	return (
		["id", "workspaceId", "sessionId", "task", "agent", "state"].every(
			(key) => typeof batch[key] === "string",
		) &&
		Array.isArray(batch.members) &&
		batch.members.every((member) => isRecord(member) && typeof member.label === "string")
	);
}

/** Best-of batches with their members' models (`host`'s subagent batches); the wire hides models while blind. */
export function loadSubagentBatches(): SubagentBatch[] {
	return readJson<unknown[]>("subagent-batches.json", [], Array.isArray).filter(isSubagentBatch);
}

export function saveSubagentBatches(batches: SubagentBatch[]): void {
	writeJsonAtomic("subagent-batches.json", batches);
}

export interface PersistedMutedRepeat {
	fingerprint: string;
	shingles: number[];
}

export const REPEAT_HINT_MUTED_LIMIT = 500;

function isMutedRepeat(value: unknown): value is PersistedMutedRepeat {
	if (!isRecord(value)) return false;
	const { fingerprint, shingles } = value as Record<string, unknown>;
	return (
		typeof fingerprint === "string" &&
		Array.isArray(shingles) &&
		shingles.every((hash) => typeof hash === "number" && Number.isInteger(hash))
	);
}

export function loadRepeatHintMuted(): PersistedMutedRepeat[] {
	const raw = readJson<{ muted?: unknown }>("repeat-hints.json", {}, isRecord);
	return Array.isArray(raw.muted) ? raw.muted.filter(isMutedRepeat) : [];
}

export function saveRepeatHintMuted(muted: readonly PersistedMutedRepeat[]): void {
	writeJsonAtomic("repeat-hints.json", { muted: muted.slice(-REPEAT_HINT_MUTED_LIMIT) });
}

export interface PersistedTerminalTab {
	tabKey: string;
	title: string;
	recorded?: string;
}

export type PersistedTerminalSessions = Record<string, PersistedTerminalTab[]>;

export function loadTerminalSessions(): PersistedTerminalSessions {
	return readJson<PersistedTerminalSessions>("terminals.json", {}, isRecord);
}

export function saveTerminalSessions(sessions: PersistedTerminalSessions): void {
	writeJsonAtomic("terminals.json", sessions);
}

/** A persisted model list keeps only entries that still identify a model; anything else is dropped, not repaired. */
function storedModels(value: unknown): WireModel[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(entry): entry is WireModel =>
			typeof entry === "object" &&
			entry !== null &&
			typeof (entry as WireModel).provider === "string" &&
			typeof (entry as WireModel).id === "string",
	);
}

function storedNameList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [
		...new Set(
			value.filter((name): name is string => typeof name === "string" && name.trim().length > 0),
		),
	];
}

function storedExtensionSettings(value: unknown): ExtensionSettingValues {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const result: ExtensionSettingValues = {};
	for (const [name, settings] of Object.entries(value)) {
		if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
		const flags = Object.entries(settings).filter(
			(entry): entry is [string, boolean] => typeof entry[1] === "boolean",
		);
		if (flags.length > 0) result[name] = Object.fromEntries(flags);
	}
	return result;
}

function storedPullRequestFilters(value: unknown): Record<string, PullRequestFilter> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, PullRequestFilter] =>
			isPullRequestFilter(entry[1]),
		),
	);
}

function storedKeybindings(value: unknown): KeybindingOverrides {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const result: KeybindingOverrides = {};
	for (const [id, chords] of Object.entries(value)) {
		if (id.trim().length === 0 || !Array.isArray(chords)) continue;
		const valid = [...new Set(chords.filter(isKeybindingChord))];
		if (valid.length > 0 || chords.length === 0) result[id] = valid;
	}
	return result;
}

const CONFIG_VERSION = 1;
const OLD_QUESTION_PANEL_HEIGHT_DEFAULT = 60;

function storedQuestionPanelHeight(value: Record<string, unknown>): number {
	const height = value.questionPanelHeight;
	if (!isQuestionPanelHeight(height)) return DEFAULT_CONFIG.questionPanelHeight;
	const version = typeof value.configVersion === "number" ? value.configVersion : 0;
	return version < 1 && height === OLD_QUESTION_PANEL_HEIGHT_DEFAULT
		? DEFAULT_CONFIG.questionPanelHeight
		: height;
}

export function loadConfig(): AppConfig {
	const value = readJson<Record<string, unknown> | null>("config.json", null, isRecord);
	if (!value) return structuredClone(DEFAULT_CONFIG);
	const extensions = { ...value };
	delete extensions.configVersion;
	delete extensions.chatMessageOrder;
	delete extensions.layout;
	delete extensions.themeMode;
	delete extensions.systemThemePair;
	delete extensions.worktreeDirectory;
	return {
		...extensions,
		...normalizeThemePreference(value),
		analyticsEnabled:
			typeof value.analyticsEnabled === "boolean"
				? value.analyticsEnabled
				: DEFAULT_CONFIG.analyticsEnabled,
		analyticsConsentConfirmed: value.analyticsConsentConfirmed === true,
		notificationsEnabled:
			typeof value.notificationsEnabled === "boolean"
				? value.notificationsEnabled
				: DEFAULT_CONFIG.notificationsEnabled,
		terminalReplayKb:
			typeof value.terminalReplayKb === "number" && Number.isFinite(value.terminalReplayKb)
				? value.terminalReplayKb
				: DEFAULT_CONFIG.terminalReplayKb,
		composerGrowthLimit: isComposerGrowthLimit(value.composerGrowthLimit)
			? value.composerGrowthLimit
			: DEFAULT_CONFIG.composerGrowthLimit,
		questionPanelHeight: storedQuestionPanelHeight(value),
		chatLineWidth: isLineWidth(value.chatLineWidth)
			? value.chatLineWidth
			: DEFAULT_CONFIG.chatLineWidth,
		fileLineWidth: isLineWidth(value.fileLineWidth)
			? value.fileLineWidth
			: DEFAULT_CONFIG.fileLineWidth,
		chatLineWidthBounded:
			typeof value.chatLineWidthBounded === "boolean"
				? value.chatLineWidthBounded
				: DEFAULT_CONFIG.chatLineWidthBounded,
		fileLineWidthBounded:
			typeof value.fileLineWidthBounded === "boolean"
				? value.fileLineWidthBounded
				: DEFAULT_CONFIG.fileLineWidthBounded,
		voiceInputEnabled:
			typeof value.voiceInputEnabled === "boolean"
				? value.voiceInputEnabled
				: DEFAULT_CONFIG.voiceInputEnabled,
		reviewAutoFix:
			typeof value.reviewAutoFix === "boolean" ? value.reviewAutoFix : DEFAULT_CONFIG.reviewAutoFix,
		reviewAutoFixRounds: isReviewAutoFixRounds(value.reviewAutoFixRounds)
			? value.reviewAutoFixRounds
			: DEFAULT_CONFIG.reviewAutoFixRounds,
		agentReviewEnabled:
			typeof value.agentReviewEnabled === "boolean"
				? value.agentReviewEnabled
				: DEFAULT_CONFIG.agentReviewEnabled,
		subagentsEnabled:
			typeof value.subagentsEnabled === "boolean"
				? value.subagentsEnabled
				: DEFAULT_CONFIG.subagentsEnabled,
		subagentMaxConcurrent: isSubagentMaxConcurrent(value.subagentMaxConcurrent)
			? value.subagentMaxConcurrent
			: DEFAULT_CONFIG.subagentMaxConcurrent,
		subagentAccess: isSubagentAccess(value.subagentAccess)
			? value.subagentAccess
			: DEFAULT_CONFIG.subagentAccess,
		subagentMaxDepth: isSubagentDepth(value.subagentMaxDepth)
			? value.subagentMaxDepth
			: DEFAULT_CONFIG.subagentMaxDepth,
		subagentBackgroundCommands:
			typeof value.subagentBackgroundCommands === "boolean"
				? value.subagentBackgroundCommands
				: DEFAULT_CONFIG.subagentBackgroundCommands,
		subagentPeers:
			typeof value.subagentPeers === "boolean" ? value.subagentPeers : DEFAULT_CONFIG.subagentPeers,
		subagentTreeTurns: isSubagentTreeTurns(value.subagentTreeTurns)
			? value.subagentTreeTurns
			: DEFAULT_CONFIG.subagentTreeTurns,
		subagentTreeTurnsMax: isSubagentTreeTurnsMax(value.subagentTreeTurnsMax)
			? value.subagentTreeTurnsMax
			: DEFAULT_CONFIG.subagentTreeTurnsMax,
		subagentTreeCostUsd: isSubagentTreeCostUsd(value.subagentTreeCostUsd)
			? value.subagentTreeCostUsd
			: DEFAULT_CONFIG.subagentTreeCostUsd,
		subagentHostMaxConcurrent: isSubagentHostMaxConcurrent(value.subagentHostMaxConcurrent)
			? value.subagentHostMaxConcurrent
			: DEFAULT_CONFIG.subagentHostMaxConcurrent,
		subagentIsolatedMax: isSubagentIsolatedMax(value.subagentIsolatedMax)
			? value.subagentIsolatedMax
			: DEFAULT_CONFIG.subagentIsolatedMax,
		subagentIsolatedAgentApply:
			typeof value.subagentIsolatedAgentApply === "boolean"
				? value.subagentIsolatedAgentApply
				: DEFAULT_CONFIG.subagentIsolatedAgentApply,
		subagentStrongestModel: isSubagentTierModel(value.subagentStrongestModel)
			? value.subagentStrongestModel
			: DEFAULT_CONFIG.subagentStrongestModel,
		subagentFastModel: isSubagentTierModel(value.subagentFastModel)
			? value.subagentFastModel
			: DEFAULT_CONFIG.subagentFastModel,
		subagentAdvisorModel: isSubagentAdvisorModel(value.subagentAdvisorModel)
			? value.subagentAdvisorModel
			: DEFAULT_CONFIG.subagentAdvisorModel,
		jbcentralQuotaEnabled:
			typeof value.jbcentralQuotaEnabled === "boolean"
				? value.jbcentralQuotaEnabled
				: DEFAULT_CONFIG.jbcentralQuotaEnabled,
		jbcentralQuotaRefreshSeconds: isJbcentralQuotaRefreshSeconds(value.jbcentralQuotaRefreshSeconds)
			? value.jbcentralQuotaRefreshSeconds
			: DEFAULT_CONFIG.jbcentralQuotaRefreshSeconds,
		customLayoutPresets: Array.isArray(value.customLayoutPresets)
			? value.customLayoutPresets
			: DEFAULT_CONFIG.customLayoutPresets,
		favoriteModels: storedModels(value.favoriteModels),
		recentModels: storedModels(value.recentModels),
		terminalWindowsShell: isTerminalWindowsShell(value.terminalWindowsShell)
			? value.terminalWindowsShell
			: DEFAULT_CONFIG.terminalWindowsShell,
		settleIdleDays: isSettleIdleDays(value.settleIdleDays)
			? value.settleIdleDays
			: DEFAULT_CONFIG.settleIdleDays,
		...(isWorktreeDirectory(value.worktreeDirectory)
			? { worktreeDirectory: value.worktreeDirectory.trim() }
			: {}),
		settledRemovalDays: isSettledRemovalDays(value.settledRemovalDays)
			? value.settledRemovalDays
			: DEFAULT_CONFIG.settledRemovalDays,
		projectsFolder: isProjectsFolder(value.projectsFolder)
			? value.projectsFolder.trim()
			: DEFAULT_CONFIG.projectsFolder,
		projectsFolderNoticeShown: value.projectsFolderNoticeShown === true,
		disabledSubagents: storedNameList(value.disabledSubagents),
		disabledExtensions: storedNameList(value.disabledExtensions),
		extensionSettings: storedExtensionSettings(value.extensionSettings),
		otherAgentSkills: typeof value.otherAgentSkills === "boolean" ? value.otherAgentSkills : true,
		repeatHints:
			typeof value.repeatHints === "boolean" ? value.repeatHints : DEFAULT_CONFIG.repeatHints,
		disabledPackages: storedNameList(value.disabledPackages),
		locale: isLocalePreference(value.locale) ? value.locale : DEFAULT_CONFIG.locale,
		onboardingDismissed: value.onboardingDismissed === true,
		...normalizeFontSettings(value),
		keybindings: storedKeybindings(value.keybindings),
		pullRequestFilters: storedPullRequestFilters(value.pullRequestFilters),
	};
}

export function saveConfig(config: AppConfig): void {
	writeJsonAtomic("config.json", { ...config, configVersion: CONFIG_VERSION });
}

export function loadHostEnvironment(): HostEnvironment {
	const value = readJson<Record<string, unknown>>("environment.json", {}, isRecord);
	const vars = Array.isArray(value.vars)
		? value.vars.filter(
				(entry): entry is { name: string; value: string } =>
					isRecord(entry) && typeof entry.name === "string" && typeof entry.value === "string",
			)
		: [];
	return {
		...(typeof value.agentDir === "string" && value.agentDir.length > 0
			? { agentDir: value.agentDir }
			: {}),
		vars: vars.map(({ name, value }) => ({ name, value })),
	};
}

export function saveHostEnvironment(environment: HostEnvironment): void {
	writeJsonAtomic("environment.json", environment, 0o600);
}

export function ensureInstallation(): InstallationRecord {
	return ensureInstallationIn(dataDir());
}

export function claimAppInstalled(): boolean {
	return claimAppInstalledIn(dataDir());
}

export function readAcquisition(now = Date.now()): AcquisitionRecord | undefined {
	return readAcquisitionIn(dataDir(), now);
}

export function claimBrowserAttributionAttempt(): boolean {
	return claimBrowserAttributionAttemptIn(dataDir());
}

export function saveAcquisition(record: AcquisitionRecord): void {
	saveAcquisitionIn(dataDir(), record);
}

export function replaceAcquisitionWithTerminalMarker(): void {
	replaceAcquisitionWithTerminalMarkerIn(dataDir());
}
