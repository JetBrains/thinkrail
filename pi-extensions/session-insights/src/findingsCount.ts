import {
	type FindingSeverity,
	type FindingsCountParams,
	type FindingsCountResult,
	type FindingsTally,
	SESSION_INSIGHTS_API_VERSION,
} from "./core.ts";
import { builtScope, digestsComplete, type StatsInput } from "./crossSession.ts";
import {
	buildFindings,
	FINDINGS_TALLY,
	HIDDEN_FINDINGS,
	parseHidden,
	parseTallies,
	rememberTally,
	tallyOf,
} from "./findings.ts";
import { placedSummaries } from "./list.ts";
import type { JsonStore } from "./store.ts";
import { isRecord } from "./totals.ts";

const PROJECT_ID_MAX = 400;

export interface FindingsCountInput extends StatsInput {
	store: JsonStore;
	now?: () => number;
}

export function parseFindingsCountParams(value: unknown): FindingsCountParams {
	if (isRecord(value)) {
		const { projectId } = value;
		if (typeof projectId === "string" && projectId.length > 0 && projectId.length <= PROJECT_ID_MAX)
			return { projectId };
	}
	throw new Error("Invalid findings.count params");
}

/** The most severe severity present; `info` at zero. */
function toneOf(tally: FindingsTally): FindingSeverity {
	return tally.error > 0 ? "error" : tally.warning > 0 ? "warning" : "info";
}

/**
 * The scope's visible tally from the digests already built, `null` unless the index is ready and every
 * session of the scope has one. Never queues, builds or waits for a digest, and reads no session file
 * unless the digests are complete (then only the first prompts the list reads).
 */
async function warmTally(input: FindingsCountInput): Promise<FindingsTally | null> {
	const state = input.index.state();
	if (state.phase !== "ready") return null;
	const summaries = placedSummaries(input).map(({ summary }) => summary);
	if (!digestsComplete(state, input.digests.progress(summaries))) return null;
	const scope = await builtScope(input, state);
	if (!digestsComplete(state, scope.progress)) return null;
	const { hidden } = await input.store.read(HIDDEN_FINDINGS, parseHidden);
	return tallyOf(await buildFindings(input, scope.ready, new Set(hidden), null));
}

/** `findings.count`: the project's visible findings from warm digests, remembered as it answers, else as remembered. */
export async function buildFindingsCount(
	input: FindingsCountInput,
	params: FindingsCountParams,
): Promise<FindingsCountResult> {
	const warm = await warmTally(input);
	if (warm) {
		const at = (input.now ?? Date.now)();
		await rememberTally(input.store, params.projectId, warm, at);
		return answer(warm, false, at);
	}
	const { projects } = await input.store.read(FINDINGS_TALLY, parseTallies);
	const kept = projects.find((item) => item.projectId === params.projectId);
	if (!kept) return answer({ total: 0, error: 0, warning: 0, info: 0 }, false, null);
	const { total, error, warning, info, at } = kept;
	return answer({ total, error, warning, info }, true, at);
}

function answer(tally: FindingsTally, remembered: boolean, at: number | null): FindingsCountResult {
	return {
		apiVersion: SESSION_INSIGHTS_API_VERSION,
		count: tally.total,
		tone: toneOf(tally),
		tally,
		remembered,
		at,
	};
}

/**
 * After a finding was hidden or shown again: recomputes the remembered tally of every remembered project
 * whose digests are complete; the others keep theirs until their next complete answer, since a tally
 * without the findings cannot tell which of them the id was.
 */
export async function refreshFindingsTallies(
	store: JsonStore,
	inputOf: (projectId: string) => StatsInput,
	signal?: AbortSignal,
	now: () => number = Date.now,
): Promise<void> {
	const { projects } = await store.read(FINDINGS_TALLY, parseTallies);
	for (const { projectId } of projects) {
		signal?.throwIfAborted();
		const tally = await warmTally({ ...inputOf(projectId), store });
		signal?.throwIfAborted();
		if (tally) await rememberTally(store, projectId, tally, now());
	}
}
