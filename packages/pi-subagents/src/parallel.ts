import { execFile } from "node:child_process";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { globProblem, hasWildcard, ownsPath } from "./glob";
import { ACCESS_LEVELS, type Ceiling } from "./profile";

export const DELEGATE_PARALLEL_TOOL = "delegate_parallel";

export const PARALLEL_PARTS = { min: 2, max: 4 } as const;

export const PARALLEL_LABELS = ["A", "B", "C", "D"] as const;

const MAX_OVERLAP_EXAMPLES = 5;

export interface ParallelPartInput {
	title: string;
	subagent_type?: string;
	task: string;
	owns: string[];
	model?: string;
}

export interface ParallelInput {
	goal: string;
	contract: string;
	parts: ParallelPartInput[];
}

/** One part as the user reviews it: who runs it, on which model, and which files it owns. */
export interface BreakdownPart {
	label: string;
	title: string;
	agent: string;
	task: string;
	/** `provider/id`; absent = the chat's own model. */
	model?: string;
	owns: string[];
	/** How many of the base snapshot's files it owns. */
	files: number;
	/** Its turn budget; absent = unlimited. */
	turns?: number;
}

export interface BreakdownOverlap {
	labels: [string, string];
	/** Up to five files (or globs) both parts own. */
	files: string[];
	count: number;
}

/** The request's subagent turn budget against what the parts may spend. */
export interface BreakdownBudget {
	turns: number;
	used: number;
	limit?: number;
	max?: number;
}

export interface ParallelBreakdown {
	goal: string;
	contract: string;
	parts: BreakdownPart[];
	overlaps: BreakdownOverlap[];
	budget: BreakdownBudget;
}

/** A part the user kept, with the globs it now owns; the parts not listed are removed. */
export interface BreakdownEdit {
	label: string;
	owns: string[];
}

/** The user's decision on a breakdown: the parts it approved (absent = all as proposed), a raise, or why not. */
export interface BreakdownResponse {
	decision: "approve" | "reject";
	parts?: BreakdownEdit[];
	reason?: string;
	raiseTo?: number;
}

export type BreakdownOutcome =
	| { kind: "response"; response: BreakdownResponse }
	| { kind: "deferred" }
	| { kind: "abandoned" };

/** The embedder's approval card; without one the session's `ctx.ui.confirm` asks. */
export type BreakdownApprover = (
	ctx: ExtensionContext,
	toolCallId: string,
	breakdown: ParallelBreakdown,
	signal: AbortSignal | undefined,
) => Promise<BreakdownOutcome>;

export const PARALLEL_PARAMETERS = Type.Object({
	goal: Type.String({
		description: "The whole change the parts add up to, in one or two sentences",
	}),
	contract: Type.String({
		description:
			"What every part must agree on, given to each part word for word: shared types, names, signatures, file layout, behaviour at the seams",
	}),
	parts: Type.Array(
		Type.Object({
			title: Type.String({ description: "A short name for the part" }),
			subagent_type: Type.Optional(
				Type.String({ description: 'An agent that changes files; default "worker"' }),
			),
			task: Type.String({ description: "The complete, self-contained task for this part" }),
			owns: Type.Array(Type.String(), {
				description:
					'Workspace-relative globs of the files this part alone may change ("src/api/**", "docs/api.md"); no two parts may own a file',
			}),
			model: Type.Optional(
				Type.String({ description: "Leave out to use your model; else an available model" }),
			),
		}),
		{ minItems: PARALLEL_PARTS.min, maxItems: PARALLEL_PARTS.max },
	),
});

export const PARALLEL_DESCRIPTION = `Split one change into ${PARALLEL_PARTS.min}–${PARALLEL_PARTS.max} parts that isolated workers implement at the same time, each in its own git worktree from one snapshot of your workspace. Use it only for work that divides into parts with disjoint files and a contract you can state up front; otherwise use Agent or do it yourself.
The user sees the breakdown first and approves, edits (removes a part or changes what it owns) or rejects it; nothing starts before approval, and this call returns the decision. Each part owns its globs: its edit and write tools are blocked outside them, so give every part all the files it must change, and no two parts the same file. Every part gets the goal and the contract word for word, then its own task; parts may ask you questions while they work.
The parts' changes reach your workspace only when they are applied in order (by the user unless your settings let you). Then you integrate them: wire them together, fix what the checks report, and finish the glue no single part could write.`;

/** Whether a top-level chat under this ceiling may split work into isolated parts. */
export function parallelAvailable(ceiling: Pick<Ceiling, "access" | "depth">): boolean {
	return (
		ceiling.depth > 0 && ACCESS_LEVELS.indexOf(ceiling.access) >= ACCESS_LEVELS.indexOf("isolated")
	);
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/** The input as the model sent it, or the problem with it. */
export function readParallelInput(value: unknown): ParallelInput | string {
	if (typeof value !== "object" || value === null) return "the call has no arguments";
	const { goal, contract, parts } = value as Record<string, unknown>;
	if (!text(goal)) return "goal is empty";
	if (!text(contract)) return "contract is empty: state what the parts must agree on";
	if (!Array.isArray(parts)) return "parts is missing";
	if (parts.length < PARALLEL_PARTS.min || parts.length > PARALLEL_PARTS.max)
		return `a breakdown has ${PARALLEL_PARTS.min}–${PARALLEL_PARTS.max} parts, not ${parts.length}`;
	const read: ParallelPartInput[] = [];
	for (const [index, raw] of parts.entries()) {
		const label = PARALLEL_LABELS[index] ?? String(index + 1);
		if (typeof raw !== "object" || raw === null) return `part ${label} is not an object`;
		const part = raw as Record<string, unknown>;
		if (!text(part.title)) return `part ${label} has no title`;
		if (!text(part.task)) return `part ${label} has no task`;
		const owns = Array.isArray(part.owns)
			? part.owns
					.filter((glob): glob is string => typeof glob === "string")
					.map((glob) => glob.trim())
			: [];
		if (owns.length === 0) return `part ${label} owns no files`;
		const problem = owns.map(globProblem).find((found) => found !== undefined);
		if (problem) return `part ${label}: ${problem}`;
		read.push({
			title: text(part.title),
			task: text(part.task),
			owns,
			...(text(part.subagent_type) ? { subagent_type: text(part.subagent_type) } : {}),
			...(text(part.model) ? { model: text(part.model) } : {}),
		});
	}
	return { goal: text(goal), contract: text(contract), parts: read };
}

/** Which parts the user kept, in order, with their edited globs; a problem when the edits do not fit. */
export function editedParts<T extends { label: string; owns: string[] }>(
	parts: readonly T[],
	edits: readonly BreakdownEdit[] | undefined,
): T[] | string {
	if (edits === undefined) return [...parts];
	const kept: T[] = [];
	let after = -1;
	for (const edit of edits) {
		const index = parts.findIndex((part) => part.label === edit.label);
		const part = parts[index];
		if (!part || index <= after)
			return `part "${edit.label}" is not in the breakdown, or is out of order`;
		after = index;
		const owns = edit.owns.map((glob) => glob.trim()).filter(Boolean);
		if (owns.length === 0) return `part ${part.label} owns no files`;
		const problem = owns.map(globProblem).find((found) => found !== undefined);
		if (problem) return `part ${part.label}: ${problem}`;
		kept.push({ ...part, owns });
	}
	if (kept.length < PARALLEL_PARTS.min)
		return `a breakdown needs at least ${PARALLEL_PARTS.min} parts; with fewer, use Agent`;
	return kept;
}

function sharedGlobs(a: readonly string[], b: readonly string[]): string[] {
	const shared = new Set<string>();
	for (const glob of a) {
		if (b.includes(glob)) shared.add(glob);
		if (!hasWildcard(glob) && ownsPath(b, glob)) shared.add(glob);
	}
	for (const glob of b) if (!hasWildcard(glob) && ownsPath(a, glob)) shared.add(glob);
	return [...shared];
}

/** Every pair of parts that would own one file of the base, or the same glob or literal path. */
export function findOverlaps(
	parts: readonly { label: string; owns: readonly string[] }[],
	files: readonly string[],
): BreakdownOverlap[] {
	const overlaps: BreakdownOverlap[] = [];
	for (let i = 0; i < parts.length; i++)
		for (let j = i + 1; j < parts.length; j++) {
			const a = parts[i];
			const b = parts[j];
			if (!a || !b) continue;
			const shared = new Set(sharedGlobs(a.owns, b.owns));
			for (const file of files)
				if (ownsPath(a.owns, file) && ownsPath(b.owns, file)) shared.add(file);
			if (shared.size === 0) continue;
			overlaps.push({
				labels: [a.label, b.label],
				files: [...shared].slice(0, MAX_OVERLAP_EXAMPLES),
				count: shared.size,
			});
		}
	return overlaps;
}

export function ownedCount(owns: readonly string[], files: readonly string[]): number {
	return files.reduce((count, file) => count + (ownsPath(owns, file) ? 1 : 0), 0);
}

/** The changed paths a part does not own (its bash is not fenced). */
export function outOfBounds(owns: readonly string[], paths: readonly string[]): string[] {
	return paths.filter((path) => !ownsPath(owns, path));
}

/** The workspace's tracked and untracked, not ignored, files: what a part's snapshot starts from. */
export function listBaseFiles(cwd: string): Promise<string[]> {
	return new Promise((resolve, reject) => {
		execFile(
			"git",
			["-C", cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
			{ maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
			(error, stdout, stderr) => {
				if (!error) return resolve([...new Set(stdout.split("\0").filter(Boolean))]);
				const reason = stderr.trim().split("\n")[0] || error.message.split("\n")[0] || "git failed";
				reject(
					new Error(
						`Refused: could not list the workspace's files to check that no two parts own one (${reason}). Do not retry now; use Agent or do the work yourself.`,
					),
				);
			},
		);
	});
}

export function budgetFormula(parts: readonly { turns?: number }[]): string {
	const turns = parts.map((part) => part.turns ?? 0);
	const total = turns.reduce((sum, value) => sum + value, 0);
	const same = turns.every((value) => value === turns[0]);
	return same ? `${turns.length} × ${turns[0] ?? 0} = ${total}` : `${turns.join(" + ")} = ${total}`;
}

function ownsText(owns: readonly string[]): string {
	return owns.map((glob) => `\`${glob}\``).join(", ");
}

/** A part's task: its place in the whole, the goal and the contract word for word, its files, its own task. */
export function partTask(
	breakdown: Pick<ParallelBreakdown, "goal" | "contract">,
	part: Pick<BreakdownPart, "label" | "title" | "task" | "owns">,
	others: readonly Pick<BreakdownPart, "label" | "title" | "owns">[],
): string {
	const siblings = others
		.filter((other) => other.label !== part.label)
		.map((other) => `- ${other.label} "${other.title}" owns ${ownsText(other.owns)}`)
		.join("\n");
	return `${part.title}

You implement part ${part.label} of a change split into parts that run at the same time, each in its own worktree from one snapshot. The parts are applied in order afterwards and your parent integrates them.

## Goal of the whole change

${breakdown.goal}

## Contract (every part gets it word for word; keep to it exactly)

${breakdown.contract}

## Your files

You own ${ownsText(part.owns)}. Edit and write only files these match; anything else belongs to another part or to your parent's integration, and your edit and write tools refuse it. Do not change other files through bash either. If you need a change outside your files, say exactly what in your report, or ask your parent.
The other parts:
${siblings}

## Your task

${part.task}`;
}

export function breakdownText(breakdown: ParallelBreakdown): string {
	const parts = breakdown.parts
		.map(
			(part) =>
				`${part.label}. ${part.title} — ${part.agent}${part.model ? ` on ${part.model}` : ""}, owns ${part.owns.join(", ")} (${part.files} files)`,
		)
		.join("\n");
	const budget = breakdown.budget;
	const limit = budget.limit !== undefined ? ` of ${budget.limit} turns (${budget.used} used)` : "";
	return `${breakdown.goal}\n\nContract:\n${breakdown.contract}\n\n${parts}\n\nBudget: ${budgetFormula(breakdown.parts)}${limit}.`;
}

/** The response the card sent, or undefined when it is not one. */
export function readBreakdownResponse(value: unknown): BreakdownResponse | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const { decision, parts, reason, raiseTo } = value as Record<string, unknown>;
	if (decision !== "approve" && decision !== "reject") return undefined;
	if (reason !== undefined && typeof reason !== "string") return undefined;
	if (
		raiseTo !== undefined &&
		(typeof raiseTo !== "number" || !Number.isInteger(raiseTo) || raiseTo < 1)
	)
		return undefined;
	if (parts !== undefined) {
		if (!Array.isArray(parts)) return undefined;
		const valid = parts.every(
			(part: unknown) =>
				typeof part === "object" &&
				part !== null &&
				typeof (part as BreakdownEdit).label === "string" &&
				Array.isArray((part as BreakdownEdit).owns) &&
				(part as BreakdownEdit).owns.every((glob) => typeof glob === "string"),
		);
		if (!valid) return undefined;
	}
	return value as BreakdownResponse;
}
