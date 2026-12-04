import { describe, expect, test } from "bun:test";
import type { PanelHost } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ComparePanel from "../compare/ComparePanel";
import { API_VERSION } from "../load";
import SessionPanel from "../session/SessionPanel";
import { INITIAL_VIEW, MAX_FOLDS } from "../session/viewState";
import { DEFAULT_LIST_VIEW } from "../viewState";
import HubPanel from "./HubPanel";
import {
	focusIntent,
	intentLinks,
	openComparisonTab,
	openSessionTab,
	parseFocusIntent,
	parseHubIntent,
} from "./intents";
import {
	type HubAction,
	type HubState,
	hubCollapsed,
	hubReducer,
	INITIAL_HUB,
	MAX_COMPARISONS,
	MAX_NAME,
	MAX_SESSIONS,
	parseHubViewState,
	SAVE_BUDGET,
	savedHub,
} from "./state";

const t = currentTranslator();
const noop = () => {};
const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

function host(overrides: Partial<PanelHost> = {}): PanelHost {
	return {
		query: () => new Promise(() => {}),
		openChat: noop,
		openPanel: noop,
		renderToolCall: () => null,
		openFile: noop,
		scope: { workspaceId: "w1", projectId: "p1" },
		hostProtocol: 130,
		hostApiVersion: API_VERSION,
		...overrides,
	};
}

function run(...actions: HubAction[]): HubState {
	return actions.reduce(hubReducer, INITIAL_HUB);
}

const open = (
	sessionId: string,
	extra: Partial<Extract<HubAction, { type: "openSession" }>> = {},
) => ({ type: "openSession", sessionId, name: `Session ${sessionId}`, ...extra }) as const;

const pair = (a: string, b: string) =>
	({ type: "openComparison", a, b, nameA: `Session ${a}`, nameB: `Session ${b}` }) as const;

describe("the hub's items", () => {
	test("opening a session adds it and shows it; opening it again selects it without a second item", () => {
		const one = run(open("s1"));
		expect(one.route).toEqual({ kind: "session", sessionId: "s1" });
		expect(one.sessions).toEqual([{ sessionId: "s1", name: "Session s1", view: INITIAL_VIEW }]);
		expect(one.request).toBeNull();
		const back = run(open("s1"), { type: "project", view: "usage" }, open("s1", { name: null }));
		expect(back.sessions).toHaveLength(1);
		expect(back.sessions[0]?.name).toBe("Session s1");
		expect(back.route).toEqual({ kind: "session", sessionId: "s1" });
		expect(back.project).toBe("usage");
	});

	test("opening at an event shows the trace there and hands the session a request", () => {
		const state = run(open("s1", { eventId: "e7" }));
		expect(state.sessions[0]?.view).toMatchObject({
			section: "trace",
			mode: "tree",
			selectedId: "e7",
		});
		expect(state.request).toEqual({ sessionId: "s1", eventId: "e7", seq: 1 });
		const again = hubReducer(state, open("s1", { section: "files" }));
		expect(again.request).toEqual({ sessionId: "s1", section: "files", seq: 2 });
		expect(again.sessions[0]?.view.section).toBe("files");
		expect(hubReducer(again, { type: "project", view: "sessions" }).request).toBeNull();
	});

	test("the lists keep the newest items: the oldest is closed first", () => {
		const sessions = run(...Array.from({ length: MAX_SESSIONS + 1 }, (_, at) => open(`s${at}`)));
		expect(sessions.sessions).toHaveLength(MAX_SESSIONS);
		expect(sessions.sessions[0]?.sessionId).toBe("s1");
		expect(sessions.route).toEqual({ kind: "session", sessionId: `s${MAX_SESSIONS}` });
		const pairs = run(
			...Array.from({ length: MAX_COMPARISONS + 1 }, (_, at) => pair(`a${at}`, "b")),
		);
		expect(pairs.comparisons).toHaveLength(MAX_COMPARISONS);
		expect(pairs.comparisons[0]?.a).toBe("a1");
	});

	test("closing the shown item returns to the last project view; closing another keeps the place", () => {
		const state = run(
			{ type: "project", view: "hotspots" },
			open("s1"),
			open("s2"),
			pair("s1", "s2"),
		);
		const other = hubReducer(state, { type: "closeSession", sessionId: "s1" });
		expect(other.route).toEqual({ kind: "compare", a: "s1", b: "s2" });
		expect(other.sessions.map((item) => item.sessionId)).toEqual(["s2"]);
		const shown = hubReducer(state, { type: "closeComparison", a: "s1", b: "s2" });
		expect(shown.route).toEqual({ kind: "project", view: "hotspots" });
		expect(shown.comparisons).toEqual([]);
		expect(hubReducer(state, { type: "closeSession", sessionId: "nope" })).toBe(state);
	});

	test("Close all empties its group and leaves the shown item only when it was in it", () => {
		const state = run(open("s1"), pair("s1", "s2"), open("s2"));
		const sessions = hubReducer(state, { type: "closeSessions" });
		expect(sessions.sessions).toEqual([]);
		expect(sessions.comparisons).toHaveLength(1);
		expect(sessions.route).toEqual({ kind: "project", view: "overview" });
		const comparisons = hubReducer(state, { type: "closeComparisons" });
		expect(comparisons.route).toEqual({ kind: "session", sessionId: "s2" });
		expect(comparisons.comparisons).toEqual([]);
	});

	test("a view or name reported by a session no longer open, or unchanged, changes nothing", () => {
		const state = run(open("s1"));
		expect(
			hubReducer(state, { type: "sessionView", sessionId: "gone", view: { section: "files" } }),
		).toBe(state);
		expect(
			hubReducer(state, { type: "sessionView", sessionId: "s1", view: { section: "overview" } }),
		).toBe(state);
		expect(hubReducer(state, { type: "sessionName", sessionId: "s1", name: "Session s1" })).toBe(
			state,
		);
		const moved = hubReducer(state, {
			type: "sessionView",
			sessionId: "s1",
			view: { section: "errors", chain: 2 },
		});
		expect(moved.sessions[0]?.view).toEqual({ ...INITIAL_VIEW, section: "errors", chain: 2 });
		const named = hubReducer(state, {
			type: "sessionName",
			sessionId: "s1",
			name: "x".repeat(500),
		});
		expect(named.sessions[0]?.name).toHaveLength(MAX_NAME);
	});

	test("a comparison keeps its names and its All steps / Differences switch", () => {
		const state = run(pair("a", "b"));
		const switched = hubReducer(state, {
			type: "comparisonView",
			a: "a",
			b: "b",
			differences: true,
		});
		expect(switched.comparisons[0]?.differences).toBe(true);
		const renamed = hubReducer(switched, {
			type: "comparisonNames",
			a: "a",
			b: "b",
			nameA: "Fix",
			nameB: "Retry",
		});
		expect(renamed.comparisons[0]).toMatchObject({
			nameA: "Fix",
			nameB: "Retry",
			differences: true,
		});
		expect(hubReducer(renamed, pair("a", "b")).comparisons[0]?.differences).toBe(true);
	});
});

describe("the hub's project views", () => {
	const searched = run(
		{ type: "list", update: (list) => ({ ...list, label: "good" }) },
		{ type: "search", text: "tool:bash" },
	);

	test("a view's item closes the search; the table's filters stay only with Sessions", () => {
		expect(searched.list.results).toBe(true);
		const usage = hubReducer(searched, { type: "project", view: "usage" });
		expect(usage.list).toMatchObject({ results: false, search: "", label: null });
		expect(usage.project).toBe("usage");
		expect(hubReducer(searched, { type: "project", view: "sessions" }).list.label).toBe("good");
	});

	test("a view asked with a scope switches to it, dropping the table's filters", () => {
		const all = hubReducer(searched, { type: "project", view: "findings", scope: "all" });
		expect(all.route).toEqual({ kind: "project", view: "findings" });
		expect(all.list.scope).toBe("all");
		const same = hubReducer(searched, { type: "project", view: "sessions", scope: "project" });
		expect(same.list.label).toBe("good");
	});

	test("Show sessions lands on the table filtered to the server's sessions", () => {
		const state = run(
			{ type: "list", update: (list) => ({ ...list, byDay: true, label: "good" }) },
			{ type: "project", view: "hotspots" },
			{ type: "showSessions", label: "src/a.ts", ids: ["s1", "s2"] },
		);
		expect(state.route).toEqual({ kind: "project", view: "sessions" });
		expect(state.list).toMatchObject({
			byDay: false,
			results: false,
			label: null,
			filter: { label: "src/a.ts", ids: ["s1", "s2"] },
		});
	});

	test("typing a search over a session shows the results over the last project view", () => {
		const state = run({ type: "project", view: "ab" }, open("s1"), {
			type: "search",
			text: "lint",
		});
		expect(state.route).toEqual({ kind: "project", view: "ab" });
		expect(state.list).toMatchObject({ search: "lint", results: true });
		const down = run(open("s1"), { type: "results" });
		expect(down.route).toEqual({ kind: "project", view: "overview" });
		expect(down.list.results).toBe(true);
	});
});

describe("intents", () => {
	test("the hub takes sessions, comparisons and project views, each field checked", () => {
		expect(parseHubIntent({ kind: "session", sessionId: "s1" })).toEqual({
			kind: "session",
			sessionId: "s1",
		});
		expect(
			parseHubIntent({
				kind: "session",
				sessionId: "s1",
				eventId: "e1",
				section: "files",
				name: "Fix",
				extra: true,
			}),
		).toEqual({ kind: "session", sessionId: "s1", eventId: "e1", section: "files", name: "Fix" });
		expect(
			parseHubIntent({ kind: "session", sessionId: "s1", eventId: 3, section: "graphs" }),
		).toEqual({ kind: "session", sessionId: "s1" });
		expect(parseHubIntent({ kind: "compare", a: "a", b: "b", nameA: "A" })).toEqual({
			kind: "compare",
			a: "a",
			b: "b",
			nameA: "A",
		});
		expect(parseHubIntent({ kind: "project", view: "findings", scope: "all" })).toEqual({
			kind: "project",
			view: "findings",
			scope: "all",
		});
		expect(parseHubIntent({ kind: "project", view: "sequences", scope: "galaxy" })).toEqual({
			kind: "project",
			view: "sequences",
		});
		expect(parseHubIntent({ kind: "project", view: "overview" })).toEqual({
			kind: "project",
			view: "overview",
		});
		for (const bad of [
			null,
			"session",
			[],
			{ kind: "session" },
			{ kind: "session", sessionId: "" },
			{ kind: "compare", a: "a", b: "a" },
			{ kind: "compare", a: "a" },
			{ kind: "project", view: "graphs" },
			{ kind: "focus", section: "trace" },
		])
			expect(parseHubIntent(bad)).toBeNull();
	});

	test("an intent does what the matching click does", () => {
		const state = run(
			{ type: "intent", intent: { kind: "session", sessionId: "s1", eventId: "e1" } },
			{ type: "intent", intent: { kind: "compare", a: "s1", b: "s2" } },
		);
		expect(state.sessions[0]).toMatchObject({ sessionId: "s1", name: null });
		expect(state.route).toEqual({ kind: "compare", a: "s1", b: "s2" });
		const findings = hubReducer(state, {
			type: "intent",
			intent: { kind: "project", view: "findings", scope: "all" },
		});
		expect(findings.route).toEqual({ kind: "project", view: "findings" });
		expect(findings.list.scope).toBe("all");
	});

	test("a session tab takes focus intents naming a section or an event", () => {
		expect(parseFocusIntent({ kind: "focus", section: "errors", eventId: "e1" })).toEqual({
			section: "errors",
			eventId: "e1",
		});
		expect(parseFocusIntent({ kind: "focus", eventId: "e1" })).toEqual({ eventId: "e1" });
		expect(parseFocusIntent({ kind: "focus", section: "graphs" })).toBeNull();
		expect(parseFocusIntent({ kind: "session", sessionId: "s1" })).toBeNull();
		expect(focusIntent({ ...INITIAL_VIEW, section: "cost" })).toEqual({
			kind: "focus",
			section: "cost",
		});
	});

	test("a standalone tab's links open the hub with an intent", () => {
		const sent: unknown[] = [];
		const links = intentLinks(host({ openPanel: (...args) => sent.push(args) }));
		links.session({ sessionId: "s1", name: "Fix" }, "e1");
		links.session({ sessionId: "s2", name: null });
		links.compare({ sessionId: "a", name: "A" }, { sessionId: "b", name: "B" });
		links.project("findings", "all");
		expect(sent).toEqual([
			["sessions", {}, undefined, { kind: "session", sessionId: "s1", eventId: "e1", name: "Fix" }],
			["sessions", {}, undefined, { kind: "session", sessionId: "s2" }],
			["sessions", {}, undefined, { kind: "compare", a: "a", b: "b", nameA: "A", nameB: "B" }],
			["sessions", {}, undefined, { kind: "project", view: "findings", scope: "all" }],
		]);
	});
});

describe("Open in new tab", () => {
	test("a session moves to its own tab on its section and selection, and leaves the hub", () => {
		const sent: unknown[] = [];
		const state = run(open("s1"), open("s2"));
		const view = { ...INITIAL_VIEW, section: "trace" as const, selectedId: "e3" };
		const action = openSessionTab(
			host({ openPanel: (...args) => sent.push(args) }),
			t,
			"s2",
			view,
			"Fix login",
		);
		expect(sent).toEqual([
			[
				"session",
				{ sessionId: "s2" },
				"Insights: Fix login",
				{ kind: "focus", section: "trace", eventId: "e3" },
			],
		]);
		const after = hubReducer(state, action);
		expect(after.sessions.map((item) => item.sessionId)).toEqual(["s1"]);
		expect(after.route).toEqual({ kind: "project", view: "overview" });
	});

	test("a comparison moves to its own A ↔ B tab and leaves the hub", () => {
		const sent: unknown[] = [];
		const state = run(pair("a", "b"));
		const item = state.comparisons[0];
		if (!item) throw new Error("no comparison");
		const action = openComparisonTab(host({ openPanel: (...args) => sent.push(args) }), t, item);
		expect(sent).toEqual([["compare", { a: "a", b: "b" }, "Insights: Session a ↔ Session b"]]);
		expect(hubReducer(state, action).comparisons).toEqual([]);
	});
});

describe("the hub's saved state", () => {
	test("reads back what it saved, without the requests in flight", () => {
		const state = run(
			{ type: "project", view: "usage" },
			open("s1", { eventId: "e1" }),
			pair("s1", "s2"),
			{ type: "comparisonView", a: "s1", b: "s2", differences: true },
			{ type: "list", update: (list) => ({ ...list, byDay: true, scope: "all" }) },
		);
		const read = parseHubViewState(JSON.parse(JSON.stringify(savedHub(state))));
		expect(read).toEqual({ ...state, request: null, seq: 0 });
	});

	test("nothing saved, or not an object, is a fresh hub on the Overview", () => {
		for (const value of [undefined, null, 3, "hub", []])
			expect(parseHubViewState(value)).toEqual(INITIAL_HUB);
		expect(INITIAL_HUB.route).toEqual({ kind: "project", view: "overview" });
	});

	test("a state saved before the Overview keeps the project view it names", () => {
		const read = parseHubViewState({
			route: { kind: "project", view: "hotspots" },
			project: "hotspots",
			list: { scope: "all" },
		});
		expect(read.route).toEqual({ kind: "project", view: "hotspots" });
		expect(read.project).toBe("hotspots");
		expect(read.list.scope).toBe("all");
		expect(parseHubViewState({ project: "sessions" }).route).toEqual({
			kind: "project",
			view: "sessions",
		});
	});

	test("a malformed field falls back alone; a route to an item not open falls back to the project view", () => {
		const read = parseHubViewState({
			route: { kind: "session", sessionId: "gone" },
			project: "hotspots",
			sessions: [
				{ sessionId: "s1", name: 4, view: { section: "errors", chain: "two" } },
				{ name: "no id" },
				{ sessionId: "s1", name: "duplicate" },
				"s9",
			],
			comparisons: [
				{ a: "a", b: "b", nameA: "A", differences: "yes" },
				{ a: "a", b: "a" },
			],
			list: { scope: "all", byDay: "no" },
		});
		expect(read.route).toEqual({ kind: "project", view: "hotspots" });
		expect(read.sessions).toEqual([
			{ sessionId: "s1", name: null, view: { ...INITIAL_VIEW, section: "errors" } },
		]);
		expect(read.comparisons).toEqual([
			{ a: "a", b: "b", nameA: "A", nameB: null, differences: false },
		]);
		expect(read.list).toEqual({ ...DEFAULT_LIST_VIEW, scope: "all" });
		expect(parseHubViewState({ route: { kind: "project", view: "graphs" } }).route).toEqual({
			kind: "project",
			view: "overview",
		});
		expect(parseHubViewState({ sessions: "s1", comparisons: {}, list: 3 })).toEqual(INITIAL_HUB);
	});

	test("a saved list longer than the cap keeps its newest items", () => {
		const read = parseHubViewState({
			sessions: Array.from({ length: MAX_SESSIONS + 3 }, (_, at) => ({ sessionId: `s${at}` })),
		});
		expect(read.sessions).toHaveLength(MAX_SESSIONS);
		expect(read.sessions[0]?.sessionId).toBe("s3");
	});

	test("stays under its budget: hidden folds go first, then the shown ones, the filter, the oldest items", () => {
		const folds = Array.from({ length: MAX_FOLDS }, (_, at) => [`event-${at}`, true] as const);
		const folded = (state: HubState, sessionId: string) =>
			hubReducer(state, { type: "sessionView", sessionId, view: { open: folds, top: "event-1" } });
		const state = folded(folded(run(open("s1"), open("s2")), "s1"), "s2");
		const fits = (budget: number) => savedHub(state, budget);
		const small = JSON.stringify(savedHub(run(open("s1"), open("s2")))).length;
		const shownOnly = fits(
			JSON.stringify({ ...state, sessions: [state.sessions[1]] }).length + 400,
		);
		expect(shownOnly.sessions[0]?.view.open).toEqual([]);
		expect(shownOnly.sessions[1]?.view.open).toHaveLength(MAX_FOLDS);
		const none = fits(small + 100);
		expect(none.sessions.map((item) => item.view.open.length)).toEqual([0, 0]);
		const tight = fits(small - 50);
		expect(tight.sessions.map((item) => item.sessionId)).toEqual(["s2"]);
		expect(JSON.stringify(savedHub(state)).length).toBeLessThanOrEqual(SAVE_BUDGET);
		expect(savedHub(run(open("s1")))).toEqual({
			route: { kind: "session", sessionId: "s1" },
			project: "overview",
			sessions: [{ sessionId: "s1", name: "Session s1", view: INITIAL_VIEW }],
			comparisons: [],
			list: DEFAULT_LIST_VIEW,
		});
	});

	test("many ticked rows give way before the open items, and the saved state always fits its budget", () => {
		const picks = Array.from({ length: 70 }, (_, at) => ({
			sessionId: `row-${at}`,
			title: null,
			firstPrompt: "p".repeat(140),
			start: 1_730_000_000_000 + at,
			calls: at,
			labels: [],
		}));
		const ticked = run(open("s1"), open("s2"), pair("s1", "s2"), {
			type: "list",
			update: (list) => ({ ...list, picks }),
		});
		const saved = savedHub(ticked);
		expect(JSON.stringify(saved).length).toBeLessThanOrEqual(SAVE_BUDGET);
		expect(saved.list.picks).toEqual([]);
		expect(saved.sessions.map((item) => item.sessionId)).toEqual(["s1", "s2"]);
		expect(saved.comparisons).toHaveLength(1);
		expect(parseHubViewState(JSON.parse(JSON.stringify(saved))).sessions).toHaveLength(2);

		const huge = run(open("s1"), {
			type: "list",
			update: (list) => ({ ...list, search: "x".repeat(SAVE_BUDGET) }),
		});
		const bare = savedHub(huge);
		expect(JSON.stringify(bare).length).toBeLessThanOrEqual(SAVE_BUDGET);
		expect(bare.list).toEqual(DEFAULT_LIST_VIEW);
		expect(bare.sessions.map((item) => item.sessionId)).toEqual(["s1"]);
		expect(JSON.stringify(savedHub(huge, 10))).not.toContain("s1");
	});
});

describe("the hub panel", () => {
	const nav = (markup: string) => {
		const at = markup.indexOf('data-testid="hub-nav"');
		return markup.slice(markup.lastIndexOf("<", at), markup.indexOf("</nav>", at));
	};

	test("opens on the Overview: the project's views, the scope switch, search and the empty groups", () => {
		const markup = html(<HubPanel host={host()} params={{}} />);
		const items = [...nav(markup).matchAll(/data-testid="hub-nav-([a-z]+)"/g)].map((m) => m[1]);
		expect(items).toEqual([
			"overview",
			"sessions",
			"findings",
			"usage",
			"hotspots",
			"sequences",
			"ab",
		]);
		expect(markup).toMatch(/aria-current="page" data-testid="hub-nav-overview"/);
		expect(nav(markup)).toContain(">Overview<");
		expect(nav(markup)).toContain(">Patterns<");
		expect(nav(markup)).toContain(
			'data-testid="session-insights-scope-project" data-active="true"',
		);
		expect(nav(markup)).toContain('data-testid="session-insights-search"');
		expect(nav(markup)).toContain("Sessions you open show here.");
		expect(markup).not.toContain('data-testid="hub-sessions-list"');
		expect(markup).toMatch(
			/data-testid="hub-crumbs"[\s\S]*>Project<[\s\S]*aria-current="page"[^>]*>Overview</,
		);
		expect(markup).toContain('data-testid="project-overview-loading"');
		expect(markup).toContain('data-testid="session-insights-refresh"');
		const sessions = html(
			<HubPanel
				host={host({ viewState: { route: { kind: "project", view: "sessions" } } })}
				params={{}}
			/>,
		);
		expect(sessions).toContain('data-testid="hub-sessions-list" data-active="true"');
		expect(sessions).toContain('data-testid="session-insights-loading"');
	});

	test("a tab brought back shows its open sessions, the shown one's sections nested, and that session", () => {
		const saved = savedHub(run(open("s1"), pair("s1", "s2"), open("s2", { section: "errors" })));
		const markup = html(<HubPanel host={host({ viewState: saved })} params={{}} />);
		expect(nav(markup)).toMatch(
			/data-testid="hub-nav-session" data-session-id="s1" data-shown="false"/,
		);
		expect(nav(markup)).toMatch(
			/data-testid="hub-nav-session" data-session-id="s2" data-shown="true"/,
		);
		const sections = [...nav(markup).matchAll(/data-testid="hub-nav-section-([a-z]+)"/g)].map(
			(m) => m[1],
		);
		expect(sections).toEqual(["overview", "trace", "subagents", "errors", "cost", "files"]);
		expect(nav(markup)).toMatch(/aria-current="page" data-testid="hub-nav-section-errors"/);
		expect(nav(markup)).toContain("Session s1 ↔ Session s2");
		expect(markup).toContain('data-testid="session-insights-session" data-session-id="s2"');
		expect(markup).toContain('data-section="errors"');
		expect(markup).not.toContain('data-testid="session-insights-section-overview"');
		expect(markup).toMatch(/>Session s2<[\s\S]*aria-current="page"[^>]*>Errors</);
		expect(markup).not.toContain('data-testid="session-insights-refresh"');
	});

	test("a project view mounts only its own section; By day shows the day view", () => {
		const findings = html(
			<HubPanel
				host={host({ viewState: { route: { kind: "project", view: "findings" } } })}
				params={{}}
			/>,
		);
		expect(findings).toContain('data-testid="stats-view" data-section="findings"');
		expect(findings).not.toContain('data-testid="session-insights-list"');
		expect(findings).not.toContain('data-testid="hub-sessions-list"');
		const days = html(
			<HubPanel
				host={host({
					viewState: { route: { kind: "project", view: "sessions" }, list: { byDay: true } },
				})}
				params={{}}
			/>,
		);
		expect(days).toContain('data-testid="day-loading"');
		expect(days).toContain('data-testid="hub-sessions-days" data-active="true"');
	});

	test("a comparison shows both sessions and offers Open in new tab", () => {
		const saved = savedHub(run(pair("a", "b")));
		const markup = html(<HubPanel host={host({ viewState: saved })} params={{}} />);
		expect(markup).toContain('data-testid="compare-panel" data-a="a" data-b="b"');
		expect(markup).toContain('data-testid="hub-open-in-tab"');
		expect(markup).toMatch(/aria-current="page" data-testid="hub-nav-compare"/);
	});

	test("a server half of another version shows the update notice", () => {
		const markup = html(<HubPanel host={host({ hostApiVersion: 4 })} params={{}} />);
		expect(markup).toContain('data-testid="session-insights-update-host"');
		expect(markup).not.toContain('data-testid="session-insights-search"');
	});

	test("the navigation collapses into a menu once the list beside it would scroll sideways", () => {
		expect(hubCollapsed(955)).toBe(true);
		expect(hubCollapsed(1099)).toBe(true);
		expect(hubCollapsed(1100)).toBe(false);
		expect(hubCollapsed(Number.POSITIVE_INFINITY)).toBe(false);
	});
});

describe("standalone tabs", () => {
	test("a session tab keeps its section tab strip and a crumb back to the hub", () => {
		const markup = html(<SessionPanel host={host()} params={{ sessionId: "s1" }} />);
		expect(markup).toContain('data-testid="session-insights-section-overview"');
		expect(markup).toContain('data-testid="hub-link"');
		expect(markup).not.toContain('data-testid="hub-open-in-tab"');
	});

	test("a comparison tab has the crumb back to the hub", () => {
		const markup = html(<ComparePanel host={host()} params={{ a: "a", b: "b" }} />);
		expect(markup).toContain('data-testid="hub-link"');
		expect(markup).toContain('data-testid="compare-panel" data-a="a" data-b="b"');
	});
});
