import {
	RiGitMergeLine as Apply,
	RiDeleteBin6Line as Discard,
	RiFileSearchLine as Review,
	RiArrowGoBackLine as Undo,
	RiGitBranchLine as Worktree,
} from "@remixicon/react";
import type { SubagentIsolatedSummary } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { DiffStatBadge } from "@thinkrail/ui/diff-stat-badge";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";

export type IsolatedApplyMode = "apply" | "markers" | "undo";
export type IsolatedPending = IsolatedApplyMode | "discard";

export function isolatedStateLabel(
	t: Translator,
	summary: SubagentIsolatedSummary,
	live: boolean,
): string {
	if (summary.state === "preparing") return t("resources.isolated.state.preparing");
	if (live || summary.state === "working") return t("resources.isolated.state.working");
	switch (summary.state) {
		case "ready":
			return summary.files === 0
				? t("resources.isolated.state.noChanges")
				: t("resources.isolated.state.ready");
		case "conflict":
			return t("resources.isolated.state.conflict", { count: summary.conflicts?.length ?? 0 });
		case "applied":
			return summary.appliedBy === "agent"
				? t("resources.isolated.state.appliedByAgent")
				: t("resources.isolated.state.applied");
		case "discarded":
			return t("resources.isolated.state.discarded");
		case "interrupted":
			return t("resources.isolated.state.interrupted");
		case "lost":
			return t("resources.isolated.state.lost");
	}
}

export function isolatedStatsLabel(t: Translator, summary: SubagentIsolatedSummary): string | null {
	if (summary.files === undefined || summary.files === 0) return null;
	return t("resources.isolated.stats", {
		count: summary.files,
		added: summary.added ?? 0,
		removed: summary.removed ?? 0,
	});
}

export function isolatedAccessible(
	t: Translator,
	summary: SubagentIsolatedSummary,
	live: boolean,
): string {
	const stats = isolatedStatsLabel(t, summary);
	const state = isolatedStateLabel(t, summary, live);
	return t("resources.isolated.accessible", { state: stats ? `${stats}, ${state}` : state });
}

export function IsolatedRowBadge({
	summary,
	live,
}: {
	summary: SubagentIsolatedSummary;
	live: boolean;
}) {
	const t = useT();
	const stats = isolatedStatsLabel(t, summary);
	const attention = !live && summary.state === "conflict";
	return (
		<span
			aria-hidden
			data-testid="resource-isolated"
			data-isolated-state={summary.state}
			className={cn(
				"flex min-w-0 max-w-[65%] shrink-0 items-center gap-4 overflow-hidden tr-text-metadata tabular-nums",
				attention ? "text-feedback-warning" : "text-text-subtle",
			)}
		>
			<Worktree className="size-12 shrink-0" />
			{stats ? <span className="shrink-0 whitespace-nowrap">{stats}</span> : null}
			<span className="min-w-0 truncate">· {isolatedStateLabel(t, summary, live)}</span>
		</span>
	);
}

export interface IsolatedChangesProps {
	summary: SubagentIsolatedSummary;
	live: boolean;
	authoritative?: boolean;
	pending?: IsolatedPending | undefined;
	error?: string | undefined;
	variant: "header" | "card";
	onReview?: (() => void) | undefined;
	/** Resolves with the run's new state, so a conflict can open its dialog. */
	onApply: (mode: IsolatedApplyMode) => Promise<SubagentIsolatedSummary | undefined>;
	onDiscard: () => Promise<void>;
}

interface IsolatedConflictActions {
	busy: boolean;
	onOpenChange: (open: boolean) => void;
	onMarkers: () => void;
	/** Absent: no Discard changes (a best-of candidate is discarded with its batch). */
	onDiscard?: (() => void) | undefined;
}

interface IsolatedConflictDialogProps extends IsolatedConflictActions {
	summary: SubagentIsolatedSummary;
	open: boolean;
}

export function IsolatedConflictBody({
	summary,
	busy,
	onOpenChange,
	onMarkers,
	onDiscard,
}: IsolatedConflictActions & { summary: SubagentIsolatedSummary }) {
	const t = useT();
	const unmarkable = new Set(summary.unmarkable);
	return (
		<>
			<ul
				data-testid="isolated-conflict-files"
				className="flex max-h-[40vh] flex-col gap-2 overflow-auto tr-code-text-small text-text-default"
			>
				{(summary.conflicts ?? []).map((file) =>
					unmarkable.has(file) ? (
						<li key={file} className="truncate" title={file} data-unmarkable>
							{file}
							<span className="text-text-muted"> · {t("resources.isolated.noMarkers")}</span>
						</li>
					) : (
						<li key={file} className="truncate" title={file}>
							{file}
						</li>
					),
				)}
			</ul>
			{unmarkable.size > 0 ? (
				<p data-testid="isolated-conflict-unmarkable" className="text-text-muted tr-text-metadata">
					{t("resources.isolated.conflictUnmarkable", { count: unmarkable.size })}
				</p>
			) : null}
			<DialogFooter>
				<Button variant="outline" onClick={() => onOpenChange(false)}>
					{t("resources.isolated.conflictLater")}
				</Button>
				{onDiscard ? (
					<Button
						variant="outline"
						tone="danger"
						disabled={busy}
						data-testid="isolated-conflict-discard"
						onClick={onDiscard}
					>
						{t("resources.isolated.conflictDiscard")}
					</Button>
				) : null}
				<Button
					variant="primary"
					disabled={busy || unmarkable.size > 0}
					data-testid="isolated-conflict-markers"
					onClick={onMarkers}
				>
					{t("resources.isolated.conflictMarkers")}
				</Button>
			</DialogFooter>
		</>
	);
}

export function IsolatedConflictDialog({ summary, open, ...actions }: IsolatedConflictDialogProps) {
	const t = useT();
	return (
		<Dialog open={open} onOpenChange={actions.onOpenChange}>
			<DialogContent size="md" hideClose data-testid="isolated-conflict-dialog">
				<DialogHeader>
					<DialogTitle>{t("resources.isolated.conflictTitle")}</DialogTitle>
					<DialogDescription>
						{t("resources.isolated.conflictDescription", {
							count: summary.conflicts?.length ?? 0,
						})}
					</DialogDescription>
				</DialogHeader>
				<IsolatedConflictBody summary={summary} {...actions} />
			</DialogContent>
		</Dialog>
	);
}

function DiscardDialog({
	summary,
	open,
	onOpenChange,
	onConfirm,
}: {
	summary: SubagentIsolatedSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
}) {
	const t = useT();
	const files = summary.files ?? 0;
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent size="xs" role="alertdialog" hideClose data-testid="isolated-discard-dialog">
				<DialogHeader>
					<DialogTitle>{t("resources.isolated.discardTitle")}</DialogTitle>
					<DialogDescription>
						{files > 0
							? t("resources.isolated.discardDescription", { count: files })
							: t("resources.isolated.discardEmpty")}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						data-testid="isolated-discard-confirm"
						onClick={() => {
							onOpenChange(false);
							onConfirm();
						}}
					>
						{t("resources.isolated.discard")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function IsolatedChanges({
	summary,
	live,
	authoritative = true,
	pending,
	error,
	variant,
	onReview,
	onApply,
	onDiscard,
}: IsolatedChangesProps) {
	const t = useT();
	const [conflictOpen, setConflictOpen] = useState(false);
	const [discardOpen, setDiscardOpen] = useState(false);
	const busy = pending !== undefined || !authoritative;
	const settled = !live && summary.state !== "preparing" && summary.state !== "working";
	const changed = (summary.files ?? 0) > 0 && summary.headTree !== undefined;
	const applicable =
		settled && changed && (summary.state === "ready" || summary.state === "interrupted");
	const conflicted = settled && summary.state === "conflict";
	const applied = settled && summary.state === "applied";
	const discardable = settled && !applied && summary.state !== "discarded";
	const apply = (mode: IsolatedApplyMode) => {
		void onApply(mode).then((next) => {
			if (next?.state === "conflict" && mode === "apply") setConflictOpen(true);
			if (next?.state !== "conflict") setConflictOpen(false);
		});
	};
	const discard = () => {
		setConflictOpen(false);
		void onDiscard();
	};
	const stats = isolatedStatsLabel(t, summary);
	const header = variant === "header";
	const size = header ? "m" : "s";
	return (
		<section
			aria-label={t("resources.isolated.region")}
			data-testid="isolated-changes"
			data-isolated-state={summary.state}
			data-variant={variant}
			className={cn(
				"flex min-w-0 flex-col gap-4",
				header ? "border-border-muted border-t pt-8" : "border-border-muted border-t pt-4",
			)}
		>
			<div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-4">
				<span className="flex min-w-0 items-center gap-4 tr-text-metadata">
					<Worktree aria-hidden className="size-12 shrink-0 text-text-muted" />
					<span className="shrink-0 text-text-default">{t("resources.isolated.label")}</span>
					{stats ? (
						<>
							<span aria-hidden className="text-text-subtle">
								·
							</span>
							<DiffStatBadge added={summary.added ?? 0} removed={summary.removed ?? 0} />
							<span className="sr-only">{stats}</span>
						</>
					) : null}
					<span aria-hidden className="text-text-subtle">
						·
					</span>
					<span
						data-testid="isolated-state"
						className={cn(
							"min-w-0 truncate",
							conflicted ? "text-feedback-warning" : "text-text-muted",
						)}
					>
						{isolatedStateLabel(t, summary, live)}
					</span>
				</span>
				<span className="flex-1" />
				<span className="flex shrink-0 flex-wrap items-center gap-4">
					{onReview && summary.headTree && changed ? (
						<Button
							variant="ghost"
							size={size}
							iconLeft={Review}
							data-testid="isolated-review"
							onClick={onReview}
						>
							{t("resources.isolated.review")}
						</Button>
					) : null}
					{applicable ? (
						<Button
							variant="primary"
							size={size}
							iconLeft={Apply}
							loading={pending === "apply"}
							disabled={busy}
							data-testid="isolated-apply"
							onClick={() => apply("apply")}
						>
							{t("resources.isolated.apply")}
						</Button>
					) : null}
					{conflicted ? (
						<Button
							variant="outline"
							tone="warning"
							size={size}
							iconLeft={Apply}
							disabled={busy}
							data-testid="isolated-resolve"
							onClick={() => setConflictOpen(true)}
						>
							{t("resources.isolated.resolve")}
						</Button>
					) : null}
					{applied ? (
						<Button
							variant="outline"
							size={size}
							iconLeft={Undo}
							loading={pending === "undo"}
							disabled={busy}
							data-testid="isolated-undo"
							onClick={() => apply("undo")}
						>
							{t("resources.isolated.undo")}
						</Button>
					) : null}
					{discardable ? (
						<Button
							variant="ghost"
							size={size}
							iconLeft={Discard}
							loading={pending === "discard"}
							disabled={busy}
							data-testid="isolated-discard"
							onClick={() => setDiscardOpen(true)}
						>
							{t("resources.isolated.discard")}
						</Button>
					) : null}
				</span>
			</div>
			{summary.dependencies === "missing" && !applied ? (
				<p className="text-text-muted tr-text-metadata">{t("resources.isolated.dependencies")}</p>
			) : null}
			{error ? (
				<p role="alert" className="break-words text-feedback-error tr-text-metadata">
					{error}
				</p>
			) : null}
			<IsolatedConflictDialog
				summary={summary}
				open={conflictOpen && conflicted}
				busy={busy}
				onOpenChange={setConflictOpen}
				onMarkers={() => apply("markers")}
				onDiscard={discard}
			/>
			<DiscardDialog
				summary={summary}
				open={discardOpen}
				onOpenChange={setDiscardOpen}
				onConfirm={discard}
			/>
		</section>
	);
}
