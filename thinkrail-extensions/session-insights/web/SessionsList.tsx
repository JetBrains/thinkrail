import { RiArrowDownSLine, RiCloseLine, RiFilter3Line, RiPriceTag3Line } from "@remixicon/react";
import { localeOf, useT } from "@thinkrail/extension-sdk/i18n";
import { Button, IconButton } from "@thinkrail/extension-sdk/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/extension-sdk/ui/dropdown-menu";
import { isImeComposing } from "@thinkrail/extension-sdk/ui/keyboard";
import { LoadingRegion } from "@thinkrail/extension-sdk/ui/skeleton";
import type { PanelHost } from "@thinkrail/extension-sdk/web";
import type {
	IndexState,
	LabelCount,
	LabelsGetResult,
	SessionListRow,
	SessionsListResult,
} from "@thinkrail/pi-session-insights/core";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { ORIGIN_LABEL } from "./copy";
import { FigureBadge } from "./FigureCell";
import { formatCount } from "./format";
import {
	hostServesThisVersion,
	type ListFailure,
	listFailure,
	listScope,
	loadSessions,
	type ScopeKind,
} from "./load";
import { SelectionBar } from "./SelectionBar";
import { type RowLabels, type RowSelection, SessionsTable, type TableView } from "./SessionsTable";
import { comparedPair, type SessionPick } from "./selection";

const POLL_MS = 1000;

/** A set of sessions another view picked ("Show sessions"); the table shows only those. */
export interface SessionFilter {
	label: string;
	ids: ReadonlySet<string>;
}

/** The sessions ticked for a comparison and what the selection bar does with them. */
export interface ListSelection {
	picks: readonly SessionPick[];
	/** The labels a pick's chip shows (the current ones once labels are loaded). */
	labelsOf: (pick: SessionPick) => readonly string[];
	now: number;
	onToggle: (row: SessionListRow) => void;
	onSwap: () => void;
	onClear: () => void;
	onCompare: () => void;
}

export type ListView =
	| { kind: "loading" }
	| { kind: "ready"; result: SessionsListResult; receivedAt: number }
	| { kind: "version" }
	| { kind: "error"; failure: ListFailure };

interface Loaded {
	request: string;
	attempt: number;
	view: ListView;
}

/** `sessions.list` for the scope: asked fresh on mount, a scope switch and *Refresh*, polled while the index builds. */
export function useSessionsList(
	host: PanelHost,
	scopeKind: ScopeKind,
): { view: ListView; busy: boolean; refresh: () => void } {
	const enabled = hostServesThisVersion(host);
	const request = `${scopeKind}:${host.scope.projectId}`;
	const [attempt, setAttempt] = useState(0);
	const [loaded, setLoaded] = useState<Loaded | null>(null);
	useEffect(() => {
		if (!enabled) return;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const settle = (view: ListView) => setLoaded({ request, attempt, view });
		const run = (fresh: boolean) => {
			loadSessions(host, listScope(host, scopeKind), controller.signal, fresh).then(
				(outcome) => {
					if (controller.signal.aborted) return;
					if (outcome.kind === "version") {
						settle({ kind: "version" });
						return;
					}
					settle({ kind: "ready", result: outcome.result, receivedAt: Date.now() });
					if (outcome.result.state.phase !== "ready") timer = setTimeout(() => run(false), POLL_MS);
				},
				(error: unknown) => {
					if (!controller.signal.aborted) settle({ kind: "error", failure: listFailure(error) });
				},
			);
		};
		run(true);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [attempt, enabled, host, request, scopeKind]);
	const refresh = () => setAttempt((current) => current + 1);
	if (!enabled) return { view: { kind: "version" }, busy: false, refresh };
	const current = loaded?.request === request ? loaded : null;
	return {
		view: current?.view ?? { kind: "loading" },
		busy: current !== null && current.attempt !== attempt,
		refresh,
	};
}

/**
 * The list's fresh answer for its scope and latest *Refresh* has come, so a query asked now reads the
 * index that answer revalidated rather than the one before it.
 */
export function indexAnswered(view: ListView, busy: boolean): boolean {
	return view.kind !== "loading" && !busy;
}

export function IndexStatus({ state }: { state: IndexState }) {
	const t = useT();
	const locale = localeOf(t);
	if (state.phase === "ready") {
		return (
			<span
				data-testid="session-insights-index"
				data-phase="ready"
				className="truncate tr-text-metadata text-text-subtle"
			>
				{t("sessionInsights.index.ready")}
			</span>
		);
	}
	const label =
		state.total === null
			? t("sessionInsights.index.discovering")
			: t(
					state.phase === "cold"
						? "sessionInsights.index.cold"
						: "sessionInsights.index.refreshing",
					{ indexed: formatCount(locale, state.indexed), total: formatCount(locale, state.total) },
				);
	return (
		<span
			data-testid="session-insights-index"
			data-phase={state.phase}
			className="flex min-w-0 items-center gap-8 tr-text-metadata text-text-muted"
		>
			<span className="truncate">{label}</span>
			<progress
				aria-label={label}
				className="h-2 w-64 shrink-0 accent-primary"
				{...(state.total === null ? {} : { max: Math.max(1, state.total), value: state.indexed })}
			/>
		</span>
	);
}

function Notice({
	testId,
	alert,
	children,
}: {
	testId: string;
	alert?: boolean;
	children: ReactNode;
}) {
	return (
		<div
			data-testid={testId}
			role={alert ? "alert" : undefined}
			className="flex flex-col items-center justify-center gap-8 p-16 text-center tr-text-ui text-text-muted"
		>
			{children}
		</div>
	);
}

const FAILURE_TEXT = {
	disabled: "sessionInsights.error.disabled",
	updateHost: "sessionInsights.updateHost",
	failed: "sessionInsights.error.failed",
} as const;

function filtered(result: SessionsListResult, filter: SessionFilter | null): SessionsListResult {
	return filter
		? { ...result, rows: result.rows.filter((row) => filter.ids.has(row.sessionId)) }
		: result;
}

function FilterBar({ filter, onClear }: { filter: SessionFilter; onClear: () => void }) {
	const t = useT();
	return (
		<div
			data-testid="session-insights-filter"
			className="flex shrink-0 items-center gap-8 border-border-default border-b bg-control-bg px-12 py-4 tr-text-metadata text-text-muted"
		>
			<RiFilter3Line aria-hidden className="size-14 shrink-0" />
			<span className="min-w-0 truncate">
				{t("sessionInsights.filter.label", { label: filter.label, count: filter.ids.size })}
			</span>
			<IconButton
				icon={RiCloseLine}
				size="s"
				label={t("sessionInsights.filter.clear")}
				data-testid="session-insights-filter-clear"
				onClick={onClear}
			/>
		</div>
	);
}

function Legend({ count }: { count: number }) {
	const t = useT();
	return (
		<div className="flex shrink-0 flex-wrap items-center gap-x-12 gap-y-2 border-border-default border-t px-12 py-4 tr-text-metadata text-text-muted">
			<span data-testid="session-insights-count">{t("sessionInsights.count", { count })}</span>
			<span className="inline-flex items-center gap-4">
				<FigureBadge origin="approximated" legend />
				{t(ORIGIN_LABEL.approximated)}
			</span>
			<span className="inline-flex items-center gap-4">
				<FigureBadge origin="notMeasured" legend />
				{t(ORIGIN_LABEL.notMeasured)}
			</span>
			<span className="ml-auto text-text-subtle">{t("sessionInsights.legend.hint")}</span>
		</div>
	);
}

const NO_SELECTION: ListSelection = {
	picks: [],
	labelsOf: (pick) => pick.labels,
	now: 0,
	onToggle: () => {},
	onSwap: () => {},
	onClear: () => {},
	onCompare: () => {},
};

function typingIn(target: EventTarget): boolean {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable ||
			target instanceof HTMLTextAreaElement ||
			target instanceof HTMLSelectElement ||
			(target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "radio"))
	);
}

/** The toolbar's label filter: every label in use with its sessions, or all sessions. */
export function LabelFilter({
	vocabulary,
	value,
	onChange,
}: {
	vocabulary: readonly LabelCount[];
	value: string | null;
	onChange: (label: string | null) => void;
}) {
	const t = useT();
	const locale = localeOf(t);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="s"
					iconLeft={RiPriceTag3Line}
					iconRight={RiArrowDownSLine}
					selected={value !== null}
					data-testid="session-insights-label-filter"
					className="max-w-160 min-w-0 shrink-0"
				>
					<span className="min-w-0 truncate">{value ?? t("sessionInsights.labels.filter")}</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start">
				{vocabulary.length === 0 ? (
					<DropdownMenuItem disabled data-testid="session-insights-label-filter-empty">
						{t("sessionInsights.labels.filterNone")}
					</DropdownMenuItem>
				) : (
					<DropdownMenuRadioGroup
						value={value ?? ""}
						onValueChange={(next) => onChange(next === "" ? null : next)}
					>
						<DropdownMenuRadioItem value="" data-testid="session-insights-label-filter-all">
							{t("sessionInsights.labels.filterAll")}
						</DropdownMenuRadioItem>
						<DropdownMenuSeparator />
						{vocabulary.map((entry) => (
							<DropdownMenuRadioItem
								key={entry.label}
								value={entry.label}
								data-testid="session-insights-label-filter-item"
								data-label={entry.label}
							>
								<span className="min-w-0 flex-1 truncate">{entry.label}</span>
								<span className="ml-12 tr-text-metadata text-text-subtle">
									{formatCount(locale, entry.sessions)}
								</span>
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** The sessions carrying a label (case-insensitively), from the server's labels. */
export function sessionsLabelled(labels: LabelsGetResult | null, label: string): Set<string> {
	const wanted = label.toLocaleLowerCase();
	return new Set(
		(labels?.sessions ?? [])
			.filter((entry) => entry.labels.some((item) => item.toLocaleLowerCase() === wanted))
			.map((entry) => entry.sessionId),
	);
}

function ListBody({
	view,
	scopeKind,
	busy,
	filter,
	onScope,
	onRetry,
	onOpen,
	onAnalyse,
	selection,
	labels,
	tableView,
	onTableView,
}: {
	view: ListView;
	scopeKind: ScopeKind;
	busy: boolean;
	filter: SessionFilter | null;
	onScope: (kind: ScopeKind) => void;
	onRetry: () => void;
	onOpen: (row: SessionListRow) => void;
	onAnalyse: (row: SessionListRow) => void;
	selection: RowSelection;
	labels: RowLabels | null;
	tableView: TableView | undefined;
	onTableView: ((view: TableView) => void) | undefined;
}) {
	const t = useT();
	switch (view.kind) {
		case "loading":
			return (
				<LoadingRegion
					rows={8}
					label={t("sessionInsights.index.discovering")}
					testId="session-insights-loading"
					className="p-16"
				/>
			);
		case "version":
			return (
				<Notice testId="session-insights-update-host">{t("sessionInsights.updateHost")}</Notice>
			);
		case "error":
			return (
				<Notice testId="session-insights-error" alert>
					<span>{t(FAILURE_TEXT[view.failure])}</span>
					{view.failure === "failed" ? (
						<Button variant="outline" size="m" loading={busy} onClick={onRetry}>
							{t("common.retry")}
						</Button>
					) : null}
				</Notice>
			);
		case "ready": {
			const { result } = view;
			if (result.rows.length === 0 && result.state.phase !== "ready") {
				return (
					<LoadingRegion
						rows={8}
						label={t("sessionInsights.index.discovering")}
						testId="session-insights-loading"
						className="p-16"
					/>
				);
			}
			if (result.rows.length === 0) {
				return (
					<Notice testId="session-insights-empty">
						<span>
							{scopeKind === "project"
								? t("sessionInsights.empty.project")
								: t("sessionInsights.empty.all")}
						</span>
						{scopeKind === "project" ? (
							<Button variant="outline" size="m" onClick={() => onScope("all")}>
								{t("sessionInsights.empty.showAll")}
							</Button>
						) : null}
					</Notice>
				);
			}
			return (
				<SessionsTable
					key={`${scopeKind}:${filter?.label ?? ""}`}
					result={filtered(result, filter)}
					grouped={scopeKind === "all"}
					now={view.receivedAt}
					onOpen={onOpen}
					onAnalyse={onAnalyse}
					selection={selection}
					labels={labels}
					{...(tableView ? { initialView: tableView } : {})}
					{...(onTableView ? { onView: onTableView } : {})}
				/>
			);
		}
	}
}

/**
 * The Sessions view's table: the scope's sessions (filtered by a label or *Show sessions*), the ticks'
 * selection bar and the legend; Esc in it clears the ticks.
 */
export function SessionsBody({
	view,
	scopeKind,
	busy,
	onScope,
	onRetry,
	onOpen,
	onAnalyse,
	filter = null,
	onClearFilter,
	selection = NO_SELECTION,
	labels = null,
	tableView,
	onTableView,
}: {
	view: ListView;
	scopeKind: ScopeKind;
	busy: boolean;
	/** The empty project's *Show all projects*. */
	onScope: (kind: ScopeKind) => void;
	onRetry: () => void;
	onOpen: (row: SessionListRow) => void;
	onAnalyse: (row: SessionListRow) => void;
	filter?: SessionFilter | null;
	onClearFilter?: () => void;
	selection?: ListSelection;
	/** The user's labels in the rows (chips and the editor). */
	labels?: RowLabels | null;
	/** The table's sort and open groups to start from, and where their changes go. */
	tableView?: TableView;
	onTableView?: (view: TableView) => void;
}) {
	const pair = comparedPair(selection.picks);
	const rowSelection: RowSelection = {
		picked: (sessionId) => selection.picks.some((pick) => pick.sessionId === sessionId),
		onToggle: selection.onToggle,
		onCompare: pair ? selection.onCompare : null,
	};
	const [list, setList] = useState<HTMLDivElement | null>(null);
	const onListKey = useEffectEvent((event: KeyboardEvent) => {
		if (event.key !== "Escape" || event.defaultPrevented || selection.picks.length === 0) return;
		if (isImeComposing(event)) return;
		if (event.target === null || typingIn(event.target)) return;
		event.preventDefault();
		selection.onClear();
	});
	useEffect(() => {
		if (!list) return;
		const onKey = (event: KeyboardEvent) => onListKey(event);
		list.addEventListener("keydown", onKey);
		return () => list.removeEventListener("keydown", onKey);
	}, [list]);
	return (
		<div ref={setList} data-testid="session-insights-list" className="flex min-h-0 flex-1 flex-col">
			{filter ? <FilterBar filter={filter} onClear={() => onClearFilter?.()} /> : null}
			<div className="@container min-h-0 flex-1 overflow-auto">
				<ListBody
					view={view}
					scopeKind={scopeKind}
					busy={busy}
					filter={filter}
					onScope={onScope}
					onRetry={onRetry}
					onOpen={onOpen}
					onAnalyse={onAnalyse}
					selection={rowSelection}
					labels={labels}
					tableView={tableView}
					onTableView={onTableView}
				/>
			</div>
			<SelectionBar
				picks={selection.picks}
				labelsOf={selection.labelsOf}
				now={selection.now}
				onSwap={selection.onSwap}
				onCompare={selection.onCompare}
				onClear={selection.onClear}
			/>
			{view.kind === "ready" && view.result.rows.length > 0 ? (
				<Legend count={filtered(view.result, filter).rows.length} />
			) : null}
		</div>
	);
}
