import {
	isUnappliedIsolated,
	type SubagentBatch,
	type SubagentBatchMember,
} from "@thinkrail/contracts";

export type PartApplyState = "applied" | "conflict" | "waiting" | "discarded" | "empty";

/** The parts in the order they are applied. */
export function orderedParts(batch: SubagentBatch): SubagentBatchMember[] {
	const order = batch.order ?? batch.members.map((member) => member.label);
	return order.flatMap((label) => batch.members.filter((member) => member.label === label));
}

export function partApplyState(member: SubagentBatchMember): PartApplyState {
	if (member.applied) return "applied";
	const isolated = member.isolated;
	if (isolated?.state === "conflict") return "conflict";
	if (isolated?.state === "discarded") return "discarded";
	return isUnappliedIsolated(isolated) && (isolated?.files ?? 0) > 0 ? "waiting" : "empty";
}

/** The parts Apply all would still apply, in order. */
export function partsToApply(batch: SubagentBatch): SubagentBatchMember[] {
	return orderedParts(batch).filter((member) => {
		const state = partApplyState(member);
		return state === "waiting" || state === "conflict";
	});
}

/** Parts left to apply that changed files they do not own: applying them needs the user's confirmation. */
export function strayParts(batch: SubagentBatch): SubagentBatchMember[] {
	return partsToApply(batch).filter((member) => (member.outOfBounds?.length ?? 0) > 0);
}
