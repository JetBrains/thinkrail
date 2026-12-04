import type { ScopeKind } from "../load";
import { requestedView, type SessionJump, type SessionRequest } from "../session/navigation";
import { INITIAL_VIEW, parseViewState, type SessionViewState } from "../session/viewState";
import { DEFAULT_LIST_VIEW, type ListViewState, readListViewState } from "../viewState";
import { type HubIntent, PROJECT_VIEWS, type ProjectView } from "./intents";

export const MAX_SESSIONS = 20;
export const MAX_COMPARISONS = 10;
/** A name longer than this is cut before the hub keeps it. */
export const MAX_NAME = 120;
/** The saved state stays under this many characters; the host persists up to 16 Ki per tab. */
export const SAVE_BUDGET = 15 * 1024;
/** Below this width the navigation collapses into a menu: its 200 px plus the 900 px the list needs unscrolled. */
export const HUB_NARROW = 1100;

export type HubRoute =
	| { kind: "project"; view: ProjectView }
	| { kind: "session"; sessionId: string }
	| { kind: "compare"; a: string; b: string };

export interface HubSession {
	sessionId: string;
	/** The session's title or quoted first prompt, `null` until it is known. */
	name: string | null;
	view: SessionViewState;
}

export interface HubComparison {
	a: string;
	b: string;
	nameA: string | null;
	nameB: string | null;
	/** *Differences* rather than *All steps*. */
	differences: boolean;
}

/** What the hub saves through `PanelHost.saveViewState`: ids, routes and each item's own view. */
export interface SavedHub {
	route: HubRoute;
	/** The project view last shown: closing the shown session or comparison returns there. */
	project: ProjectView;
	sessions: readonly HubSession[];
	comparisons: readonly HubComparison[];
	list: ListViewState;
}

export interface HubState extends SavedHub {
	/** A jump for session `sessionId`, handed to it as it mounts or while it shows; never saved. */
	request: (SessionRequest & { sessionId: string }) | null;
	seq: number;
}

export const INITIAL_HUB: HubState = {
	route: { kind: "project", view: "overview" },
	project: "overview",
	sessions: [],
	comparisons: [],
	list: DEFAULT_LIST_VIEW,
	request: null,
	seq: 0,
};

export type HubAction =
	| { type: "project"; view: ProjectView; scope?: ScopeKind | undefined }
	| { type: "showSessions"; label: string; ids: readonly string[] }
	| ({ type: "openSession"; sessionId: string; name?: string | null | undefined } & SessionJump)
	| { type: "closeSession"; sessionId: string }
	| { type: "closeSessions" }
	| { type: "sessionView"; sessionId: string; view: Partial<SessionViewState> }
	| { type: "sessionName"; sessionId: string; name: string }
	| {
			type: "openComparison";
			a: string;
			b: string;
			nameA?: string | null | undefined;
			nameB?: string | null | undefined;
	  }
	| { type: "closeComparison"; a: string; b: string }
	| { type: "closeComparisons" }
	| { type: "comparisonView"; a: string; b: string; differences: boolean }
	| { type: "comparisonNames"; a: string; b: string; nameA: string; nameB: string }
	| { type: "list"; update: (list: ListViewState) => ListViewState }
	| { type: "search"; text: string }
	| { type: "results" }
	| { type: "intent"; intent: HubIntent };

export function hubCollapsed(width: number): boolean {
	return width < HUB_NARROW;
}

export function sameRoute(x: HubRoute, y: HubRoute): boolean {
	switch (x.kind) {
		case "project":
			return y.kind === "project" && y.view === x.view;
		case "session":
			return y.kind === "session" && y.sessionId === x.sessionId;
		case "compare":
			return y.kind === "compare" && y.a === x.a && y.b === x.b;
	}
}

export function shownSession(state: SavedHub): HubSession | null {
	const { route } = state;
	if (route.kind !== "session") return null;
	return state.sessions.find((item) => item.sessionId === route.sessionId) ?? null;
}

export function shownComparison(state: SavedHub): HubComparison | null {
	const { route } = state;
	if (route.kind !== "compare") return null;
	return state.comparisons.find((item) => item.a === route.a && item.b === route.b) ?? null;
}

function samePair(item: { a: string; b: string }, a: string, b: string): boolean {
	return item.a === a && item.b === b;
}

function named(value: unknown): string | null {
	if (typeof value !== "string" || value.length === 0) return null;
	return value.length > MAX_NAME ? `${value.slice(0, MAX_NAME - 1)}…` : value;
}

function routeTo(state: HubState, route: HubRoute): HubState {
	return {
		...state,
		route,
		project: route.kind === "project" ? route.view : state.project,
		request: sameRoute(state.route, route) ? state.request : null,
	};
}

/** The list as a project view shows it: the search closed, the table's filters kept only on Sessions. */
export function listFor(list: ListViewState, view: ProjectView): ListViewState {
	const keep = view === "sessions";
	return {
		...list,
		results: false,
		search: "",
		label: keep ? list.label : null,
		filter: keep ? list.filter : null,
	};
}

function withScope(list: ListViewState, scope: ScopeKind | undefined): ListViewState {
	return scope === undefined || scope === list.scope
		? list
		: { ...list, scope, label: null, filter: null };
}

function changes<T extends object>(item: T, patch: Partial<T>): boolean {
	return Object.entries(patch).some(([key, value]) => item[key as keyof T] !== value);
}

function openSession(
	state: HubState,
	action: Extract<HubAction, { type: "openSession" }>,
): HubState {
	const { sessionId } = action;
	const jump: SessionJump = {
		...(action.section === undefined ? {} : { section: action.section }),
		...(action.eventId === undefined ? {} : { eventId: action.eventId }),
	};
	const jumps = jump.section !== undefined || jump.eventId !== undefined;
	const existing = state.sessions.find((item) => item.sessionId === sessionId);
	const view = existing?.view ?? INITIAL_VIEW;
	const item: HubSession = {
		sessionId,
		name: named(action.name) ?? existing?.name ?? null,
		view: jumps ? requestedView(view, jump) : view,
	};
	const sessions = existing
		? state.sessions.map((entry) => (entry.sessionId === sessionId ? item : entry))
		: [...state.sessions, item].slice(-MAX_SESSIONS);
	const routed = routeTo({ ...state, sessions }, { kind: "session", sessionId });
	if (!jumps) return routed;
	const seq = state.seq + 1;
	return { ...routed, seq, request: { ...jump, sessionId, seq } };
}

function openComparison(
	state: HubState,
	action: Extract<HubAction, { type: "openComparison" }>,
): HubState {
	const { a, b } = action;
	const existing = state.comparisons.find((item) => samePair(item, a, b));
	const item: HubComparison = {
		a,
		b,
		nameA: named(action.nameA) ?? existing?.nameA ?? null,
		nameB: named(action.nameB) ?? existing?.nameB ?? null,
		differences: existing?.differences ?? false,
	};
	const comparisons = existing
		? state.comparisons.map((entry) => (samePair(entry, a, b) ? item : entry))
		: [...state.comparisons, item].slice(-MAX_COMPARISONS);
	return routeTo({ ...state, comparisons }, { kind: "compare", a, b });
}

function backToProject(state: HubState, closed: (route: HubRoute) => boolean): HubState {
	return closed(state.route) ? routeTo(state, { kind: "project", view: state.project }) : state;
}

function updateSession(state: HubState, sessionId: string, patch: Partial<HubSession>): HubState {
	const item = state.sessions.find((entry) => entry.sessionId === sessionId);
	if (!item || !changes(item, patch)) return state;
	return {
		...state,
		sessions: state.sessions.map((entry) => (entry === item ? { ...item, ...patch } : entry)),
	};
}

function updateComparison(
	state: HubState,
	a: string,
	b: string,
	patch: Partial<HubComparison>,
): HubState {
	const item = state.comparisons.find((entry) => samePair(entry, a, b));
	if (!item || !changes(item, patch)) return state;
	return {
		...state,
		comparisons: state.comparisons.map((entry) => (entry === item ? { ...item, ...patch } : entry)),
	};
}

function fromIntent(intent: HubIntent): HubAction {
	switch (intent.kind) {
		case "session":
			return {
				type: "openSession",
				sessionId: intent.sessionId,
				name: intent.name,
				...(intent.section === undefined ? {} : { section: intent.section }),
				...(intent.eventId === undefined ? {} : { eventId: intent.eventId }),
			};
		case "compare":
			return {
				type: "openComparison",
				a: intent.a,
				b: intent.b,
				nameA: intent.nameA,
				nameB: intent.nameB,
			};
		case "project":
			return { type: "project", view: intent.view, scope: intent.scope };
	}
}

export function hubReducer(state: HubState, action: HubAction): HubState {
	switch (action.type) {
		case "project": {
			const routed = routeTo(state, { kind: "project", view: action.view });
			return { ...routed, list: withScope(listFor(state.list, action.view), action.scope) };
		}
		case "showSessions":
			return {
				...routeTo(state, { kind: "project", view: "sessions" }),
				list: {
					...state.list,
					byDay: false,
					results: false,
					label: null,
					filter: { label: action.label, ids: [...action.ids] },
				},
			};
		case "openSession":
			return openSession(state, action);
		case "closeSession": {
			const { sessionId } = action;
			if (!state.sessions.some((item) => item.sessionId === sessionId)) return state;
			return backToProject(
				{ ...state, sessions: state.sessions.filter((item) => item.sessionId !== sessionId) },
				(route) => route.kind === "session" && route.sessionId === sessionId,
			);
		}
		case "closeSessions":
			return backToProject({ ...state, sessions: [] }, (route) => route.kind === "session");
		case "sessionView": {
			const item = state.sessions.find((entry) => entry.sessionId === action.sessionId);
			if (!item || !changes(item.view, action.view)) return state;
			return updateSession(state, action.sessionId, { view: { ...item.view, ...action.view } });
		}
		case "sessionName":
			return updateSession(state, action.sessionId, { name: named(action.name) });
		case "openComparison":
			return openComparison(state, action);
		case "closeComparison": {
			const { a, b } = action;
			if (!state.comparisons.some((item) => samePair(item, a, b))) return state;
			return backToProject(
				{ ...state, comparisons: state.comparisons.filter((item) => !samePair(item, a, b)) },
				(route) => route.kind === "compare" && samePair(route, a, b),
			);
		}
		case "closeComparisons":
			return backToProject({ ...state, comparisons: [] }, (route) => route.kind === "compare");
		case "comparisonView":
			return updateComparison(state, action.a, action.b, { differences: action.differences });
		case "comparisonNames":
			return updateComparison(state, action.a, action.b, {
				nameA: named(action.nameA),
				nameB: named(action.nameB),
			});
		case "list":
			return { ...state, list: action.update(state.list) };
		case "search": {
			const list = {
				...state.list,
				search: action.text,
				results: state.list.results || action.text.trim() !== "",
			};
			const next = { ...state, list };
			return list.results && state.route.kind !== "project"
				? routeTo(next, { kind: "project", view: state.project })
				: next;
		}
		case "results": {
			const next = { ...state, list: { ...state.list, results: true } };
			return state.route.kind === "project"
				? next
				: routeTo(next, { kind: "project", view: state.project });
		}
		case "intent":
			return hubReducer(state, fromIntent(action.intent));
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function entries(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

function unique<T>(items: readonly T[], key: (item: T) => string): T[] {
	const seen = new Set<string>();
	return items.filter((item) => {
		const at = key(item);
		if (seen.has(at)) return false;
		seen.add(at);
		return true;
	});
}

function readSession(value: unknown): HubSession[] {
	if (!isRecord(value)) return [];
	const sessionId = id(value.sessionId);
	if (sessionId === null) return [];
	return [{ sessionId, name: named(value.name), view: parseViewState(value.view) }];
}

function readComparison(value: unknown): HubComparison[] {
	if (!isRecord(value)) return [];
	const a = id(value.a);
	const b = id(value.b);
	if (a === null || b === null || a === b) return [];
	return [
		{
			a,
			b,
			nameA: named(value.nameA),
			nameB: named(value.nameB),
			differences: value.differences === true,
		},
	];
}

function readRoute(
	value: unknown,
	sessions: readonly HubSession[],
	comparisons: readonly HubComparison[],
): HubRoute | null {
	if (!isRecord(value)) return null;
	if (value.kind === "project") {
		const view = PROJECT_VIEWS.find((option) => option === value.view);
		return view ? { kind: "project", view } : null;
	}
	if (value.kind === "session") {
		const item = sessions.find((entry) => entry.sessionId === value.sessionId);
		return item ? { kind: "session", sessionId: item.sessionId } : null;
	}
	if (value.kind === "compare") {
		const item = comparisons.find((entry) => entry.a === value.a && entry.b === value.b);
		return item ? { kind: "compare", a: item.a, b: item.b } : null;
	}
	return null;
}

/**
 * The hub's saved state read back field by field: a malformed field — the route, an item, the list —
 * falls back alone, and a route to an item no longer open falls back to the project view.
 */
export function parseHubViewState(value: unknown): HubState {
	if (!isRecord(value)) return INITIAL_HUB;
	const sessions = unique(
		entries(value.sessions).flatMap(readSession),
		(item) => item.sessionId,
	).slice(-MAX_SESSIONS);
	const comparisons = unique(
		entries(value.comparisons).flatMap(readComparison),
		(item) => `${item.a}\u0000${item.b}`,
	).slice(-MAX_COMPARISONS);
	const project = PROJECT_VIEWS.find((option) => option === value.project) ?? INITIAL_HUB.project;
	return {
		...INITIAL_HUB,
		route: readRoute(value.route, sessions, comparisons) ?? { kind: "project", view: project },
		project,
		sessions,
		comparisons,
		list: readListViewState(value.list),
	};
}

function fits(saved: SavedHub, budget: number): boolean {
	return JSON.stringify(saved).length <= budget;
}

function unfolded(item: HubSession): HubSession {
	return item.view.open.length === 0 && item.view.top === null
		? item
		: { ...item, view: { ...item.view, open: [], top: null } };
}

/**
 * What the hub saves, always under `budget` characters: when it would not fit, the trace folds of the
 * sessions not shown go first, then the shown one's, then the list's *Show sessions* filter, its ticks
 * and opened groups, then the oldest items not shown, then the rest of the list's view, and at last
 * everything but the project view.
 */
export function savedHub(state: HubState, budget = SAVE_BUDGET): SavedHub {
	const { route, project, list } = state;
	let saved: SavedHub = {
		route,
		project,
		sessions: state.sessions,
		comparisons: state.comparisons,
		list,
	};
	if (fits(saved, budget)) return saved;
	const shown = shownSession(saved);
	saved = {
		...saved,
		sessions: saved.sessions.map((item) => (item === shown ? item : unfolded(item))),
	};
	if (fits(saved, budget)) return saved;
	saved = { ...saved, sessions: saved.sessions.map(unfolded) };
	if (fits(saved, budget)) return saved;
	saved = { ...saved, list: { ...saved.list, filter: null } };
	if (fits(saved, budget)) return saved;
	saved = { ...saved, list: { ...saved.list, picks: [], toggled: [] } };
	while (!fits(saved, budget)) {
		const keptSession = shownSession(saved);
		const session = saved.sessions.find((item) => item !== keptSession);
		if (session) {
			saved = { ...saved, sessions: saved.sessions.filter((item) => item !== session) };
			continue;
		}
		const keptComparison = shownComparison(saved);
		const comparison = saved.comparisons.find((item) => item !== keptComparison);
		if (!comparison) break;
		saved = { ...saved, comparisons: saved.comparisons.filter((item) => item !== comparison) };
	}
	if (fits(saved, budget)) return saved;
	saved = { ...saved, list: DEFAULT_LIST_VIEW };
	if (fits(saved, budget)) return saved;
	return {
		route: { kind: "project", view: project },
		project,
		sessions: [],
		comparisons: [],
		list: DEFAULT_LIST_VIEW,
	};
}
