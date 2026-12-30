import {
	type RemixiconComponentType,
	RiArrowLeftRightLine,
	RiCloseLine,
	RiCoinsFill,
	RiCoinsLine,
	RiDashboardFill,
	RiDashboardLine,
	RiFireFill,
	RiFireLine,
	RiFlowChart,
	RiLightbulbFill,
	RiLightbulbLine,
	RiRouteFill,
	RiRouteLine,
	RiScales3Fill,
	RiScales3Line,
	RiTableFill,
	RiTableLine,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/extension-sdk/i18n";
import { type Translator, useT } from "@thinkrail/extension-sdk/i18n";
import { Button, IconButton } from "@thinkrail/extension-sdk/ui/button";
import { ToggleSegment } from "@thinkrail/extension-sdk/ui/toggle-segment";
import { cn } from "@thinkrail/extension-sdk/ui/utils";
import { type ReactNode, useId } from "react";
import type { ScopeKind } from "../load";
import { SESSION_SECTIONS } from "../session/SessionPanel";
import type { Section } from "../session/viewState";
import type { ProjectView } from "./intents";
import {
	type HubAction,
	type HubComparison,
	type HubSession,
	type HubState,
	sameRoute,
} from "./state";

export const PROJECT_ITEMS: readonly {
	id: ProjectView;
	label: MessageKey;
	icon: RemixiconComponentType;
	active: RemixiconComponentType;
}[] = [
	{
		id: "overview",
		label: "sessionInsights.hub.nav.overview",
		icon: RiDashboardLine,
		active: RiDashboardFill,
	},
	{
		id: "sessions",
		label: "sessionInsights.hub.nav.sessions",
		icon: RiTableLine,
		active: RiTableFill,
	},
	{
		id: "findings",
		label: "sessionInsights.stats.section.findings",
		icon: RiLightbulbLine,
		active: RiLightbulbFill,
	},
	{
		id: "usage",
		label: "sessionInsights.stats.section.usage",
		icon: RiCoinsLine,
		active: RiCoinsFill,
	},
	{
		id: "hotspots",
		label: "sessionInsights.stats.section.hotspots",
		icon: RiFireLine,
		active: RiFireFill,
	},
	{
		id: "sequences",
		label: "sessionInsights.hub.nav.patterns",
		icon: RiRouteLine,
		active: RiRouteFill,
	},
	{
		id: "ab",
		label: "sessionInsights.stats.section.ab",
		icon: RiScales3Line,
		active: RiScales3Fill,
	},
];

export function sessionLabel(t: Translator, item: HubSession): string {
	return item.name ?? t("sessionInsights.hub.unnamed");
}

export function comparisonLabel(t: Translator, item: HubComparison): string {
	const unnamed = t("sessionInsights.hub.unnamed");
	return t("sessionInsights.compare.tabTitle", {
		a: item.nameA ?? unnamed,
		b: item.nameB ?? unnamed,
	});
}

const ITEM =
	"flex h-panel-row min-w-0 flex-1 items-center gap-8 rounded-sm px-8 text-left tr-text-ui focus-visible:focus-ring-inset";

function itemClass(current: boolean): string {
	return cn(
		ITEM,
		current
			? "bg-primary-subtle text-primary"
			: "text-text-muted hover:bg-control-bg-hovered hover:text-text-default",
	);
}

function GroupHeading({
	id,
	children,
	action,
}: {
	id: string;
	children: ReactNode;
	action?: ReactNode;
}) {
	return (
		<div className="flex min-w-0 items-center gap-4 px-8 pt-12 pb-4">
			<h2 id={id} className="min-w-0 flex-1 truncate tr-text-metadata text-text-subtle">
				{children}
			</h2>
			{action}
		</div>
	);
}

/**
 * The hub's navigation: the project's views under its scope switch and search, the sessions the user
 * opened (the shown one with its sections nested) and the comparisons, each item a button, the current
 * one marked `aria-current`.
 */
export function HubNav({
	state,
	project,
	scope,
	onScope,
	search,
	findingsBadge,
	results,
	onAction,
}: {
	state: HubState;
	/** The project's name, once the list has it. */
	project: string | null;
	scope: ScopeKind;
	onScope: (scope: ScopeKind) => void;
	search: ReactNode;
	findingsBadge: ReactNode;
	/** The search results show in place of the project view. */
	results: boolean;
	onAction: (action: HubAction) => void;
}) {
	const t = useT();
	const projectId = useId();
	const sessionsId = useId();
	const comparisonsId = useId();
	const { route } = state;
	const showsSession = (item: HubSession) =>
		route.kind === "session" && route.sessionId === item.sessionId;
	const section = (item: HubSession, entry: { id: Section; label: MessageKey }) => (
		<li key={entry.id} className="flex min-w-0 pl-24">
			<button
				type="button"
				aria-current={item.view.section === entry.id ? "page" : undefined}
				data-testid={`hub-nav-section-${entry.id}`}
				onClick={() =>
					onAction({ type: "openSession", sessionId: item.sessionId, section: entry.id })
				}
				className={cn(itemClass(item.view.section === entry.id), "tr-text-metadata")}
			>
				<span className="min-w-0 truncate">{t(entry.label)}</span>
			</button>
		</li>
	);
	return (
		<nav
			aria-label={t("sessionInsights.hub.nav.label")}
			data-testid="hub-nav"
			className="flex min-h-0 flex-col overflow-y-auto pb-12"
		>
			<GroupHeading id={projectId}>
				{project === null
					? t("sessionInsights.hub.nav.project")
					: t("sessionInsights.hub.nav.projectOf", { name: project })}
			</GroupHeading>
			<div className="flex flex-col gap-4 px-8 pb-4">
				<span className="flex items-center gap-2">
					<ToggleSegment
						testid="session-insights-scope-project"
						label={t("sessionInsights.scope.project")}
						active={scope === "project"}
						onClick={() => onScope("project")}
					/>
					<ToggleSegment
						testid="session-insights-scope-all"
						label={t("sessionInsights.scope.all")}
						active={scope === "all"}
						onClick={() => onScope("all")}
					/>
				</span>
				{search ? <span className="flex min-w-0">{search}</span> : null}
			</div>
			<ul aria-labelledby={projectId} className="flex flex-col gap-2 px-4">
				{PROJECT_ITEMS.map((item) => {
					const current = !results && sameRoute(route, { kind: "project", view: item.id });
					const Icon = current ? item.active : item.icon;
					return (
						<li key={item.id} className="flex min-w-0">
							<button
								type="button"
								aria-current={current ? "page" : undefined}
								data-testid={`hub-nav-${item.id}`}
								onClick={() => onAction({ type: "project", view: item.id })}
								className={itemClass(current)}
							>
								<Icon aria-hidden className="size-14 shrink-0" />
								<span className="flex min-w-0 flex-1 items-start">
									<span className="min-w-0 truncate">{t(item.label)}</span>
									{item.id === "findings" ? findingsBadge : null}
								</span>
							</button>
						</li>
					);
				})}
			</ul>
			<GroupHeading
				id={sessionsId}
				action={
					state.sessions.length > 0 ? (
						<Button
							variant="ghost"
							size="s"
							data-testid="hub-nav-close-sessions"
							aria-label={t("sessionInsights.hub.closeAllSessions")}
							onClick={() => onAction({ type: "closeSessions" })}
						>
							{t("sessionInsights.hub.closeAll")}
						</Button>
					) : null
				}
			>
				{t("sessionInsights.hub.nav.openSessions")}
			</GroupHeading>
			{state.sessions.length === 0 ? (
				<p className="px-8 tr-text-metadata text-text-subtle">
					{t("sessionInsights.hub.nav.noSessions")}
				</p>
			) : (
				<ul aria-labelledby={sessionsId} className="flex flex-col gap-2 px-4">
					{state.sessions.map((item) => {
						const shown = showsSession(item);
						const name = sessionLabel(t, item);
						return (
							<li key={item.sessionId} className="flex min-w-0 flex-col gap-2">
								<span className="flex min-w-0 items-center gap-2">
									<button
										type="button"
										data-testid="hub-nav-session"
										data-session-id={item.sessionId}
										data-shown={shown}
										title={name}
										onClick={() => onAction({ type: "openSession", sessionId: item.sessionId })}
										className={cn(
											ITEM,
											shown
												? "bg-control-bg-selected text-text-default"
												: "text-text-muted hover:bg-control-bg-hovered hover:text-text-default",
										)}
									>
										<RiFlowChart aria-hidden className="size-14 shrink-0" />
										<span className="min-w-0 flex-1 truncate">{name}</span>
									</button>
									<IconButton
										icon={RiCloseLine}
										size="s"
										label={t("sessionInsights.hub.close", { name })}
										data-testid="hub-nav-close"
										data-session-id={item.sessionId}
										onClick={() => onAction({ type: "closeSession", sessionId: item.sessionId })}
									/>
								</span>
								{shown ? (
									<ul className="flex flex-col gap-2">
										{SESSION_SECTIONS.map((entry) => section(item, entry))}
									</ul>
								) : null}
							</li>
						);
					})}
				</ul>
			)}
			<GroupHeading
				id={comparisonsId}
				action={
					state.comparisons.length > 0 ? (
						<Button
							variant="ghost"
							size="s"
							data-testid="hub-nav-close-comparisons"
							aria-label={t("sessionInsights.hub.closeAllComparisons")}
							onClick={() => onAction({ type: "closeComparisons" })}
						>
							{t("sessionInsights.hub.closeAll")}
						</Button>
					) : null
				}
			>
				{t("sessionInsights.hub.nav.comparisons")}
			</GroupHeading>
			{state.comparisons.length === 0 ? (
				<p className="px-8 tr-text-metadata text-text-subtle">
					{t("sessionInsights.hub.nav.noComparisons")}
				</p>
			) : (
				<ul aria-labelledby={comparisonsId} className="flex flex-col gap-2 px-4">
					{state.comparisons.map((item) => {
						const shown = sameRoute(route, { kind: "compare", a: item.a, b: item.b });
						const name = comparisonLabel(t, item);
						return (
							<li key={`${item.a}\u0000${item.b}`} className="flex min-w-0 items-center gap-2">
								<button
									type="button"
									aria-current={shown ? "page" : undefined}
									data-testid="hub-nav-compare"
									data-a={item.a}
									data-b={item.b}
									title={name}
									onClick={() => onAction({ type: "openComparison", a: item.a, b: item.b })}
									className={itemClass(shown)}
								>
									<RiArrowLeftRightLine aria-hidden className="size-14 shrink-0" />
									<span className="min-w-0 flex-1 truncate">{name}</span>
								</button>
								<IconButton
									icon={RiCloseLine}
									size="s"
									label={t("sessionInsights.hub.close", { name })}
									data-testid="hub-nav-close"
									data-a={item.a}
									data-b={item.b}
									onClick={() => onAction({ type: "closeComparison", a: item.a, b: item.b })}
								/>
							</li>
						);
					})}
				</ul>
			)}
		</nav>
	);
}
