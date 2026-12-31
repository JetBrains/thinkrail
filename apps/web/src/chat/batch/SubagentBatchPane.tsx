import {
	RiGitMergeLine as Apply,
	RiArrowLeftRightLine as Between,
	RiCloseCircleLine as CheckFailed,
	RiCheckboxCircleLine as CheckPassed,
	RiScales3Line as Compare,
	RiDeleteBin6Line as Discard,
	RiAlertLine as Environment,
	RiEyeOffLine as Hidden,
	RiTrophyLine as Leader,
	RiFileTextLine as Notes,
	RiTimeLine as Queued,
	RiPlayLine as Rerun,
	RiEyeLine as Reveal,
	RiFileSearchLine as Review,
	RiLoader4Line as Running,
	RiFileList3Line as ScrollText,
	RiStopFill as Stop,
	RiTimerLine as Timeout,
} from "@remixicon/react";
import type {
	CheckRunResult,
	GitFileChange,
	SubagentBatch,
	SubagentBatchMember,
	SubagentIsolatedSummary,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { DiffStatBadge } from "@thinkrail/ui/diff-stat-badge";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import { IsolatedConflictDialog } from "../resources";
import {
	type CandidateState,
	canApply,
	candidateState,
	canReview,
	checksPassed,
	fileMatrix,
	firstLine,
	hasWorktree,
	isBatchLive,
	isCheckDone,
	leadingCandidate,
	likelyEnvironment,
	rankCandidates,
} from "./compareModel";

export type BatchAction = "reveal" | "apply" | "markers" | "discard" | "stop" | "checks" | "notes";

export interface SubagentBatchPaneProps {
	batch: SubagentBatch;
	pending: BatchAction | null;
	error: string | null;
	onReveal: () => void;
	onStop: () => void;
	onDiscard: () => void;
	/** Resolves with the batch after the attempt, so a conflict can open its dialog. */
	onApply: (label: string, mode: "apply" | "markers") => Promise<SubagentBatch | undefined>;
	onRunChecks: (label?: string) => void;
	onReviewNotes: () => void;
	onReview: (label: string) => void;
	onCompare: (from: string, to: string) => void;
	onOpenTranscript: (label: string) => void;
}

const COLUMNS: Record<number, string> = {
	1: "grid-cols-1",
	2: "grid-cols-2",
	3: "grid-cols-3",
	4: "grid-cols-4",
};

export function stateLabel(t: Translator, state: CandidateState): string {
	switch (state) {
		case "waiting":
			return t("chat.batch.state.waiting");
		case "preparing":
			return t("chat.batch.state.preparing");
		case "working":
			return t("chat.batch.state.working");
		case "finished":
			return t("chat.batch.state.finished");
		case "failed":
			return t("chat.batch.state.failed");
		case "stopped":
			return t("chat.batch.state.stopped");
		case "interrupted":
			return t("chat.batch.state.interrupted");
		case "refused":
			return t("chat.batch.state.refused");
	}
}

function batchStatus(t: Translator, batch: SubagentBatch): string {
	switch (batch.state) {
		case "preparing":
			return t("chat.batch.status.preparing");
		case "running":
			return t("chat.batch.status.running");
		case "settled":
			return t("chat.batch.status.settled");
		case "applied":
			return t("chat.batch.status.applied", { label: batch.winner ?? "" });
		case "discarded":
			return t("chat.batch.status.discarded");
	}
}

function formatDuration(t: Translator, ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return minutes > 0
		? t("chat.batch.minutes", { minutes, seconds })
		: t("chat.batch.seconds", { seconds });
}

function formatCost(cost: number): string {
	return `$${cost.toFixed(3)}`;
}

function checkStateLabel(t: Translator, check: CheckRunResult): string {
	switch (check.state) {
		case "queued":
			return t("chat.batch.check.queued");
		case "running":
			return t("chat.batch.check.running");
		case "passed":
			return t("chat.batch.check.passed");
		case "failed":
			return t("chat.batch.check.failed");
		case "timeout":
			return t("chat.batch.check.timeout");
		case "error":
			return t("chat.batch.check.error");
	}
}

function CheckGlyph({ check }: { check: CheckRunResult }) {
	const cls = "size-14 shrink-0";
	switch (check.state) {
		case "passed":
			return <CheckPassed aria-hidden className={cn(cls, "text-feedback-success")} />;
		case "failed":
		case "error":
			return <CheckFailed aria-hidden className={cn(cls, "text-feedback-error")} />;
		case "timeout":
			return <Timeout aria-hidden className={cn(cls, "text-feedback-warning")} />;
		case "running":
			return (
				<Running
					aria-hidden
					className={cn(cls, "animate-spin text-text-muted motion-reduce:animate-none")}
				/>
			);
		case "queued":
			return <Queued aria-hidden className={cn(cls, "text-text-subtle")} />;
	}
}

export function CheckRow({ check, environment }: { check: CheckRunResult; environment: boolean }) {
	const t = useT();
	const label = `${check.command}: ${checkStateLabel(t, check)}`;
	const row = (
		<span className="flex min-w-0 items-center gap-4">
			<CheckGlyph check={check} />
			<span className="min-w-0 truncate tr-code-text-small text-text-default">{check.command}</span>
			{environment ? (
				<Environment aria-hidden className="size-12 shrink-0 text-feedback-warning" />
			) : null}
		</span>
	);
	return (
		<li data-testid="batch-check" data-command={check.command} data-state={check.state}>
			{isCheckDone(check) ? (
				<Popover>
					<PopoverTrigger
						aria-label={label}
						className="flex w-full min-w-0 items-center rounded-sm px-2 text-left hover:bg-control-bg-hovered focus-visible:focus-ring"
					>
						{row}
					</PopoverTrigger>
					<PopoverContent
						align="start"
						data-testid="batch-check-output"
						className="flex w-480 flex-col gap-8 p-8"
					>
						<p className="text-text-default tr-text-metadata">
							{check.durationMs !== undefined
								? t("chat.batch.check.summary", {
										state: checkStateLabel(t, check),
										time: formatDuration(t, check.durationMs),
									})
								: checkStateLabel(t, check)}
						</p>
						{check.output ? (
							<pre className="max-h-320 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-default bg-control-bg px-8 py-6 tr-code-text-small">
								{check.truncated ? `…\n${check.output}` : check.output}
							</pre>
						) : (
							<p className="text-text-muted tr-text-metadata">{t("chat.batch.check.noOutput")}</p>
						)}
					</PopoverContent>
				</Popover>
			) : (
				<span className="flex min-w-0 px-2">
					{row}
					<span className="sr-only">{checkStateLabel(t, check)}</span>
				</span>
			)}
		</li>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex min-w-0 flex-col">
			<span className="text-text-subtle tr-text-metadata">{label}</span>
			<span className="truncate text-text-default tr-text-metadata tabular-nums">{value}</span>
		</div>
	);
}

function Column({
	batch,
	member,
	rank,
	leader,
	environment,
	pending,
	onApply,
	onReview,
	onCompare,
	onOpenTranscript,
	onRunChecks,
}: {
	batch: SubagentBatch;
	member: SubagentBatchMember;
	rank: number | undefined;
	leader: boolean;
	environment: ReadonlySet<string>;
	pending: BatchAction | null;
	onApply: () => void;
	onReview: () => void;
	onCompare: (other: string) => void;
	onOpenTranscript: () => void;
	onRunChecks: () => void;
}) {
	const t = useT();
	const state = candidateState(member);
	const isolated = member.isolated;
	const others = batch.members.filter((other) => other.label !== member.label && canReview(other));
	const decided = batch.state === "applied" || batch.state === "discarded";
	return (
		<article
			data-testid="batch-column"
			data-label={member.label}
			data-state={state}
			data-leader={leader || undefined}
			data-applied={member.applied || undefined}
			aria-label={t("chat.batch.candidateName", { label: member.label })}
			className={cn(
				"flex min-w-192 flex-col gap-8 rounded-md border bg-container-elevated-bg p-12",
				member.applied ? "border-primary" : "border-border-default",
			)}
		>
			<header className="flex min-w-0 items-center gap-8">
				<span className="tr-title-section text-text-default">{member.label}</span>
				{rank !== undefined ? (
					<span data-testid="batch-rank" className="shrink-0 text-text-subtle tr-text-metadata">
						{t("chat.batch.rank", { rank })}
					</span>
				) : null}
				{leader ? (
					<span
						data-testid="batch-leader"
						className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border-default px-4 text-text-muted tr-text-metadata"
					>
						<Leader aria-hidden className="size-12" />
						{t("chat.batch.leader")}
					</span>
				) : null}
				{member.applied ? (
					<span className="shrink-0 text-primary tr-text-metadata">{t("chat.batch.applied")}</span>
				) : isolated?.state === "discarded" ? (
					<span className="shrink-0 text-text-subtle tr-text-metadata">
						{t("resources.isolated.state.discarded")}
					</span>
				) : null}
				<span className="flex-1" />
				<span
					data-testid="batch-candidate-state"
					className={cn(
						"shrink-0 tr-text-metadata",
						state === "working" || state === "preparing" ? "text-primary" : "text-text-muted",
					)}
				>
					{stateLabel(t, state)}
				</span>
			</header>
			<p
				data-testid="batch-model"
				className="flex min-w-0 items-center gap-4 text-text-muted tr-text-metadata"
			>
				{batch.blind ? (
					<>
						<Hidden aria-hidden className="size-12 shrink-0" />
						{t("chat.batch.modelHidden")}
					</>
				) : (
					<span className="truncate tr-code-text-small" title={member.model}>
						{member.model ?? t("chat.batch.modelDefault")}
					</span>
				)}
			</p>
			{state === "preparing" ? (
				<p className="text-text-muted tr-text-metadata">{t("chat.batch.preparingHint")}</p>
			) : null}
			{member.error ? (
				<p className="break-words text-feedback-error tr-text-metadata">{member.error}</p>
			) : null}
			<div className="grid grid-cols-2 gap-x-8 gap-y-4">
				<div className="col-span-2 flex min-w-0 flex-col">
					<span className="text-text-subtle tr-text-metadata">{t("chat.batch.files")}</span>
					{isolated?.files ? (
						<span className="flex items-center gap-4 tr-text-metadata">
							<span className="text-text-default">
								{t("chat.batch.fileCount", { count: isolated.files })}
							</span>
							<DiffStatBadge added={isolated.added ?? 0} removed={isolated.removed ?? 0} />
						</span>
					) : (
						<span className="text-text-muted tr-text-metadata">
							{isolated?.headTree ? t("chat.batch.noChanges") : "—"}
						</span>
					)}
				</div>
				<Stat
					label={t("chat.batch.cost")}
					value={member.usage ? formatCost(member.usage.cost) : "—"}
				/>
				<Stat
					label={t("chat.batch.time")}
					value={member.durationMs !== undefined ? formatDuration(t, member.durationMs) : "—"}
				/>
				<Stat
					label={t("chat.batch.turns")}
					value={member.usage ? String(member.usage.turns) : "—"}
				/>
				<Stat
					label={t("chat.batch.checksPassed")}
					value={
						member.checks.length > 0
							? t("chat.batch.checksScore", {
									passed: checksPassed(member),
									total: member.checks.length,
								})
							: "—"
					}
				/>
			</div>
			{member.checks.length > 0 ? (
				<ul data-testid="batch-checks" className="flex min-w-0 flex-col gap-2">
					{member.checks.map((check) => (
						<CheckRow
							key={check.command}
							check={check}
							environment={environment.has(check.command)}
						/>
					))}
				</ul>
			) : null}
			{member.notes ? (
				<div
					data-testid="batch-notes"
					data-state={member.notes.state}
					className="flex flex-col gap-2"
				>
					<span className="flex items-center gap-4 text-text-subtle tr-text-metadata">
						<Notes aria-hidden className="size-12" />
						{t("chat.batch.notes")}
					</span>
					<p className="whitespace-pre-wrap break-words text-text-default tr-text-metadata">
						{member.notes.state === "running"
							? t("chat.batch.notesRunning")
							: member.notes.state === "failed"
								? t("chat.batch.notesFailed")
								: member.notes.text}
					</p>
				</div>
			) : null}
			<span className="flex-1" />
			<div className="flex flex-wrap items-center gap-4">
				{canReview(member) && (isolated?.files ?? 0) > 0 ? (
					<Button
						variant="ghost"
						size="s"
						iconLeft={Review}
						data-testid="batch-review"
						onClick={onReview}
					>
						{t("chat.batch.review")}
					</Button>
				) : null}
				{canReview(member) && others.length > 0 ? (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="ghost" size="s" iconLeft={Between} data-testid="batch-compare">
								{t("chat.batch.compareWith")}
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start">
							{others.map((other) => (
								<DropdownMenuItem
									key={other.label}
									data-testid="batch-compare-option"
									data-label={other.label}
									onSelect={() => onCompare(other.label)}
								>
									{t("chat.batch.compareOption", { from: other.label, to: member.label })}
								</DropdownMenuItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}
				{member.childSessionId ? (
					<IconButton
						variant="ghost"
						size="s"
						icon={ScrollText}
						label={t("chat.batch.transcript")}
						data-testid="batch-transcript"
						onClick={onOpenTranscript}
					/>
				) : null}
				{batch.checks.length > 0 && hasWorktree(member) && !decided ? (
					<IconButton
						variant="ghost"
						size="s"
						icon={Rerun}
						label={t("chat.batch.rerunChecks")}
						data-testid="batch-rerun-checks"
						disabled={member.checks.some((check) => !isCheckDone(check))}
						onClick={onRunChecks}
					/>
				) : null}
			</div>
			{canApply(batch, member) ? (
				<Button
					variant={leader ? "primary" : "outline"}
					size="m"
					iconLeft={Apply}
					loading={pending === "apply" || pending === "markers"}
					disabled={pending !== null}
					data-testid="batch-apply"
					onClick={onApply}
				>
					{isolated?.state === "conflict"
						? t("chat.batch.resolve", { label: member.label })
						: t("chat.batch.apply", { label: member.label })}
				</Button>
			) : null}
		</article>
	);
}

function changeCell(t: Translator, change: GitFileChange | undefined): string {
	if (!change) return "";
	if (change.status === "added") return t("chat.batch.matrix.added", { added: change.added ?? 0 });
	if (change.status === "deleted") return t("chat.batch.matrix.deleted");
	return change.added === undefined
		? t("chat.batch.matrix.binary")
		: t("chat.batch.matrix.modified", { added: change.added, removed: change.removed ?? 0 });
}

function FileMatrix({ batch }: { batch: SubagentBatch }) {
	const t = useT();
	const rows = fileMatrix(batch);
	if (rows.length === 0) return null;
	return (
		<section
			aria-label={t("chat.batch.matrix.title")}
			className="flex min-w-0 shrink-0 flex-col gap-4"
		>
			<h3 className="tr-title-compact text-text-default">{t("chat.batch.matrix.title")}</h3>
			<div className="min-w-0 overflow-x-auto rounded-md border border-border-default">
				<table data-testid="batch-file-matrix" className="w-full border-collapse tr-text-metadata">
					<thead>
						<tr className="border-border-default border-b text-text-subtle">
							<th scope="col" className="px-8 py-4 text-left">
								{t("chat.batch.matrix.file")}
							</th>
							{batch.members.map((member) => (
								<th key={member.label} scope="col" className="w-96 px-8 py-4 text-left">
									{member.label}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr
								key={row.path}
								data-testid="batch-file-row"
								data-path={row.path}
								data-count={row.count}
								className="border-border-muted border-b last:border-b-0"
							>
								<th
									scope="row"
									className="max-w-0 truncate px-8 py-4 text-left tr-code-text-small text-text-default"
									title={row.path}
								>
									{row.path}
								</th>
								{batch.members.map((member) => {
									const change = row.changes[member.label];
									return (
										<td
											key={member.label}
											data-label={member.label}
											data-status={change?.status}
											className={cn(
												"whitespace-nowrap px-8 py-4 tabular-nums",
												change ? "text-text-default" : "text-text-subtle",
											)}
										>
											{change ? changeCell(t, change) : "·"}
										</td>
									);
								})}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}

export function DiscardBatchDialog({
	open,
	onOpenChange,
	onConfirm,
	description,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
	description?: string;
}) {
	const t = useT();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent size="xs" role="alertdialog" hideClose data-testid="batch-discard-dialog">
				<DialogHeader>
					<DialogTitle>{t("chat.batch.discardTitle")}</DialogTitle>
					<DialogDescription>{description ?? t("chat.batch.discardDescription")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						data-testid="batch-discard-confirm"
						onClick={() => {
							onOpenChange(false);
							onConfirm();
						}}
					>
						{t("chat.batch.discard")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function SubagentBatchPane({
	batch,
	pending,
	error,
	onReveal,
	onStop,
	onDiscard,
	onApply,
	onRunChecks,
	onReviewNotes,
	onReview,
	onCompare,
	onOpenTranscript,
}: SubagentBatchPaneProps) {
	const t = useT();
	const [conflict, setConflict] = useState<{
		label: string;
		summary: SubagentIsolatedSummary;
	} | null>(null);
	const [discardOpen, setDiscardOpen] = useState(false);
	const live = isBatchLive(batch);
	const decided = batch.state === "applied" || batch.state === "discarded";
	const leader = leadingCandidate(batch);
	const environment = likelyEnvironment(batch);
	const ranked = live || decided ? [] : rankCandidates(batch);
	const notable = batch.members.filter(hasWorktree);
	const conflictOf = (member: SubagentBatchMember | undefined) =>
		member?.isolated?.state === "conflict"
			? { label: member.label, summary: member.isolated }
			: null;
	const apply = (label: string, mode: "apply" | "markers") => {
		void onApply(label, mode).then((next) => {
			setConflict(conflictOf(next?.members.find((candidate) => candidate.label === label)));
		});
	};
	const applyOrResolve = (member: SubagentBatchMember) => {
		const open = conflictOf(member);
		if (open) setConflict(open);
		else apply(member.label, "apply");
	};

	return (
		<section
			aria-label={t("chat.batch.title", { count: batch.members.length })}
			data-testid="batch-pane"
			data-state={batch.state}
			data-blind={batch.blind || undefined}
			className="flex min-h-0 min-w-0 flex-1 flex-col gap-12 overflow-y-auto"
		>
			<header className="flex min-w-0 shrink-0 flex-col gap-4">
				<div className="flex min-w-0 flex-wrap items-center gap-8">
					<Compare aria-hidden className="size-16 shrink-0 text-text-muted" />
					<h2 className="shrink-0 tr-title-dialog text-text-default">
						{t("chat.batch.title", { count: batch.members.length })}
					</h2>
					<span
						data-testid="batch-blind"
						className="inline-flex shrink-0 items-center gap-4 rounded-full border border-border-default px-6 text-text-muted tr-text-metadata"
					>
						{batch.blind ? (
							<Hidden aria-hidden className="size-12" />
						) : (
							<Reveal aria-hidden className="size-12" />
						)}
						{batch.blind ? t("chat.batch.blind") : t("chat.batch.revealed")}
					</span>
					<span className="flex-1" />
					<span className="flex shrink-0 flex-wrap items-center gap-4">
						{batch.blind && !decided ? (
							<Button
								variant="outline"
								size="m"
								iconLeft={Reveal}
								loading={pending === "reveal"}
								disabled={pending !== null}
								data-testid="batch-reveal"
								onClick={onReveal}
							>
								{t("chat.batch.reveal")}
							</Button>
						) : null}
						{!decided && !live && notable.length > 0 ? (
							<Button
								variant="ghost"
								size="m"
								iconLeft={Notes}
								loading={pending === "notes"}
								disabled={
									pending !== null || notable.every((member) => member.notes?.state === "running")
								}
								data-testid="batch-notes-start"
								onClick={onReviewNotes}
							>
								{t("chat.batch.reviewNotes")}
							</Button>
						) : null}
						{!decided && !live && batch.checks.length > 0 && notable.length > 0 ? (
							<Button
								variant="ghost"
								size="m"
								iconLeft={Rerun}
								loading={pending === "checks"}
								disabled={pending !== null}
								data-testid="batch-run-checks"
								onClick={() => onRunChecks()}
							>
								{t("chat.batch.runChecks")}
							</Button>
						) : null}
						{live ? (
							<Button
								variant="outline"
								tone="danger"
								size="m"
								iconLeft={Stop}
								loading={pending === "stop"}
								disabled={pending !== null}
								data-testid="batch-stop"
								onClick={onStop}
							>
								{t("chat.batch.stop")}
							</Button>
						) : null}
						{!decided && !live ? (
							<Button
								variant="ghost"
								size="m"
								iconLeft={Discard}
								loading={pending === "discard"}
								disabled={pending !== null}
								data-testid="batch-discard"
								onClick={() => setDiscardOpen(true)}
							>
								{t("chat.batch.discardBatch")}
							</Button>
						) : null}
					</span>
				</div>
				<p
					data-testid="batch-task"
					className="min-w-0 truncate text-text-default tr-text-ui"
					title={batch.task}
				>
					{firstLine(batch.task)}
				</p>
				<p data-testid="batch-status" className="text-text-muted tr-text-metadata">
					{batchStatus(t, batch)}
					{ranked.length > 0 ? ` ${t("chat.batch.ranking")}` : ""}
				</p>
				{environment.size > 0 ? (
					<p
						data-testid="batch-environment"
						className="flex min-w-0 items-center gap-4 text-feedback-warning tr-text-metadata"
					>
						<Environment aria-hidden className="size-14 shrink-0" />
						{t("chat.batch.environment", { checks: [...environment].join(", ") })}
					</p>
				) : null}
				{error ? (
					<p role="alert" className="break-words text-feedback-error tr-text-metadata">
						{error}
					</p>
				) : null}
			</header>
			<div className="min-w-0 shrink-0 overflow-x-auto">
				<div className={cn("grid gap-8", COLUMNS[batch.members.length] ?? "grid-cols-4")}>
					{batch.members.map((member) => (
						<Column
							key={member.label}
							batch={batch}
							member={member}
							rank={ranked.includes(member.label) ? ranked.indexOf(member.label) + 1 : undefined}
							leader={member.label === leader}
							environment={environment}
							pending={pending}
							onApply={() => applyOrResolve(member)}
							onReview={() => onReview(member.label)}
							onCompare={(other) => onCompare(other, member.label)}
							onOpenTranscript={() => onOpenTranscript(member.label)}
							onRunChecks={() => onRunChecks(member.label)}
						/>
					))}
				</div>
			</div>
			<FileMatrix batch={batch} />
			{conflict ? (
				<IsolatedConflictDialog
					summary={conflict.summary}
					open
					busy={pending !== null}
					onOpenChange={(open) => setConflict(open ? conflict : null)}
					onMarkers={() => apply(conflict.label, "markers")}
				/>
			) : null}
			<DiscardBatchDialog open={discardOpen} onOpenChange={setDiscardOpen} onConfirm={onDiscard} />
		</section>
	);
}
