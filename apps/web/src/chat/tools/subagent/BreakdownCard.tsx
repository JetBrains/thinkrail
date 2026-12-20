import {
	RiCheckLine as Approve,
	RiPencilLine as Edit,
	RiGitMergeLine as Integration,
	RiErrorWarningLine as Overlap,
	RiStackLine as Parts,
	RiArrowUpLine as Raise,
	RiCloseLine as Reject,
	RiDeleteBin6Line as Remove,
} from "@remixicon/react";
import type { BreakdownResponse, ParallelBreakdown } from "@thinkrail/contracts";
import { resultText, type ToolRenderProps } from "@thinkrail/extension-api/web";
import { type Translator, useT } from "@thinkrail/locales/react";
import { AttentionLine } from "@thinkrail/ui/attention-line";
import { Button } from "@thinkrail/ui/button";
import { Input, textareaClass } from "@thinkrail/ui/input";
import { cn } from "@thinkrail/ui/utils";
import { useEffect, useState } from "react";
import { useChatActions } from "../../ChatActions";
import {
	breakdownEdits,
	budgetFormula,
	globLines,
	overBudget,
	type ProposedPart,
	proposalArgs,
	raiseTarget,
	readDecision,
	readProposal,
} from "./breakdownModel";

const CHECK_DELAY_MS = 300;

function decisionLine(t: Translator, decision: BreakdownResponse, parts: number): string {
	if (decision.decision === "reject")
		return decision.reason
			? t("tools.parallel.rejectedBecause", { reason: decision.reason })
			: t("tools.parallel.rejected");
	return t("tools.parallel.approved", { count: decision.parts?.length ?? parts });
}

function BudgetLine({ breakdown }: { breakdown: ParallelBreakdown }) {
	const t = useT();
	const { budget } = breakdown;
	const formula = budgetFormula(breakdown.parts.map((part) => part.turns));
	const over = overBudget(budget);
	const text =
		budget.limit === undefined
			? t("tools.parallel.budget.unlimited", { formula })
			: over
				? t("tools.parallel.budget.over", { formula, limit: budget.limit })
				: t("tools.parallel.budget.within", { formula, limit: budget.limit });
	return (
		<p
			data-testid="breakdown-budget"
			data-over={over || undefined}
			className={cn(
				"tabular-nums tr-text-metadata",
				over ? "text-feedback-warning" : "text-text-muted",
			)}
		>
			{text}
			{budget.used > 0 ? ` ${t("tools.parallel.budget.used", { used: budget.used })}` : ""}
		</p>
	);
}

function PartRow({
	part,
	evaluated,
	editing,
	globs,
	onGlobs,
	onRemove,
	removable,
}: {
	part: ProposedPart;
	evaluated: ParallelBreakdown["parts"][number] | undefined;
	editing: boolean;
	globs: string;
	onGlobs: (value: string) => void;
	onRemove: () => void;
	removable: boolean;
}) {
	const t = useT();
	const model = evaluated?.model ?? part.model;
	return (
		<li
			data-testid="breakdown-part"
			data-label={part.label}
			className="flex min-w-0 flex-col gap-4 border-border-muted border-t pt-8 first:border-t-0 first:pt-0"
		>
			<div className="flex min-w-0 items-center gap-8">
				<span className="shrink-0 rounded-sm border border-border-default px-4 tr-text-metadata text-text-default">
					{part.label}
				</span>
				<span className="min-w-0 truncate text-text-default tr-text-ui">{part.title}</span>
				<span className="flex-1" />
				{editing && removable ? (
					<Button
						variant="ghost"
						size="s"
						iconLeft={Remove}
						data-testid="breakdown-remove"
						onClick={onRemove}
					>
						{t("tools.parallel.remove")}
					</Button>
				) : null}
			</div>
			<p className="min-w-0 truncate text-text-muted tr-text-metadata" title={model}>
				{t("tools.parallel.runs", {
					agent: evaluated?.agent ?? part.agent,
					model: model ?? t("tools.parallel.chatModel"),
				})}
				{evaluated?.turns !== undefined
					? ` · ${t("tools.parallel.turns", { count: evaluated.turns })}`
					: ""}
			</p>
			{editing ? (
				<textarea
					data-testid="breakdown-globs"
					aria-label={t("tools.parallel.globsLabel", { label: part.label })}
					value={globs}
					rows={Math.max(2, globs.split("\n").length)}
					onChange={(event) => onGlobs(event.target.value)}
					className={textareaClass("tr-code-text-small")}
				/>
			) : (
				<ul className="flex min-w-0 flex-wrap gap-4">
					{(evaluated?.owns ?? part.owns).map((glob) => (
						<li
							key={glob}
							data-testid="breakdown-glob"
							className="max-w-full truncate rounded-sm bg-control-bg px-4 tr-code-text-small text-text-default"
						>
							{glob}
						</li>
					))}
				</ul>
			)}
			{evaluated ? (
				<p className="text-text-subtle tr-text-metadata">
					{t("tools.parallel.files", { count: evaluated.files })}
				</p>
			) : null}
			<p className="line-clamp-3 whitespace-pre-wrap break-words text-text-muted tr-text-metadata">
				{part.task}
			</p>
		</li>
	);
}

export function BreakdownCard({
	toolCallId,
	args,
	result,
	status,
	streaming,
	interaction,
}: ToolRenderProps) {
	const t = useT();
	const actions = useChatActions();
	const proposal = readProposal(args);
	const state = interaction?.state;
	const decision = readDecision(state?.response);
	const open =
		!streaming && !decision && state?.superseded !== true && state?.ended !== true && !!interaction;
	const [editing, setEditing] = useState(false);
	const [globs, setGlobs] = useState<Record<string, string>>({});
	const [removed, setRemoved] = useState<string[]>([]);
	const [rejecting, setRejecting] = useState(false);
	const [reason, setReason] = useState("");
	const [checked, setChecked] = useState<{ key: string; breakdown: ParallelBreakdown } | null>(
		null,
	);
	const [problem, setProblem] = useState<{ key: string; text: string } | null>(null);
	const [sending, setSending] = useState(false);
	const edits = breakdownEdits(proposal.parts, globs, removed);
	const key = JSON.stringify(edits ?? null);
	const check = actions?.checkBreakdown;
	const request = open ? proposalArgs(proposal) : undefined;
	const argsKey = JSON.stringify(request ?? null);

	useEffect(() => {
		if (!check || argsKey === "null") return;
		let active = true;
		const parsed = JSON.parse(argsKey) as Parameters<typeof check>[0];
		const wanted = JSON.parse(key) as Parameters<typeof check>[1] | null;
		const timer = setTimeout(() => {
			check(parsed, wanted ?? undefined).then(
				(breakdown) => {
					if (!active) return;
					setChecked({ key, breakdown });
					setProblem(null);
				},
				(error: unknown) => {
					if (active)
						setProblem({ key, text: error instanceof Error ? error.message : String(error) });
				},
			);
		}, CHECK_DELAY_MS);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [check, argsKey, key]);

	const breakdown = checked?.key === key ? checked.breakdown : undefined;
	const failure = problem?.key === key ? problem.text : undefined;
	const accepting = open && state?.accepting === true;
	const overlaps = breakdown?.overlaps ?? [];
	const raiseTo = breakdown ? raiseTarget(breakdown.budget) : undefined;
	const ready = accepting && !!breakdown && overlaps.length === 0 && !failure && !sending;
	const kept = proposal.parts.filter((part) => !removed.includes(part.label));

	const send = (response: BreakdownResponse) => {
		if (!interaction) return;
		setSending(true);
		void interaction.respond(response).finally(() => setSending(false));
	};
	const approve = (raise?: number) =>
		send({
			decision: "approve",
			...(edits ? { parts: edits } : {}),
			...(raise !== undefined ? { raiseTo: raise } : {}),
		});
	const failed = status === "error" || (state?.ended === true && !decision);

	return (
		<section
			data-testid="breakdown-card"
			data-tool-call-id={toolCallId}
			data-state={
				decision?.decision ??
				(failed ? "refused" : state?.superseded ? "superseded" : open ? "open" : "pending")
			}
			aria-label={t("tools.parallel.cardLabel")}
			className="flex min-w-0 flex-col gap-8 rounded-md border border-border-default bg-container-elevated-bg p-12"
		>
			<header className="flex min-w-0 items-center gap-8">
				<Parts aria-hidden className="size-16 shrink-0 text-text-muted" />
				<h3 className="min-w-0 truncate tr-title-compact text-text-default">
					{t("tools.parallel.title", { count: kept.length })}
				</h3>
			</header>
			{proposal.goal ? (
				<p data-testid="breakdown-goal" className="text-text-default tr-text-ui">
					{proposal.goal}
				</p>
			) : null}
			{proposal.contract ? (
				<div className="flex min-w-0 flex-col gap-2">
					<span className="text-text-subtle tr-text-metadata">{t("tools.parallel.contract")}</span>
					<pre
						data-testid="breakdown-contract"
						className="max-h-160 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-default bg-control-bg px-8 py-6 tr-code-text-small"
					>
						{proposal.contract}
					</pre>
				</div>
			) : null}
			<ul className="flex min-w-0 flex-col gap-8">
				{kept.map((part) => (
					<PartRow
						key={part.label}
						part={part}
						evaluated={breakdown?.parts.find((candidate) => candidate.label === part.label)}
						editing={editing && open}
						globs={globs[part.label] ?? globLines(part.owns)}
						onGlobs={(value) => setGlobs({ ...globs, [part.label]: value })}
						onRemove={() => setRemoved([...removed, part.label])}
						removable={kept.length > 2}
					/>
				))}
			</ul>
			{open && overlaps.length > 0 ? (
				<ul role="alert" className="flex min-w-0 flex-col gap-2">
					{overlaps.map((overlap) => (
						<li
							key={overlap.labels.join("")}
							data-testid="breakdown-overlap"
							className="flex min-w-0 items-start gap-4 text-feedback-error tr-text-metadata"
						>
							<Overlap aria-hidden className="mt-2 size-12 shrink-0" />
							<span className="min-w-0 break-words">
								{t("tools.parallel.overlap", {
									first: overlap.labels[0],
									second: overlap.labels[1],
									files: overlap.files.join(", "),
								})}
								{overlap.count > overlap.files.length
									? ` ${t("tools.parallel.overlapMore", { count: overlap.count - overlap.files.length })}`
									: ""}
							</span>
						</li>
					))}
				</ul>
			) : null}
			{open && failure ? (
				<p
					role="alert"
					data-testid="breakdown-problem"
					className="text-feedback-error tr-text-metadata"
				>
					{failure}
				</p>
			) : null}
			{open && breakdown ? <BudgetLine breakdown={breakdown} /> : null}
			{decision ? (
				<div className="flex min-w-0 flex-wrap items-center gap-8">
					<p data-testid="breakdown-decision" className="min-w-0 text-text-muted tr-text-metadata">
						{decisionLine(t, decision, proposal.parts.length)}
					</p>
					<span className="flex-1" />
					{decision.decision === "approve" && actions?.openParallelBatch ? (
						<Button
							variant="outline"
							size="m"
							iconLeft={Integration}
							data-testid="breakdown-open"
							onClick={() => actions.openParallelBatch?.(toolCallId)}
						>
							{t("tools.parallel.open")}
						</Button>
					) : null}
				</div>
			) : state?.superseded ? (
				<p className="text-text-muted tr-text-metadata">{t("tools.parallel.superseded")}</p>
			) : failed ? (
				<p data-testid="breakdown-refused" className="break-words text-text-muted tr-text-metadata">
					{resultText(result) || t("tools.parallel.notStarted")}
				</p>
			) : null}
			{open ? (
				<div className="flex min-w-0 flex-col gap-8 border-border-muted border-t pt-8">
					{accepting ? <AttentionLine live={false} /> : null}
					{rejecting ? (
						<div className="flex min-w-0 items-center gap-8">
							<Input
								size="m"
								data-testid="breakdown-reason"
								aria-label={t("tools.parallel.reasonLabel")}
								placeholder={t("tools.parallel.reasonPlaceholder")}
								value={reason}
								onChange={(event) => setReason(event.target.value)}
							/>
							<Button
								variant="outline"
								size="m"
								data-testid="breakdown-reject-send"
								disabled={!accepting || sending}
								onClick={() =>
									send({ decision: "reject", ...(reason.trim() ? { reason: reason.trim() } : {}) })
								}
							>
								{t("tools.parallel.rejectSend")}
							</Button>
							<Button variant="ghost" size="m" onClick={() => setRejecting(false)}>
								{t("common.cancel")}
							</Button>
						</div>
					) : (
						<div className="flex min-w-0 flex-wrap items-center gap-8">
							<Button
								variant="primary"
								size="m"
								iconLeft={Approve}
								data-testid="breakdown-approve"
								loading={sending}
								disabled={!ready}
								onClick={() => approve()}
							>
								{t("tools.parallel.approve")}
							</Button>
							{raiseTo !== undefined ? (
								<Button
									variant="outline"
									size="m"
									iconLeft={Raise}
									data-testid="breakdown-approve-raise"
									disabled={!ready}
									onClick={() => approve(raiseTo)}
								>
									{t("tools.parallel.approveRaise", { turns: raiseTo })}
								</Button>
							) : null}
							<Button
								variant="ghost"
								size="m"
								iconLeft={Edit}
								data-testid="breakdown-edit"
								aria-pressed={editing}
								disabled={sending}
								onClick={() => setEditing(!editing)}
							>
								{editing ? t("tools.parallel.doneEditing") : t("tools.parallel.edit")}
							</Button>
							<span className="flex-1" />
							<Button
								variant="ghost"
								tone="danger"
								size="m"
								iconLeft={Reject}
								data-testid="breakdown-reject"
								disabled={!accepting || sending}
								onClick={() => setRejecting(true)}
							>
								{t("tools.parallel.reject")}
							</Button>
						</div>
					)}
				</div>
			) : null}
		</section>
	);
}

export function breakdownSummary(props: ToolRenderProps, t: Translator): string {
	const proposal = readProposal(props.args);
	return t("tools.parallel.summary", {
		count: proposal.parts.length,
		titles: proposal.parts.map((part) => part.title).join(" · "),
	});
}
