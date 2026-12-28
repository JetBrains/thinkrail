import { completionDelivery } from "@thinkrail/contracts";
import { isNoticeTurn } from "../lib";
import type { ChatTurn } from "./types";

function isUnansweredResult(turn: ChatTurn | undefined): boolean {
	if (turn?.kind !== "backgroundCommandCompletion" && turn?.kind !== "subagentCompletion")
		return false;
	const delivery = completionDelivery(turn.details);
	if (delivery !== undefined) return delivery === "appended";
	return turn.kind === "backgroundCommandCompletion"
		? turn.details.status === "stopped"
		: turn.details.abortReason === "user";
}

export function isAsideTurn(turn: ChatTurn): boolean {
	return (
		turn.kind === "userAgentRun" ||
		(turn.kind === "batchResult" && turn.details.kind !== "parallel") ||
		(turn.kind === "planDecision" && turn.details.decision !== "here")
	);
}

export function lastRoundTurn(turns: readonly ChatTurn[]): ChatTurn | undefined {
	return turns.findLast((turn) => !isAsideTurn(turn) && !isNoticeTurn(turn));
}

export function insertRoundCloser(turns: readonly ChatTurn[], closer: ChatTurn): ChatTurn[] {
	let at = turns.length;
	for (let i = turns.length - 1; i >= 0; i--) {
		const turn = turns[i];
		if (isUnansweredResult(turn)) at = i;
		else if (!turn || !isNoticeTurn(turn)) break;
	}
	return [...turns.slice(0, at), closer, ...turns.slice(at)];
}

export function settledRunSlice(
	turns: readonly ChatTurn[],
	end: number,
	from: number | null,
): { turns: ChatTurn[]; end: number; from: number } {
	const runFrom = Math.min(Math.max(from ?? lastPromptIndex(turns, end), 0), end);
	let keep = runFrom;
	for (let i = runFrom - 1; i >= 0; i--) {
		const turn = turns[i];
		if (turn?.kind === "assistant" && turn.message.timestamp) {
			keep = i;
			break;
		}
	}
	return { turns: turns.slice(keep, end + 1), end: end - keep, from: runFrom - keep };
}

function lastPromptIndex(turns: readonly ChatTurn[], end: number): number {
	for (let i = end; i >= 0; i--) if (turns[i]?.kind === "user") return i;
	return 0;
}
