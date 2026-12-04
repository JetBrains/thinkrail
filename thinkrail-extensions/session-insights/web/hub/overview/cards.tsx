import {
	RiCoinsLine,
	RiFireLine,
	RiLightbulbLine,
	RiLoader4Line,
	RiRouteLine,
	RiScales3Line,
	RiTableLine,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import type {
	DigestProgress,
	FindingSeverity,
	HotspotFile,
	ProjectOverviewCompare,
	ProjectOverviewFinding,
	ProjectOverviewFindings,
	ProjectOverviewResult,
	ProjectUsageRecent,
	ProjectUsageWindow,
	SessionListRow,
} from "@thinkrail/pi-session-insights/core";
import { cn } from "@thinkrail/ui/utils";
import { isBadged, OUTCOME_LABEL, OUTCOME_TONE, sessionName } from "../../copy";
import { type FigureView, Pill, type Sources } from "../../FigureCell";
import {
	formatCost,
	formatCostExact,
	formatCount,
	formatPercent,
	formatStart,
	formatTokens,
} from "../../format";
import { Card, CardLink, Empty, FigureText, SectionLink, splitPath } from "../../overview/cards";
import { formatMetric, VerdictPill } from "../../stats/CompareView";
import {
	ACTION_LABEL,
	ACTIVITY_LABEL,
	COMPARE_METRIC_LABEL,
	COMPARE_STAT_LABEL,
	SEVERITY_LABEL,
} from "../../stats/copy";
import { Fig } from "../../stats/Fig";
import { findingCopy, SeverityCount } from "../../stats/FindingsView";
import { fileKey } from "../../stats/HotspotsView";
import { dayLabel, valueText } from "../../stats/UsageChart";
import type { ProjectLink } from "./ProjectOverview";

type Open = (link: ProjectLink) => void;

interface CardProps {
	result: ProjectOverviewResult;
	onOpen: Open;
}

const SEVERITIES: readonly FindingSeverity[] = ["error", "warning", "info"];
const W = 1000;
const H = 40;
const NONE = "—";

const SEVERITY_DOT = {
	error: "bg-feedback-error",
	warning: "bg-feedback-warning",
	info: "bg-feedback-info",
} as const satisfies Record<FindingSeverity, string>;

const COUNTED_BY = {
	startDay: "sessionInsights.projectOverview.usage.startDay",
} as const satisfies Record<ProjectUsageRecent["countedBy"], MessageKey>;

/** "Loading… 3 of 10 sessions": how far the scope's sessions have been read for the heavy cards. */
export function readingText(t: Translator, digests: DigestProgress): string {
	const locale = localeOf(t);
	return t("sessionInsights.projectOverview.reading", {
		count: digests.total,
		ready: formatCount(locale, digests.ready),
		total: formatCount(locale, digests.total),
	});
}

/** A heavy card while the scope's sessions are still being read; the one shared status announces it. */
function Reading({ digests }: { digests: DigestProgress }) {
	const t = useT();
	return (
		<p
			data-testid="project-overview-reading"
			className="flex min-w-0 items-center gap-6 tr-text-metadata text-text-muted"
		>
			<RiLoader4Line
				aria-hidden
				className="size-14 shrink-0 animate-spin motion-reduce:animate-none"
			/>
			<span className="min-w-0">{readingText(t, digests)}</span>
		</p>
	);
}

function sessionsText(t: Translator, locale: string, usage: ProjectUsageWindow): string {
	const n = usage.sessions.value ?? 0;
	return t("sessionInsights.projectOverview.sessions", { count: n, n: formatCount(locale, n) });
}

function tokensText(t: Translator, locale: string, usage: ProjectUsageWindow): string {
	return t("sessionInsights.cost.tokens", {
		tokens: formatTokens(locale, usage.tokens.value?.total ?? 0),
	});
}

/** The window's spend by the headline rule: its cost, or its tokens when none of its sessions records cost. */
function spendText(t: Translator, locale: string, usage: ProjectUsageWindow): string {
	return usage.headline === "cost"
		? formatCost(locale, usage.cost.value ?? 0)
		: tokensText(t, locale, usage);
}

/** The window's figures: the headline first, then the tokens beside a cost headline. */
function spendFigures(
	locale: string,
	usage: ProjectUsageWindow,
	detail: string | undefined,
): FigureView[] {
	const tokens: FigureView = {
		metric: "tokens",
		origin: usage.tokens.origin,
		exact: usage.tokens.value === null ? null : formatCount(locale, usage.tokens.value.total),
		detail,
	};
	if (usage.headline === "tokens") return [tokens];
	return [
		{
			metric: "cost",
			origin: usage.cost.origin,
			exact: usage.cost.value === null ? null : formatCostExact(locale, usage.cost.value),
			detail,
		},
		{ ...tokens, detail: undefined },
	];
}

/** The usage window's headline figures; their provenance says they are counted by each session's start day. */
export function recentFigures(t: Translator, recent: ProjectUsageRecent): FigureView[] {
	return spendFigures(localeOf(t), recent, t(COUNTED_BY[recent.countedBy]));
}

function shortModel(model: string): string {
	return model.split("/").pop() ?? model;
}

/** A model's name without its provider, unless another model shown beside it has the same one. */
function modelLabel(model: string, shown: readonly string[]): string {
	const short = shortModel(model);
	return shown.some((other) => other !== model && shortModel(other) === short) ? model : short;
}

// ── What to do ──

function FindingRow({
	finding,
	findings,
	sessions,
	onOpen,
}: {
	finding: ProjectOverviewFinding;
	findings: ProjectOverviewFindings;
	sessions: ProjectOverviewResult["sessions"];
	onOpen: Open;
}) {
	const t = useT();
	const { title, why } = findingCopy(t, finding, findings.rules);
	const ids = finding.sessions.flatMap((index) => sessions[index]?.sessionId ?? []);
	return (
		<li
			data-testid="project-overview-finding"
			data-rule={finding.rule}
			data-severity={finding.severity}
			className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-8 border-border-muted border-t pt-4 first:border-t-0 first:pt-0"
		>
			<span
				aria-hidden
				className={cn("mt-6 size-8 rounded-full", SEVERITY_DOT[finding.severity])}
			/>
			<span className="flex min-w-0 flex-col">
				<span className="tr-text-ui text-text-default">
					<span className="sr-only">{`${t(SEVERITY_LABEL[finding.severity])}: `}</span>
					{title}
				</span>
				<span
					data-testid="project-overview-finding-why"
					title={why}
					className="truncate tr-text-metadata text-text-muted"
				>
					{why}
				</span>
			</span>
			{ids.length > 0 ? (
				<CardLink
					link={{ to: "sessions", label: title, ids }}
					onOpen={onOpen}
					testId="project-overview-finding-sessions"
					className="shrink-0 tr-text-metadata text-primary hover:underline"
				>
					{t("sessionInsights.findings.showSessions")}
				</CardLink>
			) : null}
		</li>
	);
}

export function FindingsCard({ result, onOpen }: CardProps) {
	const t = useT();
	const findings = result.heavy?.findings ?? null;
	return (
		<Card
			testId="project-overview-findings"
			icon={RiLightbulbLine}
			title={t("sessionInsights.stats.section.findings")}
			link={
				<span className="flex shrink-0 items-center gap-8">
					{findings
						? SEVERITIES.filter((severity) => findings.tally[severity] > 0).map((severity) => (
								<SeverityCount
									key={severity}
									severity={severity}
									count={findings.tally[severity]}
									testId={`project-overview-tally-${severity}`}
								/>
							))
						: null}
					<SectionLink
						link={{ to: "view", view: "findings" }}
						onOpen={onOpen}
						testId="project-overview-link-findings"
					>
						{t("sessionInsights.projectOverview.findings.all")}
					</SectionLink>
				</span>
			}
		>
			{findings === null ? (
				<Reading digests={result.digests} />
			) : findings.top.length === 0 ? (
				<Empty testId="project-overview-findings-none">
					{t("sessionInsights.projectOverview.findings.none")}
				</Empty>
			) : (
				<ul className="flex min-w-0 flex-col gap-4">
					{findings.top.map((finding) => (
						<FindingRow
							key={finding.id}
							finding={finding}
							findings={findings}
							sessions={result.sessions}
							onOpen={onOpen}
						/>
					))}
				</ul>
			)}
		</Card>
	);
}

// ── Recent sessions ──

function SessionRow({
	row,
	sources,
	now,
	onOpen,
}: {
	row: SessionListRow;
	sources: Sources;
	now: number;
	onOpen: Open;
}) {
	const t = useT();
	const locale = localeOf(t);
	const name = sessionName(t, row);
	const cost = row.cost.value;
	const outside = row.subagentsOutside.value;
	const figures: FigureView[] = [
		{
			metric: "cost",
			origin: row.cost.origin,
			exact: cost === null ? null : formatCostExact(locale, cost),
		},
	];
	if (outside && (outside.cost > 0 || outside.tokens > 0))
		figures.push({
			metric: "subagentsOutside",
			origin: row.subagentsOutside.origin,
			exact: formatCostExact(locale, outside.cost),
			detail: t("sessionInsights.cost.tokens", { tokens: formatCount(locale, outside.tokens) }),
		});
	return (
		<li
			data-testid="project-overview-session"
			data-session-id={row.sessionId}
			className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-8 border-border-muted border-t pt-4 first:border-t-0 first:pt-0"
		>
			<CardLink
				link={{ to: "session", sessionId: row.sessionId, name }}
				onOpen={onOpen}
				testId="project-overview-open-session"
				className="group flex-col items-start"
			>
				<span className="flex w-full min-w-0 items-center gap-6">
					<span
						title={name}
						className="min-w-0 truncate tr-text-ui text-text-default group-hover:underline"
					>
						{name}
					</span>
					<span className="sr-only">{t("sessionInsights.openAnalysis")}</span>
					{row.live ? (
						<Pill testId="project-overview-live" className="border-primary-muted text-primary">
							{t("sessionInsights.badge.live")}
						</Pill>
					) : null}
				</span>
				<span className="tr-text-metadata text-text-subtle tabular-nums">
					{row.start.value === null ? NONE : formatStart(locale, row.start.value, now)}
				</span>
			</CardLink>
			<Fig
				text={cost === null ? NONE : formatCost(locale, cost)}
				origin={row.cost.origin}
				figures={figures}
				sources={sources}
				testId="project-overview-session-cost"
				className="text-text-muted"
			/>
			{row.outcome ? (
				<Pill testId="project-overview-outcome" className={OUTCOME_TONE[row.outcome]}>
					{t(OUTCOME_LABEL[row.outcome])}
				</Pill>
			) : (
				<span className="tr-text-metadata text-text-subtle">{NONE}</span>
			)}
		</li>
	);
}

export function RecentCard({ result, now, onOpen }: CardProps & { now: number }) {
	const t = useT();
	return (
		<Card
			testId="project-overview-recent"
			icon={RiTableLine}
			title={t("sessionInsights.projectOverview.recent.title")}
			link={
				<SectionLink
					link={{ to: "view", view: "sessions" }}
					onOpen={onOpen}
					testId="project-overview-link-sessions"
				>
					{t("sessionInsights.projectOverview.recent.all")}
				</SectionLink>
			}
		>
			<ul className="flex min-w-0 flex-col gap-4">
				{result.recent.map((row) => (
					<SessionRow
						key={row.sessionId}
						row={row}
						sources={result.sources}
						now={now}
						onOpen={onOpen}
					/>
				))}
			</ul>
		</Card>
	);
}

// ── Usage and cost ──

function DayBars({ recent }: { recent: ProjectUsageRecent }) {
	const t = useT();
	const locale = localeOf(t);
	const { days, headline, perDay } = recent;
	const values = headline === "cost" ? perDay.cost : perDay.tokens;
	const max = Math.max(0, ...values);
	const first = days[0];
	const last = days[days.length - 1];
	if (max <= 0 || !first || !last) return null;
	const width = W / days.length;
	return (
		<figure data-testid="project-overview-usage-days" className="flex min-w-0 flex-col gap-2">
			<svg
				role="img"
				aria-label={t("sessionInsights.projectOverview.usage.chart", {
					count: days.length,
					n: formatCount(locale, days.length),
				})}
				viewBox={`0 0 ${W} ${H}`}
				preserveAspectRatio="none"
				className="block h-40 w-full"
			>
				{days.map((day, at) => {
					const value = values[at] ?? 0;
					const height = (value / max) * (H - 1);
					if (height <= 0) return null;
					const sessions = perDay.sessions[at] ?? 0;
					return (
						<rect
							key={day}
							data-testid="project-overview-usage-day"
							x={at * width + width * 0.1}
							y={H - height}
							width={width * 0.8}
							height={height}
							className="fill-series-3"
						>
							<title>
								{t("sessionInsights.projectOverview.usage.day", {
									day: dayLabel(locale, day),
									value: valueText(locale, headline, value),
									sessions: t("sessionInsights.projectOverview.sessions", {
										count: sessions,
										n: formatCount(locale, sessions),
									}),
								})}
							</title>
						</rect>
					);
				})}
			</svg>
			<figcaption className="flex justify-between gap-8 tr-text-metadata text-text-subtle tabular-nums">
				<span>{dayLabel(locale, first)}</span>
				<span>{dayLabel(locale, last)}</span>
			</figcaption>
		</figure>
	);
}

function ModelShares({ recent, sources }: { recent: ProjectUsageRecent; sources: Sources }) {
	const t = useT();
	const locale = localeOf(t);
	const { models, others } = recent;
	if (models.length === 0) return null;
	const shown = models.map((entry) => entry.model);
	const calls = (value: number | null) =>
		t("sessionInsights.turns.llmCalls", { count: value ?? 0, n: formatCount(locale, value ?? 0) });
	const share = (value: number | null) => (value === null ? NONE : formatPercent(locale, value));
	const detail = [
		...models.map((entry) => `${entry.model}: ${calls(entry.calls.value)}`),
		...(others
			? [
					`${t("sessionInsights.projectOverview.usage.others", {
						count: others.models,
						n: formatCount(locale, others.models),
					})}: ${calls(others.calls.value)}`,
				]
			: []),
		t(COUNTED_BY[recent.countedBy]),
	].join(" · ");
	return (
		<FigureText
			testId="project-overview-usage-models"
			figures={[{ metric: "llmCalls", origin: "counted", exact: null, detail }]}
			sources={sources}
			className="tr-text-metadata text-text-muted"
		>
			<span className="flex min-w-0 flex-wrap gap-x-12">
				{models.map((entry) => (
					<span key={entry.model} data-testid="project-overview-usage-model" title={entry.model}>
						{`${modelLabel(entry.model, shown)} ${share(entry.share.value)}`}
					</span>
				))}
				{others ? (
					<span>
						{`${t("sessionInsights.projectOverview.usage.others", {
							count: others.models,
							n: formatCount(locale, others.models),
						})} ${share(others.share.value)}`}
					</span>
				) : null}
			</span>
		</FigureText>
	);
}

export function UsageCard({ result, onOpen }: CardProps) {
	const t = useT();
	const locale = localeOf(t);
	const { recent, all } = result.usage;
	const startDay = t(COUNTED_BY[recent.countedBy]);
	const outside = recent.outside.value;
	const days = t("sessionInsights.projectOverview.usage.days", {
		count: recent.days.length,
		n: formatCount(locale, recent.days.length),
	});
	const windowParts = [days, sessionsText(t, locale, recent)];
	if (recent.headline === "cost") windowParts.push(tokensText(t, locale, recent));
	const allParts = [spendText(t, locale, all), sessionsText(t, locale, all)];
	if (all.headline === "cost") allParts.push(tokensText(t, locale, all));
	return (
		<Card
			testId="project-overview-usage"
			icon={RiCoinsLine}
			title={t("sessionInsights.stats.section.usage")}
			link={
				<SectionLink
					link={{ to: "view", view: "usage" }}
					onOpen={onOpen}
					testId="project-overview-link-usage"
				>
					{t("sessionInsights.projectOverview.usage.all")}
				</SectionLink>
			}
		>
			{(recent.sessions.value ?? 0) === 0 ? (
				<Empty testId="project-overview-usage-none">
					{t("sessionInsights.projectOverview.usage.none", {
						count: recent.days.length,
						n: formatCount(locale, recent.days.length),
					})}
				</Empty>
			) : (
				<>
					<FigureText
						testId="project-overview-usage-headline"
						figures={recentFigures(t, recent)}
						sources={result.sources}
					>
						<span className="flex min-w-0 flex-wrap items-baseline gap-x-8">
							<span className="tr-heading-sm text-text-default">
								{spendText(t, locale, recent)}
							</span>
							<span className="tr-text-metadata text-text-muted">{windowParts.join(" · ")}</span>
						</span>
					</FigureText>
					{outside && (outside.cost > 0 || outside.tokens > 0) ? (
						<FigureText
							testId="project-overview-usage-outside"
							figures={[
								{
									metric: "subagentsOutside",
									origin: recent.outside.origin,
									exact:
										outside.cost > 0
											? formatCostExact(locale, outside.cost)
											: formatCount(locale, outside.tokens),
									detail: startDay,
								},
							]}
							sources={result.sources}
							className="tr-text-metadata text-text-muted"
						>
							{outside.cost > 0
								? t("sessionInsights.usage.outsideCost", {
										cost: formatCost(locale, outside.cost),
									})
								: t("sessionInsights.usage.outsideTokens", {
										tokens: formatTokens(locale, outside.tokens),
									})}
						</FigureText>
					) : null}
					<DayBars recent={recent} />
					<ModelShares recent={recent} sources={result.sources} />
				</>
			)}
			<FigureText
				testId="project-overview-usage-total"
				figures={spendFigures(locale, all, undefined)}
				sources={result.sources}
				className="tr-text-metadata text-text-subtle"
			>
				{t("sessionInsights.projectOverview.usage.allTime", { figures: allParts.join(" · ") })}
			</FigureText>
		</Card>
	);
}

// ── Hotspots ──

function HotspotRow({ file, sources }: { file: HotspotFile; sources: Sources }) {
	const t = useT();
	const locale = localeOf(t);
	const { folder, name } = splitPath(file.path);
	const touches = formatCount(locale, file.touches.value ?? 0);
	return (
		<li
			data-testid="project-overview-hotspot"
			data-path={file.path}
			className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8"
		>
			<span title={file.path} className="flex min-w-0 tr-code-text-small">
				<span className="min-w-0 truncate text-text-subtle">{folder}</span>
				<span className="shrink-0 text-text-default">{name}</span>
			</span>
			<span className="flex items-center gap-4 tr-text-metadata">
				<Fig
					text={touches}
					origin={file.touches.origin}
					sources={sources}
					testId="project-overview-hotspot-touches"
					className="text-text-muted"
					figures={[
						{
							metric: "hotspots",
							origin: file.touches.origin,
							exact: touches,
							detail: t("sessionInsights.hotspots.touchesDetail", {
								reads: formatCount(locale, file.reads),
								edits: formatCount(locale, file.edits),
								writes: formatCount(locale, file.writes),
								failed: formatCount(locale, file.failed),
								added: formatCount(locale, file.added),
								removed: formatCount(locale, file.removed),
							}),
						},
					]}
				/>
				{file.reworkSessions > 0 ? (
					<span
						data-testid="project-overview-hotspot-rework"
						className="rounded-full border border-feedback-error-muted px-4 text-feedback-error"
					>
						<span aria-hidden="true">
							{t("sessionInsights.hotspots.tree.reworkBadge", { count: file.rework })}
						</span>
						<span className="sr-only">
							{t("sessionInsights.hotspots.tree.rework", { count: file.rework })}
						</span>
					</span>
				) : null}
			</span>
		</li>
	);
}

export function HotspotsCard({ result, onOpen }: CardProps) {
	const t = useT();
	const hotspots = result.heavy?.hotspots ?? null;
	return (
		<Card
			testId="project-overview-hotspots"
			icon={RiFireLine}
			title={t("sessionInsights.stats.section.hotspots")}
			link={
				<SectionLink
					link={{ to: "view", view: "hotspots" }}
					onOpen={onOpen}
					testId="project-overview-link-hotspots"
				>
					{t("sessionInsights.projectOverview.hotspots.all")}
				</SectionLink>
			}
		>
			{hotspots === null ? (
				<Reading digests={result.digests} />
			) : hotspots.top.length === 0 ? (
				<Empty testId="project-overview-hotspots-none">{t("sessionInsights.hotspots.empty")}</Empty>
			) : (
				<>
					<ul className="flex min-w-0 flex-col gap-2">
						{hotspots.top.map((file) => (
							<HotspotRow key={fileKey(file)} file={file} sources={result.sources} />
						))}
					</ul>
					{hotspots.action ? (
						<p
							data-testid="project-overview-top-action"
							data-action={hotspots.action.action}
							className="flex min-w-0 flex-wrap items-baseline gap-x-6 tr-text-metadata text-text-muted"
						>
							<span>
								{t("sessionInsights.projectOverview.hotspots.topAction", {
									action: t(ACTION_LABEL[hotspots.action.action]),
								})}
							</span>
							<code className="min-w-0 truncate tr-code-text-small text-text-default">
								{hotspots.action.path}
							</code>
						</p>
					) : null}
				</>
			)}
		</Card>
	);
}

// ── Patterns ──

export function PatternsCard({ result, onOpen }: CardProps) {
	const t = useT();
	const locale = localeOf(t);
	const patterns = result.heavy?.patterns ?? null;
	const transition = patterns?.transition ?? null;
	const recovery = patterns?.recovery ?? null;
	return (
		<Card
			testId="project-overview-patterns"
			icon={RiRouteLine}
			title={t("sessionInsights.hub.nav.patterns")}
			link={
				<SectionLink
					link={{ to: "view", view: "sequences" }}
					onOpen={onOpen}
					testId="project-overview-link-sequences"
				>
					{t("sessionInsights.projectOverview.patterns.all")}
				</SectionLink>
			}
		>
			{patterns === null ? (
				<Reading digests={result.digests} />
			) : (
				<>
					{transition === null ? (
						<Empty testId="project-overview-patterns-none">
							{t("sessionInsights.projectOverview.patterns.none")}
						</Empty>
					) : (
						<FigureText
							testId="project-overview-transition"
							figures={[
								{
									metric: "sequences",
									origin: "counted",
									exact: formatCount(locale, transition.count),
									detail: t("sessionInsights.projectOverview.patterns.transitionDetail", {
										count: formatCount(locale, transition.count),
										total: formatCount(locale, transition.sourceTransitions),
										source: t(ACTIVITY_LABEL[transition.source]),
									}),
								},
							]}
							sources={result.sources}
							className="tr-text-ui text-text-default"
						>
							{t("sessionInsights.projectOverview.patterns.transition", {
								source: t(ACTIVITY_LABEL[transition.source]),
								target: t(ACTIVITY_LABEL[transition.target]),
								share: formatPercent(locale, transition.share),
							})}
						</FigureText>
					)}
					{recovery ? (
						<FigureText
							testId="project-overview-recovery"
							figures={[
								{
									metric: "sequences",
									origin: "counted",
									exact: formatPercent(locale, recovery.share),
									detail: t("sessionInsights.projectOverview.patterns.recoveryDetail", {
										recovered: formatCount(locale, recovery.recovered),
										failures: formatCount(locale, recovery.failures),
									}),
								},
							]}
							sources={result.sources}
							className="tr-text-metadata text-text-muted"
						>
							{t("sessionInsights.projectOverview.patterns.recovery", {
								count: recovery.steps,
								steps: formatCount(locale, recovery.steps),
								share: formatPercent(locale, recovery.share),
							})}
						</FigureText>
					) : null}
				</>
			)}
		</Card>
	);
}

// ── A/B ──

function AbMetric({
	metric,
	sources,
}: {
	metric: ProjectOverviewCompare["metrics"][number];
	sources: Sources;
}) {
	const t = useT();
	const locale = localeOf(t);
	const value = (side: "a" | "b") => {
		const figure = metric[side].value;
		return figure === null ? NONE : formatMetric(t, locale, metric.id, figure);
	};
	const values = t("sessionInsights.projectOverview.ab.values", { a: value("a"), b: value("b") });
	return (
		<li
			data-testid="project-overview-ab-metric"
			data-metric={metric.id}
			className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-2 tr-text-metadata"
		>
			<span className="text-text-default">{t(COMPARE_METRIC_LABEL[metric.id])}</span>
			<FigureText
				figures={[
					{
						metric: "sliceCompare",
						origin: isBadged(metric.a.origin) ? metric.a.origin : metric.b.origin,
						exact: values,
						detail: t(COMPARE_STAT_LABEL[metric.stat]),
					},
				]}
				sources={sources}
				className="text-text-muted"
			>
				{values}
			</FigureText>
			<VerdictPill verdict={metric.verdict} testId="project-overview-ab-verdict" />
		</li>
	);
}

export function AbCard({ result, onOpen }: CardProps) {
	const t = useT();
	const locale = localeOf(t);
	const ab = result.heavy?.ab ?? null;
	return (
		<Card
			testId="project-overview-ab"
			icon={RiScales3Line}
			title={t("sessionInsights.stats.section.ab")}
			link={
				<SectionLink
					link={{ to: "view", view: "ab" }}
					onOpen={onOpen}
					testId="project-overview-link-ab"
				>
					{t("sessionInsights.projectOverview.ab.all")}
				</SectionLink>
			}
		>
			{ab === null ? (
				<Reading digests={result.digests} />
			) : !ab.a.key || !ab.b.key || ab.a.sessions === 0 || ab.b.sessions === 0 ? (
				<Empty testId="project-overview-ab-none">
					{t("sessionInsights.projectOverview.ab.none")}
				</Empty>
			) : (
				<>
					<p data-testid="project-overview-ab-slices" className="tr-text-ui text-text-default">
						{t("sessionInsights.projectOverview.ab.slices", {
							a: modelLabel(ab.a.key, [ab.b.key]),
							na: formatCount(locale, ab.a.sessions),
							b: modelLabel(ab.b.key, [ab.a.key]),
							nb: formatCount(locale, ab.b.sessions),
						})}
					</p>
					<ul className="flex min-w-0 flex-col gap-2">
						{ab.metrics.map((metric) => (
							<AbMetric key={metric.id} metric={metric} sources={result.sources} />
						))}
					</ul>
				</>
			)}
		</Card>
	);
}
