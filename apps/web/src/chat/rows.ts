import {
	assistantToolCallsAreExecutable,
	type BackgroundCommandCompletionDetails,
	type ChatHandoffDetails,
	type ContinueInWorkspaceRequestDetails,
	completionDelivery,
	type GitDiffScope,
	type GitFileChange,
	type PeerReportDetails,
	type PeerTaskDetails,
	type PlanDecisionDetails,
	type ReviewFixDetails,
	readSubagentPlan,
	type SubagentBatchResultDetails,
	type SubagentCompletionDetails,
	type SubagentUserRunDetails,
	type ThinkingLevel,
	type TurnChangeSet,
	type WireUserMessage,
	type WorkspaceArtifact,
	type WorkspaceArtifactsSnapshot,
} from "@thinkrail/contracts";
import { strArg } from "@thinkrail/extension-api/web";
import { isNoticeTurn, projectRelativePath } from "../lib";
import type { ArtifactsRoundFilter } from "../store";
import { type AssistantFailure, assistantFailure } from "./assistantFailure";
import type { ChatMessageOrder } from "./chatPreferences";
import { endingSuggestionsCall } from "./composerSuggestions";
import { editFilePath } from "./fileTargets";
import { pulledResult, resultKey } from "./pulledResults";
import { isAsideTurn } from "./roundCloser";
import { currentToolRegistry, resolveProminence, type ToolRegistry } from "./toolRegistry";
import type { ChatTurn, CompactionState, FailureRecovery, ToolResultState } from "./types";

// User-message collapse threshold (PlainUserTurn); also read by row height estimation.
export const LARGE_USER_MESSAGE = 500;

export interface ToolCallData {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	tool: ToolResultState | undefined;
	dead: boolean;
	streaming: boolean;
}

export type RoutineToolStep = { kind: "tool"; id: string } & ToolCallData;

export interface ThinkingStep {
	kind: "thinking";
	id: string;
	text: string;
	streaming: boolean;
	tools: RoutineToolStep[];
}

export type ActivityStep = RoutineToolStep | ThinkingStep;

export type ChatRow =
	| { kind: "user"; id: string; message: WireUserMessage; attachmentNames?: string[] }
	| { kind: "system"; id: string; text: string; label?: string }
	| {
			kind: "error";
			id: string;
			text: string;
			failure?: AssistantFailure;
			recovery?: FailureRecovery;
	  }
	| ({ kind: "compaction"; id: string } & CompactionState)
	| {
			kind: "retry";
			id: string;
			source: "turn" | "summarization";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
	  }
	| { kind: "markdown"; id: string; text: string }
	| { kind: "backgroundCommandCompletion"; id: string; details: BackgroundCommandCompletionDetails }
	| { kind: "subagentCompletion"; id: string; details: SubagentCompletionDetails; text: string }
	| {
			kind: "userAgentRun";
			id: string;
			details: SubagentUserRunDetails;
			completion?: SubagentCompletionDetails;
	  }
	| { kind: "planDecision"; id: string; details: PlanDecisionDetails }
	| { kind: "batchResult"; id: string; details: SubagentBatchResultDetails }
	| { kind: "reviewFix"; id: string; details: ReviewFixDetails; text: string }
	| { kind: "continuationRequest"; id: string; details: ContinueInWorkspaceRequestDetails }
	| { kind: "handoff"; id: string; details: ChatHandoffDetails }
	| { kind: "peerTask"; id: string; details: PeerTaskDetails }
	| { kind: "peerReport"; id: string; details: PeerReportDetails; text: string }
	| ({ kind: "tool"; id: string } & ToolCallData)
	| {
			kind: "activity";
			id: string;
			steps: ActivityStep[];
			live: boolean;
	  }
	| { kind: "divider"; id: string; data: TurnDividerData };

function rowHasToolCall(row: ChatRow, toolCallId: string): boolean {
	if (row.kind === "tool") return row.toolCallId === toolCallId;
	if (row.kind !== "activity") return false;
	return row.steps.some((step) =>
		step.kind === "tool"
			? step.toolCallId === toolCallId
			: step.tools.some((tool) => tool.toolCallId === toolCallId),
	);
}

export function rowsHaveToolCall(rows: readonly ChatRow[], toolCallId: string): boolean {
	return rows.some((row) => rowHasToolCall(row, toolCallId));
}

export function rowIdForToolCall(rows: readonly ChatRow[], toolCallId: string): string | null {
	return rows.find((row) => rowHasToolCall(row, toolCallId))?.id ?? null;
}

export function projectRows(rows: ChatRow[], messageOrder: ChatMessageOrder): ChatRow[] {
	if (messageOrder === "oldest-first" || rows.length < 2) return rows;
	const groups: ChatRow[][] = [];
	let group: ChatRow[] = [];
	for (const row of rows) {
		if (row.kind === "user" && group.length > 0) {
			groups.push(group);
			group = [];
		}
		group.push(row);
	}
	if (group.length > 0) groups.push(group);

	const projected: ChatRow[] = [];
	for (let groupIndex = groups.length - 1; groupIndex >= 0; groupIndex -= 1) {
		const current = groups[groupIndex];
		if (!current) continue;
		for (let rowIndex = current.length - 1; rowIndex >= 0; rowIndex -= 1) {
			const row = current[rowIndex];
			if (row) projected.push(row);
		}
	}
	return projected;
}

function nestRoutineRun(steps: ActivityStep[]): ActivityStep[] {
	const nested: ActivityStep[] = [];
	let currentThinking: ThinkingStep | undefined;
	for (const step of steps) {
		if (step.kind === "thinking") {
			currentThinking = { ...step, tools: [] };
			nested.push(currentThinking);
		} else if (currentThinking) {
			currentThinking.tools.push(step);
		} else {
			nested.push(step);
		}
	}
	return nested;
}

export function opensRound(turn: ChatTurn): boolean {
	switch (turn.kind) {
		case "user":
		case "reviewFix":
		case "continuationRequest":
		case "handoff":
		case "peerTask":
			return true;
		case "backgroundCommandCompletion":
		case "subagentCompletion":
		case "peerReport":
			return completionDelivery(turn.details) !== "run";
		case "planDecision":
			return turn.details.decision === "here";
		default:
			return false;
	}
}

function nextRoundTurn(turns: readonly ChatTurn[], index: number): ChatTurn | undefined {
	for (let i = index + 1; i < turns.length; i++) {
		const turn = turns[i];
		if (turn && !isAsideTurn(turn)) return turn;
	}
	return undefined;
}

function roundStartMs(turn: ChatTurn): number | null {
	if (!opensRound(turn)) return null;
	const at =
		turn.kind === "user" ? turn.message.timestamp : "timestamp" in turn ? turn.timestamp : null;
	return typeof at === "number" && Number.isFinite(at) ? at : null;
}

function roundOpenerIndex(turns: readonly ChatTurn[], endIndex: number): number {
	for (let i = endIndex; i >= 0; i--) {
		const turn = turns[i];
		if (turn && opensRound(turn)) return i;
	}
	return -1;
}

function closesRound(turn: ChatTurn): boolean {
	if (turn.kind === "system") return turn.endedAt !== undefined;
	return turn.kind === "error" && turn.failure !== undefined;
}

function liveRunBoundary(
	turns: readonly ChatTurn[],
	idleTurnCount: number | null,
): { opener: ChatTurn | undefined; from: number } {
	const openerIdx = roundOpenerIndex(turns, turns.length - 1);
	const runFrom = idleTurnCount ?? closedRoundEnd(turns, openerIdx);
	return openerIdx >= runFrom
		? { opener: turns[openerIdx], from: openerIdx + 1 }
		: { opener: undefined, from: runFrom };
}

export function liveRunStartMs(
	turns: readonly ChatTurn[],
	runStartedAt: number | null,
	idleTurnCount: number | null,
): number | null {
	const { opener } = liveRunBoundary(turns, idleTurnCount);
	return opener ? roundStartMs(opener) : runStartedAt;
}

export interface LiveRunModel {
	model: string;
	level: ThinkingLevel | null;
}

export function liveRunModel(
	turns: readonly ChatTurn[],
	idleTurnCount: number | null,
): LiveRunModel | null {
	const { from } = liveRunBoundary(turns, idleTurnCount);
	for (let i = turns.length - 1; i >= from; i--) {
		const turn = turns[i];
		if (turn?.kind !== "assistant") continue;
		const { provider, model, thinkingLevel } = turn.message;
		if (!provider || !model) return null;
		return { model: `${provider}/${model}`, level: thinkingLevel ?? null };
	}
	return null;
}

export function liveRoundToolCount(
	turns: readonly ChatTurn[],
	idleTurnCount: number | null,
): number {
	const { from } = liveRunBoundary(turns, idleTurnCount);
	let count = 0;
	for (let i = turns.length - 1; i >= from; i--) {
		const turn = turns[i];
		if (turn?.kind !== "assistant") continue;
		for (const block of turn.message.content) if (block.type === "toolCall") count++;
	}
	return count;
}

function closedRoundEnd(turns: readonly ChatTurn[], openerIdx: number): number {
	for (let i = turns.length - 1; i > openerIdx; i--) {
		const turn = turns[i];
		if (turn && closesRound(turn)) return i + 1;
	}
	return Math.max(openerIdx, 0);
}

export interface DividerArtifact {
	path: string;
	label: string;
}

export interface RoundArtifact extends DividerArtifact {
	rounds: readonly number[];
}

function roundShows(artifact: WorkspaceArtifact, filter: ArtifactsRoundFilter): boolean {
	if (artifact.state !== "live") return false;
	if (filter === "published") return artifact.published === true;
	return filter === "all" || artifact.role === "result";
}

export function sessionRoundArtifacts(
	snapshot: WorkspaceArtifactsSnapshot | undefined,
	sessionId: string,
	filter: ArtifactsRoundFilter,
): RoundArtifact[] {
	if (!snapshot) return [];
	const prefix = `${snapshot.dir}/`;
	return snapshot.artifacts.flatMap((artifact) => {
		if (!roundShows(artifact, filter)) return [];
		const rounds = (artifact.rounds ?? [])
			.filter((round) => round.sessionId === sessionId)
			.map((round) => round.startedAt);
		const label = artifact.path.startsWith(prefix)
			? artifact.path.slice(prefix.length)
			: artifact.path;
		return rounds.length ? [{ path: artifact.path, label, rounds }] : [];
	});
}

export function deriveRows(
	turns: ChatTurn[],
	toolResults: Record<string, ToolResultState>,
	isStreaming: boolean,
	isSpec?: (path: string) => boolean,
	agentTurns: readonly TurnChangeSet[] = [],
	workspaceRoot?: string,
	roundArtifacts: readonly RoundArtifact[] = [],
	registry: ToolRegistry = currentToolRegistry(),
): ChatRow[] {
	const rows: ChatRow[] = [];
	let run: ActivityStep[] = [];
	const received = new Set<string>();
	const plannedRuns = new Map<string, SubagentCompletionDetails>();
	for (const turn of turns)
		if (turn.kind === "subagentCompletion" && readSubagentPlan(turn.details))
			plannedRuns.set(turn.details.childSessionId, turn.details);
	for (const turn of turns) {
		const key = resultKey(turn);
		if (key) received.add(key);
	}

	const flushRun = (live = false) => {
		const first = run[0];
		if (!first) return;
		rows.push({ kind: "activity", id: `activity:${first.id}`, steps: nestRoutineRun(run), live });
		run = [];
	};

	let latest: ChatTurn | undefined;
	for (let i = 0; i < turns.length; i++) {
		const turn = turns[i];
		if (!turn) continue;
		if (!isNoticeTurn(turn) && !isAsideTurn(turn)) latest = turn;
		if (turn.kind === "assistant") {
			const { message } = turn;
			const dead = !assistantToolCallsAreExecutable(message.stopReason);
			for (let b = 0; b < message.content.length; b++) {
				const block = message.content[b];
				if (!block) continue;
				if (block.type === "thinking") {
					if (block.thinking.trim().length === 0) continue;
					run.push({
						kind: "thinking",
						id: `${turn.id}:thinking:${b}`,
						text: block.thinking,
						streaming: turn.streaming,
						tools: [],
					});
				} else if (block.type === "text") {
					if (block.text.trim().length === 0) continue;
					flushRun();
					rows.push({ kind: "markdown", id: `${turn.id}:text:${b}`, text: block.text });
				} else if (block.type === "toolCall") {
					const data: ToolCallData = {
						toolCallId: block.id,
						toolName: block.name,
						args: block.arguments,
						tool: toolResults[block.id],
						dead,
						streaming: turn.streaming,
					};
					const pulled = pulledResult(block.name, block.arguments, data.tool);
					if (pulled && !received.has(pulled.key)) {
						received.add(pulled.key);
						flushRun();
						rows.push(
							pulled.kind === "subagentCompletion"
								? { kind: pulled.kind, id: block.id, details: pulled.details, text: pulled.text }
								: { kind: pulled.kind, id: block.id, details: pulled.details },
						);
					} else if (resolveProminence(block.name, registry).prominence === "primary") {
						flushRun();
						rows.push({ kind: "tool", id: block.id, ...data });
					} else {
						run.push({ kind: "tool", id: block.id, ...data });
					}
				}
			}
		} else {
			flushRun();
			switch (turn.kind) {
				case "user":
					rows.push({
						kind: "user",
						id: turn.id,
						message: turn.message,
						...(turn.attachmentNames ? { attachmentNames: turn.attachmentNames } : {}),
					});
					break;
				case "system":
					if (turn.text !== undefined)
						rows.push({
							kind: "system",
							id: turn.id,
							text: turn.text,
							...(turn.label ? { label: turn.label } : {}),
						});
					break;
				case "error":
					rows.push({
						kind: "error",
						id: turn.id,
						text: turn.text,
						...(turn.failure ? { failure: turn.failure } : {}),
						...(turn.recovery ? { recovery: turn.recovery } : {}),
					});
					break;
				case "compaction":
					rows.push(turn);
					break;
				case "retry":
					rows.push({
						kind: "retry",
						id: turn.id,
						source: turn.source,
						attempt: turn.attempt,
						maxAttempts: turn.maxAttempts,
						delayMs: turn.delayMs,
					});
					break;
				case "backgroundCommandCompletion":
					rows.push({ kind: "backgroundCommandCompletion", id: turn.id, details: turn.details });
					break;
				case "subagentCompletion":
					rows.push({
						kind: "subagentCompletion",
						id: turn.id,
						details: turn.details,
						text: turn.text,
					});
					break;
				case "userAgentRun": {
					const completion = plannedRuns.get(turn.details.childSessionId);
					rows.push({
						kind: "userAgentRun",
						id: turn.id,
						details: turn.details,
						...(completion ? { completion } : {}),
					});
					break;
				}
				case "planDecision":
					rows.push({ kind: "planDecision", id: turn.id, details: turn.details });
					break;
				case "batchResult":
					rows.push({ kind: "batchResult", id: turn.id, details: turn.details });
					break;
				case "reviewFix":
					rows.push({ kind: "reviewFix", id: turn.id, details: turn.details, text: turn.text });
					break;
				case "continuationRequest":
					rows.push({ kind: "continuationRequest", id: turn.id, details: turn.details });
					break;
				case "handoff":
					rows.push({ kind: "handoff", id: turn.id, details: turn.details });
					break;
				case "peerTask":
					rows.push({ kind: "peerTask", id: turn.id, details: turn.details });
					break;
				case "peerReport":
					rows.push({ kind: "peerReport", id: turn.id, details: turn.details, text: turn.text });
					break;
			}
		}
		const next = nextRoundTurn(turns, i);
		if (
			latest &&
			!isAsideTurn(turn) &&
			!opensRound(latest) &&
			(next ? opensRound(next) : !isStreaming)
		) {
			flushRun();
			const data = turnDivider(
				turns,
				i,
				isSpec,
				agentTurns,
				workspaceRoot,
				roundArtifacts,
				toolResults,
				registry,
			);
			if (data) rows.push({ kind: "divider", id: `${latest.id}:divider`, data });
		}
	}
	flushRun(isStreaming);
	return rows;
}

export interface TurnReceipt {
	scope: Extract<GitDiffScope, { kind: "turn" }>;
	changes: GitFileChange[];
}

export interface TurnDividerData {
	outcome: "done" | "stopped" | "error" | null;
	elapsedMs: number | null;
	toolCount: number;
	specs: string[];
	changedFiles: string[];
	artifacts: DividerArtifact[];
	receipt: TurnReceipt | null;
}

export function matchTurnReceipt(
	agentTurns: readonly TurnChangeSet[],
	startMs: number | null,
	nextStartMs: number | null,
): TurnReceipt | null {
	if (startMs === null) return null;
	const runs = agentTurns.filter(
		(turn) => turn.startedAt >= startMs && (nextStartMs === null || turn.startedAt < nextStartMs),
	);
	const first = runs[0];
	const last = runs.at(-1);
	if (!first || !last) return null;
	const byPath = new Map<string, GitFileChange>();
	for (const run of runs) for (const change of run.changes) byPath.set(change.path, change);
	return {
		scope: {
			kind: "turn",
			id: first === last ? last.id : `${first.id}..${last.id}`,
			baseTree: first.baseTree,
			headTree: last.headTree,
			startedAt: first.startedAt,
		},
		changes: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
	};
}

const SPEC_WRITER_TOOL = "spec_create";

const FILE_WRITER_TOOLS = new Set(["write", "edit"]);

export function turnDivider(
	turns: ChatTurn[],
	endIndex: number,
	isSpec: (path: string) => boolean = () => false,
	agentTurns: readonly TurnChangeSet[] = [],
	workspaceRoot?: string,
	roundArtifacts: readonly RoundArtifact[] = [],
	toolResults: Readonly<Record<string, ToolResultState>> = {},
	registry: ToolRegistry = currentToolRegistry(),
	run: { from: number; startedAt: number | null; settledAt: number } | null = null,
): TurnDividerData | null {
	const openerIdx = roundOpenerIndex(turns, endIndex);
	const opener = turns[openerIdx];
	const openerless = run !== null && openerIdx < run.from;
	if (!opener && !openerless) return null;

	let toolCount = 0;
	const written = new Map<string, boolean>();
	let endMs: number | null = null;
	for (let i = openerless ? run.from : openerIdx + 1; i <= endIndex; i++) {
		const turn = turns[i];
		if (turn?.kind === "assistant") {
			if (turn.message.timestamp) endMs = turn.message.timestamp;
			for (const block of turn.message.content) {
				if (block.type !== "toolCall") continue;
				toolCount++;
				const specWrite = block.name === SPEC_WRITER_TOOL;
				if (!specWrite && !FILE_WRITER_TOOLS.has(block.name)) continue;
				const result = toolResults[block.id];
				const reportedPath =
					block.name === "edit"
						? editFilePath(block.arguments, result?.raw, result?.status)
						: strArg(block.arguments, "path");
				if (!reportedPath) continue;
				const path = projectRelativePath(reportedPath, workspaceRoot);
				if (specWrite || isSpec(path)) written.set(path, true);
				else if (!written.has(path)) written.set(path, false);
			}
		} else if (turn?.kind === "system" && turn.endedAt != null) {
			endMs = turn.endedAt;
		}
	}

	const openerMs = opener ? roundStartMs(opener) : null;
	const elapsedMs = openerless
		? run.startedAt !== null
			? run.settledAt - run.startedAt
			: null
		: openerMs != null && endMs != null
			? endMs - openerMs
			: null;
	const windowMs = openerless ? hostRunBoundary(turns, run.from) : openerMs;

	const next = nextRoundTurn(turns, endIndex);
	const nextStartMs = next && opensRound(next) ? roundStartMs(next) : null;
	const receipt = matchTurnReceipt(agentTurns, windowMs, nextStartMs);
	const specs: string[] = [];
	const changedFiles: string[] = [];
	for (const [path, isSpecPath] of written) (isSpecPath ? specs : changedFiles).push(path);
	if (receipt) {
		changedFiles.length = 0;
		for (const change of receipt.changes) {
			if (written.get(change.path) === true || isSpec(change.path)) {
				if (!specs.includes(change.path)) specs.push(change.path);
			} else changedFiles.push(change.path);
		}
	}
	return {
		outcome: roundOutcome(
			turns,
			openerless ? run.from - 1 : openerIdx,
			endIndex,
			toolResults,
			registry,
		),
		elapsedMs,
		toolCount,
		specs,
		changedFiles,
		artifacts: artifactsInRound(roundArtifacts, windowMs, nextStartMs),
		receipt,
	};
}

function hostRunBoundary(turns: readonly ChatTurn[], from: number): number | null {
	for (let i = from - 1; i >= 0; i--) {
		const turn = turns[i];
		if (turn?.kind === "assistant" && turn.message.timestamp) return turn.message.timestamp + 1;
	}
	return null;
}

function artifactsInRound(
	roundArtifacts: readonly RoundArtifact[],
	startMs: number | null,
	nextStartMs: number | null,
): DividerArtifact[] {
	if (startMs === null) return [];
	const inRound = (at: number) => at >= startMs && (nextStartMs === null || at < nextStartMs);
	return roundArtifacts
		.filter((artifact) => artifact.rounds.some(inRound))
		.map(({ path, label }) => ({ path, label }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

function roundOutcome(
	turns: ChatTurn[],
	openerIdx: number,
	endIndex: number,
	toolResults: Readonly<Record<string, ToolResultState>>,
	registry: ToolRegistry,
): TurnDividerData["outcome"] {
	let closer: "done" | "error" | null = null;
	for (let i = endIndex; i > openerIdx; i--) {
		const turn = turns[i];
		if (turn?.kind === "assistant") {
			const { message } = turn;
			if (assistantFailure(message)) return "error";
			if (message.stopReason === "aborted") return "stopped";
			const finished =
				message.stopReason === "stop" ||
				endingSuggestionsCall(message, toolResults, registry) !== null;
			return closer ?? (finished ? "done" : null);
		}
		if (closer) continue;
		if (turn?.kind === "system" && turn.text === undefined) closer = "done";
		else if (turn?.kind === "error" && turn.failure) closer = "error";
	}
	return closer;
}

export function rowIndexForTurn(rows: ChatRow[], turnId: string): number {
	return rows.findIndex((r) => r.id === turnId || r.id.startsWith(`${turnId}:text:`));
}

/** The row that shows a tool call: its own `tool` row, or the `activity` row that groups it. */
export function rowIndexForToolCall(rows: readonly ChatRow[], toolCallId: string): number {
	return rows.findIndex((row) => rowsHaveToolCall([row], toolCallId));
}

function valueEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (!valueEqual(a[i], b[i])) return false;
		return true;
	}
	const aKeys = Object.keys(a);
	const bKeys = Object.keys(b);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.hasOwn(b, key)) return false;
		if (!valueEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
			return false;
	}
	return true;
}

/**
 * Reuse the previous row object for every row whose rendered content is unchanged, so a memoized
 * `ChatTurnView` bails out for rows that did not change across a streaming delta. Pure: it never mutates
 * its inputs and preserves the order/shape of `next`; it only swaps unchanged entries for their prior
 * reference. Row ids are stable across re-derivation (pi appends, never reorders), so matching by id and
 * then value-comparing the rendered fields is sufficient.
 */
export function stabilizeRows(previous: ChatRow[], next: ChatRow[]): ChatRow[] {
	if (previous.length === 0) return next;
	const byId = new Map<string, ChatRow>();
	for (const row of previous) byId.set(row.id, row);
	let changed = false;
	const result = next.map((row) => {
		const prior = byId.get(row.id);
		if (prior && prior !== row && valueEqual(prior, row)) {
			changed = true;
			return prior;
		}
		return row;
	});
	return changed ? result : next;
}
