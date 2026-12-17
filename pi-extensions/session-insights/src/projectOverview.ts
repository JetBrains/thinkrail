import { compareSlices } from "./compare.ts";
import {
	FINDING_RULES,
	type Figure,
	type Finding,
	type FindingSeverity,
	type IndexState,
	METRIC_SOURCES,
	type ModelCallShare,
	PROJECT_OVERVIEW_RULES,
	type ProjectOverviewCompare,
	type ProjectOverviewFinding,
	type ProjectOverviewHeavy,
	type ProjectOverviewParams,
	type ProjectOverviewPatterns,
	type ProjectOverviewResult,
	type ProjectUsage,
	type ProjectUsageWindow,
	SEQUENCE_RULES,
	SESSION_INSIGHTS_API_VERSION,
} from "./core.ts";
import { digestsComplete, type StatsInput, type StatsScope, statsScope } from "./crossSession.ts";
import { localDay } from "./day.ts";
import { buildFindings, HIDDEN_FINDINGS, parseHidden, rememberTally, tallyOf } from "./findings.ts";
import { buildHotspots } from "./hotspots.ts";
import { sliceYielder } from "./lines.ts";
import type { Redactor } from "./redact.ts";
import { buildSequences } from "./sequences.ts";
import { byText, dayRange } from "./stats.ts";
import type { JsonStore } from "./store.ts";
import { addTotals, costOrigin, emptySpend, tokensOf, tokenTotals } from "./totals.ts";

const R = PROJECT_OVERVIEW_RULES;
const SEVERITY_ORDER: readonly FindingSeverity[] = ["error", "warning", "info"];
const SLICE_MS = 8;

export interface ProjectOverviewInput extends StatsInput {
	/** Hidden findings, and the remembered tally a complete project answer refreshes. */
	store: JsonStore;
	redactor?: Redactor;
	/** Today's end of the usage window (`Date.now` by default). */
	now?: () => number;
	/** Once aborted, the heavy part stops at its next stage and rejects with the reason. */
	signal?: AbortSignal;
	sliceMs?: number;
}

type Entry = StatsScope["placed"][number];

function counted(value: number | null): Figure {
	return { value, origin: "counted" };
}

function window(entries: readonly Entry[]): ProjectUsageWindow {
	const spend = emptySpend();
	const outside = { cost: 0, tokens: 0 };
	let unmeasured = false;
	const calls = new Map<string, number>();
	for (const { row, summary, rewindJoin } of entries) {
		addTotals(spend, summary.rewindUsage?.spend ?? summary.spend);
		const attributed = rewindJoin?.outside ?? row.subagentsOutside.value;
		outside.cost += attributed?.cost ?? 0;
		outside.tokens += attributed?.tokens ?? 0;
		if (rewindJoin ? !rewindJoin.measured : row.subagentsOutside.origin === "notMeasured")
			unmeasured = true;
		if (summary.rewindUsage) {
			for (const [model, count] of Object.entries(summary.rewindUsage.modelCalls))
				calls.set(model, (calls.get(model) ?? 0) + count);
		} else {
			for (const [model, use] of Object.entries(summary.models))
				calls.set(model, (calls.get(model) ?? 0) + use.messages);
		}
	}
	const total = [...calls.values()].reduce((sum, value) => sum + value, 0);
	const share = (value: number): Figure => counted(total > 0 ? value / total : null);
	const ranked = [...calls]
		.filter(([, value]) => value > 0)
		.sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
	const models: ModelCallShare[] = ranked
		.slice(0, R.models)
		.map(([model, value]) => ({ model, calls: counted(value), share: share(value) }));
	const rest = ranked.slice(R.models);
	const restCalls = rest.reduce((sum, [, value]) => sum + value, 0);
	return {
		sessions: counted(entries.length),
		tokens: { value: tokenTotals(spend), origin: "recorded" },
		cost: { value: spend.cost, origin: costOrigin(spend) },
		outside: { value: outside, origin: unmeasured ? "notMeasured" : "recorded" },
		headline: spend.cost > 0 ? "cost" : "tokens",
		models,
		others:
			rest.length > 0
				? { models: rest.length, calls: counted(restCalls), share: share(restCalls) }
				: null,
	};
}

/** The usage cards from the summaries: the window by start day, and all time. */
function usageOf(entries: readonly Entry[], now: number): ProjectUsage {
	const today = new Date(now);
	const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (R.days - 1));
	const days = dayRange(localDay(first.getTime()), localDay(now));
	const at = new Map(days.map((day, index) => [day, index]));
	const sessions = new Array<number>(days.length).fill(0);
	const tokens = new Array<number>(days.length).fill(0);
	const cost = new Array<number>(days.length).fill(0);
	const recent = entries.filter(({ row, summary }) => {
		const start = row.start.value;
		const index = start === null ? undefined : at.get(localDay(start));
		if (index === undefined) return false;
		sessions[index] = (sessions[index] ?? 0) + 1;
		const spend = summary.rewindUsage?.spend ?? summary.spend;
		tokens[index] = (tokens[index] ?? 0) + tokensOf(spend);
		cost[index] = (cost[index] ?? 0) + spend.cost;
		return true;
	});
	return {
		recent: { ...window(recent), countedBy: "startDay", days, perDay: { sessions, tokens, cost } },
		all: window(entries),
	};
}

function card(finding: Finding): ProjectOverviewFinding {
	return {
		id: finding.id,
		rule: finding.rule,
		group: finding.group,
		severity: finding.severity,
		heuristic: finding.heuristic,
		subject: finding.subject,
		count: finding.count,
		total: finding.total,
		rate: finding.rate,
		figures: finding.figures,
		ratio: finding.ratio,
		names: finding.names,
		shares: finding.shares,
		worked: finding.worked,
		links: finding.links,
		sessions: finding.sessions,
		last: finding.last,
	};
}

function patternsOf(scope: StatsScope): ProjectOverviewPatterns {
	const sequences = buildSequences(scope.ready);
	let best: ProjectOverviewPatterns["transition"] = null;
	for (const cell of sequences.cells) {
		if (cell.source === cell.target) continue;
		if (
			best &&
			(cell.count < best.count || (cell.count === best.count && cell.share <= best.share))
		)
			continue;
		const source = sequences.nodes.find((node) => node.activity === cell.source);
		best = {
			source: cell.source,
			target: cell.target,
			count: cell.count,
			share: cell.share,
			sourceTransitions: source?.transitions ?? 0,
		};
	}
	const { flow } = sequences;
	const recovered =
		flow.columns[SEQUENCE_RULES.flowSteps + 1]?.find((node) => node.key === "recovered")?.count ??
		0;
	return {
		transition: best,
		transitions: sequences.transitions,
		recovery:
			flow.failures > 0
				? {
						recovered,
						failures: flow.failures,
						share: recovered / flow.failures,
						steps: SEQUENCE_RULES.flowSteps,
					}
				: null,
	};
}

async function compareOf(
	input: ProjectOverviewInput,
	scope: StatsScope,
	params: ProjectOverviewParams,
): Promise<ProjectOverviewCompare> {
	const compare = await compareSlices(
		scope.ready,
		{ scope: params.scope, by: "model" },
		input.projects,
		input.labelsOf,
	);
	const metrics = compare.metrics.filter((metric) => metric.id !== "sessions");
	const apart = (metric: (typeof metrics)[number]) =>
		metric.low !== null && metric.high !== null && (metric.low > 0 || metric.high < 0);
	return {
		a: { key: compare.a.key, sessions: compare.a.sessions.length },
		b: { key: compare.b.key, sessions: compare.b.sessions.length },
		metrics: [...metrics.filter(apart), ...metrics.filter((metric) => !apart(metric))]
			.slice(0, R.metrics)
			.map((metric) => ({
				id: metric.id,
				stat: metric.stat,
				direction: metric.direction,
				a: metric.a,
				b: metric.b,
				delta: metric.delta,
				relative: metric.relative,
				low: metric.low,
				high: metric.high,
				verdict: metric.verdict,
			})),
		distinguishable: compare.distinguishable,
	};
}

/** The cards read from the digests, every one from the same scope snapshot, in stages that yield. */
async function heavyOf(
	input: ProjectOverviewInput,
	scope: StatsScope,
	params: ProjectOverviewParams,
): Promise<ProjectOverviewHeavy> {
	const yielder = sliceYielder(input.sliceMs ?? SLICE_MS, undefined, input.signal);
	const stage = async () => {
		if (yielder.due()) await yielder.pause();
	};
	const { hidden } = await input.store.read(HIDDEN_FINDINGS, parseHidden);
	await stage();
	const findings = await buildFindings(input, scope.ready, new Set(hidden), input.redactor);
	await stage();
	const hotspots = buildHotspots(scope.ready, "touches", input.projects);
	await stage();
	const patterns = patternsOf(scope);
	await stage();
	const ab = await compareOf(input, scope, params);
	await stage();
	const visible = findings
		.filter((finding) => !finding.hidden)
		.map((finding, order) => ({ finding, order }))
		.sort(
			(a, b) =>
				SEVERITY_ORDER.indexOf(a.finding.severity) - SEVERITY_ORDER.indexOf(b.finding.severity) ||
				a.order - b.order,
		)
		.map(({ finding }) => finding);
	return {
		findings: {
			top: visible.slice(0, R.findings).map(card),
			tally: tallyOf(findings),
			rules: FINDING_RULES,
		},
		hotspots: {
			top: hotspots.files.slice(0, R.hotspots),
			action: hotspots.files.find((file) => file.action !== "none") ?? null,
			totalFiles: hotspots.totalFiles,
		},
		patterns,
		ab,
	};
}

/**
 * `project.overview`: one scope snapshot (`statsScope`, which queues the missing digests). The recent
 * rows and the usage come from the list rows and summaries at once; the heavy part only once the index
 * is ready and every session has a digest, and a complete answer for a project refreshes its remembered
 * findings tally.
 */
export async function buildProjectOverview(
	input: ProjectOverviewInput,
	state: IndexState,
	params: ProjectOverviewParams,
): Promise<ProjectOverviewResult> {
	const scope = await statsScope(input, state);
	const now = (input.now ?? Date.now)();
	const heavy = digestsComplete(state, scope.progress) ? await heavyOf(input, scope, params) : null;
	if (heavy && params.scope.kind === "project")
		await rememberTally(input.store, params.scope.projectId, heavy.findings.tally, now);
	return {
		apiVersion: SESSION_INSIGHTS_API_VERSION,
		state,
		digests: scope.progress,
		sessions: scope.sessions,
		recent: scope.rows.slice(0, R.recent),
		usage: usageOf(scope.placed, now),
		heavy,
		sources: METRIC_SOURCES,
	};
}
