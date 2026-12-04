import {
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiExternalLinkLine,
	RiRefreshLine,
} from "@remixicon/react";
import type { PanelProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import type { SearchFilterKey, SessionRef } from "@thinkrail/pi-session-insights/core";
import { Button, IconButton } from "@thinkrail/ui/button";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { cn } from "@thinkrail/ui/utils";
import {
	Fragment,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useReducer,
	useRef,
	useState,
} from "react";
import { ComparisonView } from "../compare/ComparePanel";
import { sessionName } from "../copy";
import { DayView } from "../day/DayView";
import { PANEL_COMMANDS, PANEL_KEYS, PANEL_SCOPE } from "../keys";
import { useLabels } from "../labels/api";
import { LabelsButton } from "../labels/LabelsEditor";
import { hostServesThisVersion, listScope, openSession, type ScopeKind } from "../load";
import {
	IndexStatus,
	indexAnswered,
	LabelFilter,
	type ListSelection,
	type SessionFilter,
	SessionsBody,
	sessionsLabelled,
	useSessionsList,
} from "../SessionsList";
import type { RowLabels } from "../SessionsTable";
import { ALL_FILTER_KEYS, FILTER_KEYS } from "../search/query";
import { SearchBox } from "../search/SearchBox";
import { SearchView } from "../search/SearchView";
import { useSearch } from "../search/useSearch";
import { openPicked, pickOf, swapPicks, togglePick } from "../selection";
import { SESSION_SECTIONS, SessionView } from "../session/SessionPanel";
import type { SessionViewState } from "../session/viewState";
import { FindingsBadge } from "../stats/FindingsBadge";
import { type StatsActions, StatsView } from "../stats/StatsView";
import { tallyFindings, useFindings } from "../stats/useFindings";
import { useWidth } from "../width";
import { comparisonLabel, HubNav, PROJECT_ITEMS, sessionLabel } from "./HubNav";
import { type HubLinks, openComparisonTab, openSessionTab, parseHubIntent } from "./intents";
import { ProjectOverview, projectLinkAction } from "./overview/ProjectOverview";
import {
	type HubAction,
	type HubState,
	hubCollapsed,
	hubReducer,
	parseHubViewState,
	savedHub,
	shownComparison,
	shownSession,
} from "./state";

function panelClient(): string {
	return `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

interface Crumb {
	label: string;
	onClick?: () => void;
}

function CrumbParts({ parts }: { parts: readonly Crumb[] }) {
	return parts.map((part, index) => (
		<Fragment key={`${index}:${part.label}`}>
			{index > 0 ? (
				<RiArrowRightSLine aria-hidden className="size-14 shrink-0 text-text-subtle" />
			) : null}
			<span className="min-w-0 truncate">{part.label}</span>
		</Fragment>
	));
}

/** Where the hub is: the project, then the session or comparison, then the session's section. */
function Crumbs({ parts }: { parts: readonly Crumb[] }) {
	const t = useT();
	return (
		<nav aria-label={t("sessionInsights.hub.crumbs")} className="flex min-w-0 shrink">
			<ol data-testid="hub-crumbs" className="flex min-w-0 items-center gap-4 tr-text-metadata">
				{parts.map((part, index) => {
					const last = index === parts.length - 1;
					return (
						<li key={`${index}:${part.label}`} className="flex min-w-0 items-center gap-4">
							{index > 0 ? (
								<RiArrowRightSLine aria-hidden className="size-14 shrink-0 text-text-subtle" />
							) : null}
							{last || !part.onClick ? (
								<span
									aria-current={last ? "page" : undefined}
									className={cn("min-w-0 truncate", last ? "text-text-default" : "text-text-muted")}
									title={part.label}
								>
									{part.label}
								</span>
							) : (
								<button
									type="button"
									onClick={part.onClick}
									title={part.label}
									className="min-w-0 truncate rounded-sm text-text-muted hover:text-text-default focus-visible:focus-ring"
								>
									{part.label}
								</button>
							)}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}

function UpdateNotice() {
	const t = useT();
	return (
		<div
			data-testid="session-insights-update-host"
			className="flex flex-col items-center justify-center gap-8 p-16 text-center tr-text-ui text-text-muted"
		>
			{t("sessionInsights.updateHost")}
		</div>
	);
}

/**
 * The Insights hub: one tab per workspace with a navigation of the project's views, the sessions the user
 * opened and the comparisons, breadcrumbs over the shown one, and only that one mounted. Everything that
 * opens a session or a comparison adds (or selects) an item here; the hub keeps its place, its items and
 * each item's view through `PanelHost.saveViewState`, and takes the intents other tabs send it.
 */
export default function HubPanel({ host }: PanelProps) {
	const t = useT();
	const [hub, dispatch] = useReducer(hubReducer, host.viewState, parseHubViewState);
	const [searching, setSearching] = useState(false);
	const [client] = useState(panelClient);
	const [now] = useState(() => Date.now());
	const [attempt, setAttempt] = useState(0);
	const [menu, setMenu] = useState(false);
	const [root, setRoot] = useState<HTMLDivElement | null>(null);
	const collapsed = hubCollapsed(useWidth(root));
	const searchInput = useRef<HTMLInputElement>(null);
	const searchResults = useRef<HTMLDivElement>(null);
	const local = useLocalKeys(PANEL_SCOPE, PANEL_COMMANDS);
	const enabled = hostServesThisVersion(host);
	const { route, list: view } = hub;
	const scopeKind = view.scope;
	const latest = useRef(hub);
	const save = useEffectEvent((state: HubState) => host.saveViewState?.(savedHub(state)));
	useEffect(() => {
		latest.current = hub;
		save(hub);
	}, [hub]);
	const saveSessionView = (sessionId: string, state: SessionViewState) => {
		const action: HubAction = { type: "sessionView", sessionId, view: state };
		latest.current = hubReducer(latest.current, action);
		host.saveViewState?.(savedHub(latest.current));
		dispatch(action);
	};
	useEffect(
		() =>
			host.onIntent?.((value) => {
				const intent = parseHubIntent(value);
				if (intent) dispatch({ type: "intent", intent });
			}),
		[host],
	);
	const focusSearch = () => {
		if (!collapsed) {
			searchInput.current?.focus();
			return;
		}
		setMenu(true);
		requestAnimationFrame(() => searchInput.current?.focus());
	};
	const onSearchKey = useEffectEvent((event: KeyboardEvent) => {
		if (!enabled || isImeComposing(event) || local.match(event) !== PANEL_KEYS.search) return;
		const scoped =
			event.target instanceof Element ? event.target.closest("[data-key-scope]") : null;
		if (scoped !== root) return;
		event.preventDefault();
		focusSearch();
	});
	useEffect(() => {
		if (!root) return;
		const onKey = (event: KeyboardEvent) => onSearchKey(event);
		root.addEventListener("keydown", onKey);
		return () => root.removeEventListener("keydown", onKey);
	}, [root]);
	const search = useSearch(
		host,
		client,
		listScope(host, scopeKind),
		view.search,
		enabled && (searching || view.results),
	);
	const { view: list, busy, refresh } = useSessionsList(host, scopeKind);
	const indexed = enabled && indexAnswered(list, busy);
	const findings = useFindings(host, scopeKind, attempt, indexed);
	const labels = useLabels(host, null, enabled);
	const keys = scopeKind === "all" ? ALL_FILTER_KEYS : FILTER_KEYS;
	const links: HubLinks = {
		session: (session, eventId) =>
			dispatch({
				type: "openSession",
				sessionId: session.sessionId,
				name: session.name,
				...(eventId ? { eventId } : {}),
			}),
		compare: (a, b) =>
			dispatch({
				type: "openComparison",
				a: a.sessionId,
				b: b.sessionId,
				nameA: a.name,
				nameB: b.name,
			}),
		project: (to, scope) => dispatch({ type: "project", view: to, scope }),
	};
	const openAt = (session: SessionRef, eventId: string | null) =>
		links.session({ sessionId: session.sessionId, name: sessionName(t, session) }, eventId);
	const actions: StatsActions = {
		onShowSessions: (label, ids) => dispatch({ type: "showSessions", label, ids }),
		onOpenSession: openAt,
		onOpenFile: (workspaceId, path) => host.openFile(workspaceId, path),
	};
	const onScope = (scope: ScopeKind) =>
		dispatch({
			type: "list",
			update: (current) => ({ ...current, scope, label: null, filter: null }),
		});
	const onSearchText = (text: string) => {
		setSearching(true);
		dispatch({ type: "search", text });
	};
	const leaveSearch = () =>
		dispatch({ type: "list", update: (current) => ({ ...current, search: "", results: false }) });
	const filter: SessionFilter | null = view.label
		? {
				label: t("sessionInsights.labels.filterBar", { label: view.label }),
				ids: sessionsLabelled(labels, view.label),
			}
		: view.filter
			? { label: view.filter.label, ids: new Set(view.filter.ids) }
			: null;
	const labelsByRow = new Map((labels?.sessions ?? []).map((entry) => [entry.sessionId, entry]));
	const labelsOf = (sessionId: string) => labelsByRow.get(sessionId)?.labels ?? [];
	const rowLabels: RowLabels | null = labels
		? {
				of: labelsOf,
				edit: (row, cell) => (
					<LabelsButton
						host={host}
						sessionId={row.sessionId}
						labels={labelsOf(row.sessionId)}
						noted={labelsByRow.get(row.sessionId)?.noted ?? false}
						vocabulary={labels.vocabulary}
						data-grid-key={cell.key}
						data-grid-row={cell.row}
						data-grid-col={cell.col}
						tabIndex={cell.tabIndex}
					/>
				),
			}
		: null;
	const selection: ListSelection = {
		picks: view.picks,
		labelsOf: (pick) => (labels ? labelsOf(pick.sessionId) : pick.labels),
		now,
		onToggle: (row) =>
			dispatch({
				type: "list",
				update: (current) => ({
					...current,
					picks: togglePick(current.picks, pickOf(row, labelsOf(row.sessionId))),
				}),
			}),
		onSwap: () =>
			dispatch({
				type: "list",
				update: (current) => ({ ...current, picks: swapPicks(current.picks) }),
			}),
		onClear: () => dispatch({ type: "list", update: (current) => ({ ...current, picks: [] }) }),
		onCompare: () => {
			openPicked(links, t, view.picks);
		},
	};
	const findingsView = findings.polled.view;
	const tally =
		findingsView.kind === "ready" && !findings.polled.busy
			? tallyFindings(findingsView.value)
			: null;
	const thisProject =
		(list.kind === "ready"
			? list.result.projects.find((entry) => entry.id === host.scope.projectId)?.name
			: undefined) ?? null;
	const projectName =
		scopeKind === "all"
			? t("sessionInsights.scope.all")
			: (thisProject ?? t("sessionInsights.hub.nav.project"));
	const session = shownSession(hub);
	const comparison = shownComparison(hub);
	const results = route.kind === "project" && view.results;
	const home: Crumb = {
		label: projectName,
		onClick: () => dispatch({ type: "project", view: hub.project }),
	};
	const tail: Crumb[] = session
		? [
				{
					label: sessionLabel(t, session),
					onClick: () =>
						dispatch({ type: "openSession", sessionId: session.sessionId, section: "overview" }),
				},
				{
					label: t(
						SESSION_SECTIONS.find((entry) => entry.id === session.view.section)?.label ??
							"sessionInsights.session.section.overview",
					),
				},
			]
		: comparison
			? [{ label: comparisonLabel(t, comparison) }]
			: results
				? [{ label: t("sessionInsights.hub.search") }]
				: route.kind === "project"
					? [
							{
								label: t(
									PROJECT_ITEMS.find((item) => item.id === route.view)?.label ??
										"sessionInsights.hub.nav.sessions",
								),
							},
						]
					: [];
	const crumbs = [home, ...tail];
	const searchBox = enabled ? (
		<SearchBox
			value={view.search}
			onChange={onSearchText}
			onFocus={() => setSearching(true)}
			onEscape={() => {
				if (view.search || view.results) leaveSearch();
				else searchInput.current?.blur();
			}}
			onToResults={() => {
				if (!results) dispatch({ type: "results" });
				searchResults.current?.querySelector<HTMLElement>("[data-search-row]")?.focus();
			}}
			vocabulary={search.state.vocabulary}
			keys={keys}
			inputRef={searchInput}
		/>
	) : null;
	const nav = (
		<HubNav
			state={hub}
			project={thisProject}
			scope={scopeKind}
			onScope={onScope}
			search={searchBox}
			results={results}
			findingsBadge={
				tally ? <FindingsBadge tally={tally} testId="hub-findings-badge" tooltip /> : null
			}
			onAction={(action) => {
				setMenu(false);
				dispatch(action);
			}}
		/>
	);
	const sessionsShown = route.kind === "project" && route.view === "sessions" && !results;
	const tools: ReactNode = sessionsShown ? (
		<span className="flex min-w-0 items-center gap-8">
			<fieldset
				aria-label={t("sessionInsights.hub.layout")}
				className="flex shrink-0 items-center gap-2"
			>
				<ToggleSegment
					testid="hub-sessions-list"
					label={t("sessionInsights.hub.list")}
					active={!view.byDay}
					onClick={() =>
						dispatch({ type: "list", update: (current) => ({ ...current, byDay: false }) })
					}
				/>
				<ToggleSegment
					testid="hub-sessions-days"
					label={t("sessionInsights.hub.byDay")}
					active={view.byDay}
					onClick={() =>
						dispatch({
							type: "list",
							update: (current) => ({ ...current, byDay: true, label: null, filter: null }),
						})
					}
				/>
			</fieldset>
			{labels && !view.byDay ? (
				<LabelFilter
					vocabulary={labels.vocabulary}
					value={view.label}
					onChange={(label) =>
						dispatch({ type: "list", update: (current) => ({ ...current, filter: null, label }) })
					}
				/>
			) : null}
		</span>
	) : comparison ? (
		<Button
			variant="outline"
			size="s"
			iconLeft={RiExternalLinkLine}
			data-testid="hub-open-in-tab"
			onClick={() => dispatch(openComparisonTab(host, t, comparison))}
		>
			{t("sessionInsights.hub.openInTab")}
		</Button>
	) : null;
	const body: ReactNode = !enabled ? (
		<UpdateNotice />
	) : session ? (
		<SessionView
			key={session.sessionId}
			host={host}
			sessionId={session.sessionId}
			initial={session.view}
			onSave={(state) => saveSessionView(session.sessionId, state)}
			request={hub.request?.sessionId === session.sessionId ? hub.request : null}
			links={links}
			tabs={false}
			onSection={(section) =>
				dispatch({ type: "sessionView", sessionId: session.sessionId, view: { section } })
			}
			onName={(name) => dispatch({ type: "sessionName", sessionId: session.sessionId, name })}
			onOpenInTab={(state, name) =>
				dispatch(openSessionTab(host, t, session.sessionId, state, name))
			}
		/>
	) : comparison ? (
		<ComparisonView
			key={`${comparison.a}\u0000${comparison.b}`}
			host={host}
			a={comparison.a}
			b={comparison.b}
			links={links}
			differences={comparison.differences}
			onDifferences={(differences) =>
				dispatch({ type: "comparisonView", a: comparison.a, b: comparison.b, differences })
			}
			onNames={(nameA, nameB) =>
				dispatch({ type: "comparisonNames", a: comparison.a, b: comparison.b, nameA, nameB })
			}
		/>
	) : route.kind !== "project" ? null : results ? (
		<SearchView
			controls={search}
			text={view.search}
			onText={onSearchText}
			keys={keys}
			scopeAll={scopeKind === "all"}
			now={now}
			onOpen={openAt}
			onToInput={focusSearch}
			onFilterKey={(key: SearchFilterKey) => {
				const text = view.search.trimEnd();
				const next = text ? `${text} ${key}:` : `${key}:`;
				onSearchText(next);
				requestAnimationFrame(() => {
					const input = searchInput.current;
					if (!input) return;
					input.focus();
					input.setSelectionRange(next.length, next.length);
				});
			}}
			resultsRef={searchResults}
		/>
	) : route.view === "overview" ? (
		<ProjectOverview
			host={host}
			scopeKind={scopeKind}
			attempt={attempt}
			indexed={indexed}
			now={now}
			onScope={onScope}
			onOpen={(link) => dispatch(projectLinkAction(link))}
		/>
	) : route.view !== "sessions" ? (
		<StatsView
			host={host}
			scopeKind={scopeKind}
			attempt={attempt}
			indexed={indexed}
			section={route.view}
			findings={findings}
			view={view.stats}
			onView={(stats) => dispatch({ type: "list", update: (current) => ({ ...current, stats }) })}
			actions={actions}
		/>
	) : view.byDay ? (
		<DayView
			host={host}
			scopeKind={scopeKind}
			attempt={attempt}
			indexed={indexed}
			onOpen={(day) => links.session({ sessionId: day.sessionId, name: sessionName(t, day) })}
		/>
	) : (
		<SessionsBody
			view={list}
			scopeKind={scopeKind}
			busy={busy}
			onScope={onScope}
			onRetry={refresh}
			onOpen={(row) => {
				openSession(host, row);
			}}
			onAnalyse={(row) => links.session({ sessionId: row.sessionId, name: sessionName(t, row) })}
			filter={filter}
			onClearFilter={() =>
				dispatch({ type: "list", update: (current) => ({ ...current, label: null, filter: null }) })
			}
			selection={selection}
			labels={rowLabels}
			tableView={{ sort: view.sort, toggled: view.toggled }}
			onTableView={(table) =>
				dispatch({
					type: "list",
					update: (current) => ({ ...current, sort: table.sort, toggled: table.toggled }),
				})
			}
		/>
	);
	return (
		<div
			ref={setRoot}
			data-testid="session-insights-panel"
			data-key-scope={PANEL_SCOPE}
			data-layout={collapsed ? "narrow" : "wide"}
			className="flex h-full min-h-0"
		>
			{collapsed ? null : (
				<aside className="flex w-200 shrink-0 flex-col border-border-default border-r bg-container-sidebar-bg">
					{nav}
				</aside>
			)}
			<div className="flex min-w-0 flex-1 flex-col">
				<div className="flex h-panel-header-row shrink-0 items-center gap-8 overflow-clip border-border-default border-b px-12">
					{collapsed ? (
						<Popover open={menu} onOpenChange={setMenu}>
							<PopoverTrigger asChild>
								<Button
									variant="ghost"
									size="s"
									iconRight={RiArrowDownSLine}
									data-testid="hub-menu"
									tooltip={t("sessionInsights.hub.menu")}
									aria-haspopup="dialog"
									className="min-w-0 max-w-320 shrink"
								>
									<span className="flex min-w-0 items-center gap-4">
										<CrumbParts parts={session ? crumbs.slice(0, -1) : crumbs} />
									</span>
								</Button>
							</PopoverTrigger>
							<PopoverContent align="start" className="flex max-h-480 w-240 flex-col p-0">
								{nav}
							</PopoverContent>
						</Popover>
					) : (
						<Crumbs parts={crumbs} />
					)}
					{tools}
					{route.kind === "project" ? (
						<span className="ml-auto flex min-w-0 items-center gap-8">
							{list.kind === "ready" ? <IndexStatus state={list.result.state} /> : null}
							<IconButton
								icon={RiRefreshLine}
								label={t("sessionInsights.refresh")}
								data-testid="session-insights-refresh"
								loading={busy}
								disabled={list.kind === "version"}
								onClick={() => {
									refresh();
									setAttempt(attempt + 1);
									if (view.results) search.retry();
								}}
							/>
						</span>
					) : null}
				</div>
				<div className="flex min-h-0 flex-1 flex-col">{body}</div>
			</div>
		</div>
	);
}
