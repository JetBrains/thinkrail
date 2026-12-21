import {
	type BreakdownBudget,
	type BreakdownEdit,
	type BreakdownResponse,
	type DelegateParallelArgs,
	SUBAGENT_BATCH_LABELS,
} from "@thinkrail/contracts";

export interface ProposedPart {
	label: string;
	title: string;
	agent: string;
	task: string;
	owns: string[];
	model?: string;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/** The call's arguments, read defensively; parts get the labels the host gives them. */
export function readProposal(args: Record<string, unknown>): {
	goal: string;
	contract: string;
	parts: ProposedPart[];
} {
	const parts = Array.isArray(args.parts) ? args.parts : [];
	return {
		goal: text(args.goal),
		contract: text(args.contract),
		parts: parts.flatMap((raw: unknown, index): ProposedPart[] => {
			if (!raw || typeof raw !== "object") return [];
			const part = raw as Record<string, unknown>;
			const owns = Array.isArray(part.owns)
				? part.owns.filter((glob): glob is string => typeof glob === "string")
				: [];
			const model = text(part.model);
			return [
				{
					label: SUBAGENT_BATCH_LABELS[index] ?? String(index + 1),
					title: text(part.title),
					agent: text(part.subagent_type) || "worker",
					task: text(part.task),
					owns,
					...(model ? { model } : {}),
				},
			];
		}),
	};
}

export function proposalArgs(proposal: ReturnType<typeof readProposal>): DelegateParallelArgs {
	return {
		goal: proposal.goal,
		contract: proposal.contract,
		parts: proposal.parts.map((part) => ({
			title: part.title,
			subagent_type: part.agent,
			task: part.task,
			owns: part.owns,
			...(part.model ? { model: part.model } : {}),
		})),
	};
}

/** The card's recorded decision (the tool result's details, or a response sent after a restart). */
export function readDecision(value: unknown): BreakdownResponse | undefined {
	if (!value || typeof value !== "object") return undefined;
	const decision: unknown = Reflect.get(value, "decision");
	return decision === "approve" || decision === "reject" ? (value as BreakdownResponse) : undefined;
}

export function globLines(owns: readonly string[]): string {
	return owns.join("\n");
}

function globsOf(lines: string): string[] {
	return lines
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

/** The user's edits as the host takes them; undefined while nothing was changed. */
export function breakdownEdits(
	parts: readonly ProposedPart[],
	globs: Readonly<Record<string, string>>,
	removed: readonly string[],
): BreakdownEdit[] | undefined {
	const edits = parts
		.filter((part) => !removed.includes(part.label))
		.map((part) => ({
			label: part.label,
			owns: globs[part.label] !== undefined ? globsOf(globs[part.label] ?? "") : part.owns,
		}));
	const unchanged =
		edits.length === parts.length &&
		edits.every((edit, index) => edit.owns.join("\n") === parts[index]?.owns.join("\n"));
	return unchanged ? undefined : edits;
}

/** "4 × 80 = 320" when the parts have one budget, else "80 + 40 = 120". */
export function budgetFormula(turns: readonly (number | undefined)[]): string {
	const values = turns.map((value) => value ?? 0);
	const total = values.reduce((sum, value) => sum + value, 0);
	const first = values[0] ?? 0;
	return values.every((value) => value === first)
		? `${values.length} × ${first} = ${total}`
		: `${values.join(" + ")} = ${total}`;
}

export function overBudget(budget: BreakdownBudget): boolean {
	return budget.limit !== undefined && budget.used + budget.turns > budget.limit;
}

/** What "Approve and raise" raises the request's budget to: what the parts need, at most the maximum. */
export function raiseTarget(budget: BreakdownBudget): number | undefined {
	if (!overBudget(budget) || budget.max === undefined || budget.limit === undefined)
		return undefined;
	const target = Math.min(budget.max, budget.used + budget.turns);
	return target > budget.limit ? target : undefined;
}
