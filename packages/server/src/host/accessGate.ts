import { basename, dirname, join } from "node:path";
import type {
	ExtUiRequest,
	MessageAuthor,
	MethodAccess,
	SessionState,
	SessionStateRecord,
	Workspace,
} from "@thinkrail/contracts";
import {
	AccessDeniedError,
	type AccessResource,
	authorizeAccess,
	canReach,
	canSee,
	hasHostAccess,
	holdsGrant,
	type Principal,
	type ResourceLocator,
} from "../access";
import {
	diskSessionIds,
	extUiSessionId,
	getSessionWorkspaceId,
	isHostLoadedPath,
	pendingExtUiRequest,
	type TurnSender,
} from "../agent";
import { terminalWorkspaceId } from "../terminal";
import { getWorkspace, listAllWorkspaceRecords } from "../workspaces";
import { routeAccess } from "./routeAccess";

const PLACEMENT_LIMIT = 4096;
const LISTING_TTL_MS = 2_000;
const placed = new Map<string, string>();
const listings = new Map<string, { readonly ids: ReadonlySet<string>; readonly at: number }>();

function remember(map: Map<string, string>, key: string, value: string): void {
	map.delete(key);
	map.set(key, value);
	if (map.size <= PLACEMENT_LIMIT) return;
	const oldest = map.keys().next().value;
	if (oldest !== undefined) map.delete(oldest);
}

/** A workspace's session folder, read at most once per `LISTING_TTL_MS`, so unknown ids cost no extra reads. */
function sessionsOnDisk(cwd: string): ReadonlySet<string> {
	const now = Date.now();
	const cached = listings.get(cwd);
	if (cached && now - cached.at < LISTING_TTL_MS) return cached.ids;
	const ids = new Set(diskSessionIds(cwd));
	listings.set(cwd, { ids, at: now });
	return ids;
}

/** The workspace of a session: the live one's, else the workspace whose folder holds its transcript. */
function workspaceOfSession(sessionId: string): string | undefined {
	const live = getSessionWorkspaceId(sessionId);
	if (live !== undefined) return live;
	const known = placed.get(sessionId);
	if (known !== undefined) return known;
	for (const workspace of listAllWorkspaceRecords()) {
		if (!sessionsOnDisk(workspace.worktreePath).has(sessionId)) continue;
		remember(placed, sessionId, workspace.id);
		return workspace.id;
	}
	return undefined;
}

/** Remembers where a listed or published session lives, so placing it later reads no folder. */
export function notePlacement(sessionId: string, workspaceId: string): void {
	if (placed.get(sessionId) !== workspaceId) remember(placed, sessionId, workspaceId);
}

/** Forgets where a deleted session lived. */
export function forgetSessionPlacement(sessionId: string): void {
	placed.delete(sessionId);
}

/** Places a resource in the host's live state, for grants scoped to a project, workspace or chat. */
export const resourceLocator: ResourceLocator = {
	projectOfWorkspace: (workspaceId) => {
		try {
			return getWorkspace(workspaceId).projectId;
		} catch {
			return undefined;
		}
	},
	workspaceOfSession,
	workspaceOfTerminal: terminalWorkspaceId,
	sessionOfDialog: extUiSessionId,
};

/** Whether the principal's grants let it read the session, as a `read` request naming it is checked. */
export function canReadSession(principal: Principal, sessionId: string): boolean {
	return canReach(principal, "read", { kind: "session", id: sessionId }, resourceLocator);
}

/** Whether the principal reads the resource (`principal` absent: an in-process caller, who reads anything). */
export function reads(principal: Principal | undefined, resource: AccessResource): boolean {
	return principal === undefined || canReach(principal, "read", resource, resourceLocator);
}

/** Whether a catalog shows the resource to the principal: it reads it, or holds a grant inside it. */
export function sees(principal: Principal | undefined, resource: AccessResource): boolean {
	return principal === undefined || canSee(principal, "read", resource, resourceLocator);
}

/** Whether the principal reads the whole host, so its catalogs need no filtering. */
export function readsHost(principal: Principal | undefined): boolean {
	return principal === undefined || hasHostAccess(principal, "read");
}

/** Whether the principal may see and answer the extension dialog: who may prompt, unless it asks for more. */
export function canAnswerDialog(
	principal: Principal | undefined,
	request: Extract<ExtUiRequest, { kind: "select" | "confirm" | "input" | "editor" }>,
): boolean {
	if (principal === undefined) return true;
	if (request.answerAccess === "admin") return hasHostAccess(principal, "admin");
	const access: MethodAccess = request.answerAccess ?? "write";
	return canReach(principal, access, { kind: "session", id: request.sessionId }, resourceLocator);
}

/** Refuses, before dispatch, a reply to an extension dialog the principal may not answer. */
export function authorizeDialogReply(principal: Principal, method: string, params: unknown): void {
	if (method !== "session.extUiReply" || typeof params !== "object" || params === null) return;
	const response: unknown = Reflect.get(params, "response");
	const id = typeof response === "object" && response !== null ? Reflect.get(response, "id") : null;
	const request = typeof id === "string" ? pendingExtUiRequest(id) : undefined;
	if (request && !canAnswerDialog(principal, request)) throw new AccessDeniedError();
}

/** The places a file change touches, as `[workspaceId, path]`; `null` for a method that changes no file. */
function changedPlaces(method: string, params: object): [unknown, unknown][] | null {
	const at = (key: string): unknown => Reflect.get(params, key);
	const beside = (folder: unknown, name: unknown) =>
		typeof folder === "string" && typeof name === "string" ? join(folder, name) : undefined;
	const nameOf = (path: unknown) => (typeof path === "string" ? basename(path) : undefined);
	const source: [unknown, unknown] = [at("sourceWorkspaceId"), at("sourcePath")];
	const copy: [unknown, unknown] = [
		at("destinationWorkspaceId"),
		beside(at("destinationDirectory"), nameOf(at("sourcePath"))),
	];
	const own: [unknown, unknown] = [at("workspaceId"), at("path")];
	switch (method) {
		case "fs.copy":
			return [copy];
		case "fs.move":
			return [source, copy];
		case "fs.delete":
			return [own];
		case "fs.rename": {
			const [workspaceId, path] = own;
			const folder = typeof path === "string" ? dirname(path) : undefined;
			return [own, [workspaceId, beside(folder, at("name"))]];
		}
		default:
			return null;
	}
}

/** Refuses, before dispatch, a guest's change to the folders the host loads code from: it would run there without the owner. */
export function authorizeFileChange(principal: Principal, method: string, params: unknown): void {
	if (typeof params !== "object" || params === null) return;
	for (const [id, path] of changedPlaces(method, params) ?? []) {
		if (typeof id !== "string") throw new AccessDeniedError();
		if (canReach(principal, "execute", { kind: "workspace", id }, resourceLocator)) continue;
		if (typeof path !== "string" || isHostLoadedPath(path || ".", getWorkspace(id).worktreePath))
			throw new AccessDeniedError();
	}
}

/** The chat state as the principal may see it: a dialog it may not answer shows only that the chat waits. */
export function stateFor(principal: Principal | undefined, state: SessionState): SessionState {
	const input = state.needsInput;
	if (input?.kind !== "dialog" || canAnswerDialog(principal, input.request)) return state;
	return { ...state, needsInput: null, awaitingOther: true };
}

export function recordFor(
	principal: Principal | undefined,
	record: SessionStateRecord,
): SessionStateRecord {
	const state = stateFor(principal, record.state);
	return state === record.state ? record : { ...record, state };
}

/** The workspace as the principal may see it: questions it was settled with name only chats it reads. */
export function workspaceFor(principal: Principal | undefined, workspace: Workspace): Workspace {
	const { settledQuestions, ...rest } = workspace;
	if (!settledQuestions) return workspace;
	const questions = Object.entries(settledQuestions);
	const shown = questions.filter(([id]) => reads(principal, { kind: "session", id }));
	if (shown.length === questions.length) return workspace;
	return shown.length ? { ...rest, settledQuestions: Object.fromEntries(shown) } : rest;
}

/** Who sent a message or answer to `resource`, for its `thinkrail-author` entry and the guest tool policy. */
export function senderOf(
	principal: Principal | undefined,
	resource: AccessResource,
	author: MessageAuthor | undefined,
): TurnSender {
	if (!principal) return "host";
	const { personId, name } = author ?? { personId: principal.id, name: principal.id };
	const guests = canReach(principal, "execute", resource, resourceLocator)
		? []
		: [{ personId, name }];
	return { ...(author ? { author } : {}), guests };
}

/** A 403 for an HTTP request or side socket the principal may not make, or `null` to serve it. */
export function refusedRoute(principal: Principal, url: URL, method: string): Response | null {
	const route = routeAccess(url, method);
	if (!route) return null;
	try {
		if (route.shared && route.resources.length === 0) {
			if (!holdsGrant(principal, route.access)) throw new AccessDeniedError();
		} else {
			authorizeAccess(principal, route.access, route.resources, resourceLocator);
		}
		return null;
	} catch (error) {
		if (!(error instanceof AccessDeniedError)) throw error;
		return new Response("forbidden", {
			status: 403,
			headers: { "Content-Type": "text/plain", "X-Content-Type-Options": "nosniff" },
		});
	}
}
