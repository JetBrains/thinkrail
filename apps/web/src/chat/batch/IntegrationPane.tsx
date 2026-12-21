import {
	RiGitMergeLine as Apply,
	RiDeleteBin6Line as Discard,
	RiStackLine as Parts,
	RiFileSearchLine as Review,
	RiFileList3Line as ScrollText,
	RiStopFill as Stop,
	RiErrorWarningLine as Stray,
} from "@remixicon/react";
import type {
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
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import { IsolatedConflictDialog } from "../resources";
import { candidateState, canReview, isBatchLive, isCheckDone } from "./compareModel";
import {
	orderedParts,
	type PartApplyState,
	partApplyState,
	partsToApply,
	strayParts,
} from "./integrationModel";
import { type BatchAction, CheckRow, DiscardBatchDialog, stateLabel } from "./SubagentBatchPane";

export interface PartsApplyOptions {
	mode: "apply" | "markers";
	confirmOutOfBounds: boolean;
}

export interface IntegrationPaneProps {
	batch: SubagentBatch;
	pending: BatchAction | null;
	error: string | null;
	/** Resolves with the batch after the attempt, so a conflict can open its dialog. */
	onApply: (
		labels: string[] | "all",
		options: PartsApplyOptions,
	) => Promise<SubagentBatch | undefined>;
	onStop: () => void;
	onDiscard: () => void;
	onReview: (label: string) => void;
	onOpenTranscript: (label: string) => void;
}

function applyStateLabel(t: Translator, state: PartApplyState): string {
	switch (state) {
		case "applied":
			return t("chat.parallel.apply.applied");
		case "conflict":
			return t("chat.parallel.apply.conflict");
		case "waiting":
			return t("chat.parallel.apply.waiting");
		case "discarded":
			return t("chat.parallel.apply.discarded");
		case "empty":
			return t("chat.parallel.apply.empty");
	}
}

function statusText(t: Translator, batch: SubagentBatch): string {
	switch (batch.state) {
		case "preparing":
			return t("chat.parallel.status.preparing");
		case "running":
			return t("chat.parallel.status.running");
		case "settled":
			return partsToApply(batch).length > 0
				? t("chat.parallel.status.settled")
				: t("chat.parallel.status.nothing");
		case "applied":
			return (batch.integration ?? []).every(isCheckDone)
				? t("chat.parallel.status.applied")
				: t("chat.parallel.status.checking");
		case "discarded":
			return t("chat.batch.status.discarded");
	}
}

function PartRow({
	member,
	pending,
	onReview,
	onOpenTranscript,
	onResolve,
}: {
	member: SubagentBatchMember;
	pending: BatchAction | null;
	onReview: () => void;
	onOpenTranscript: () => void;
	onResolve: () => void;
}) {
	const t = useT();
	const state = candidateState(member);
	const apply = partApplyState(member);
	const isolated = member.isolated;
	const stray = member.outOfBounds ?? [];
	return (
		<li
			data-testid="integration-row"
			data-label={member.label}
			data-state={state}
			data-apply={apply}
			className="flex min-w-0 flex-col gap-4 border-border-muted border-t py-8 first:border-t-0"
		>
			<div className="flex min-w-0 items-center gap-8">
				<span className="shrink-0 rounded-sm border border-border-default px-4 text-text-default tr-text-metadata">
					{member.label}
				</span>
				<span className="min-w-0 truncate text-text-default tr-text-ui" title={member.title}>
					{member.title ?? member.label}
				</span>
				<span className="flex-1" />
				<span
					data-testid="integration-state"
					className={cn(
						"shrink-0 tr-text-metadata",
						state === "working" || state === "preparing" ? "text-primary" : "text-text-muted",
					)}
				>
					{stateLabel(t, state)}
				</span>
				<span
					data-testid="integration-apply-state"
					className={cn(
						"shrink-0 rounded-full border px-6 tr-text-metadata",
						apply === "applied"
							? "border-primary text-primary"
							: apply === "conflict"
								? "border-feedback-error text-feedback-error"
								: "border-border-default text-text-muted",
					)}
				>
					{applyStateLabel(t, apply)}
				</span>
			</div>
			<ul className="flex min-w-0 flex-wrap gap-4">
				{(member.owns ?? []).map((glob) => (
					<li
						key={glob}
						className="max-w-full truncate rounded-sm bg-control-bg px-4 tr-code-text-small text-text-default"
					>
						{glob}
					</li>
				))}
			</ul>
			<div className="flex min-w-0 flex-wrap items-center gap-8 tr-text-metadata">
				{isolated?.files ? (
					<span className="flex items-center gap-4">
						<span className="text-text-default">
							{t("chat.batch.fileCount", { count: isolated.files })}
						</span>
						<DiffStatBadge added={isolated.added ?? 0} removed={isolated.removed ?? 0} />
					</span>
				) : (
					<span className="text-text-muted">
						{isolated?.headTree ? t("chat.batch.noChanges") : "—"}
					</span>
				)}
				<span className="flex-1" />
				{canReview(member) && (isolated?.files ?? 0) > 0 && apply !== "applied" ? (
					<Button
						variant="ghost"
						size="s"
						iconLeft={Review}
						data-testid="integration-review"
						onClick={onReview}
					>
						{t("chat.batch.review")}
					</Button>
				) : null}
				{apply === "conflict" ? (
					<Button
						variant="outline"
						size="s"
						data-testid="integration-resolve"
						disabled={pending !== null}
						onClick={onResolve}
					>
						{t("chat.parallel.resolve")}
					</Button>
				) : null}
				{member.childSessionId ? (
					<IconButton
						variant="ghost"
						size="s"
						icon={ScrollText}
						label={t("chat.batch.transcript")}
						data-testid="integration-transcript"
						onClick={onOpenTranscript}
					/>
				) : null}
			</div>
			{stray.length > 0 ? (
				<p
					data-testid="integration-stray"
					className="flex min-w-0 items-start gap-4 text-feedback-warning tr-text-metadata"
				>
					<Stray aria-hidden className="mt-2 size-12 shrink-0" />
					<span className="min-w-0 break-words">
						{t("chat.parallel.stray", { files: stray.join(", ") })}
					</span>
				</p>
			) : null}
			{member.error ? (
				<p className="break-words text-feedback-error tr-text-metadata">{member.error}</p>
			) : null}
		</li>
	);
}

function StrayDialog({
	parts,
	open,
	onOpenChange,
	onConfirm,
}: {
	parts: readonly SubagentBatchMember[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
}) {
	const t = useT();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent size="md" hideClose data-testid="integration-stray-dialog">
				<DialogHeader>
					<DialogTitle>{t("chat.parallel.strayTitle")}</DialogTitle>
					<DialogDescription>{t("chat.parallel.strayDescription")}</DialogDescription>
				</DialogHeader>
				<ul className="flex max-h-[40vh] flex-col gap-4 overflow-auto">
					{parts.map((part) => (
						<li key={part.label} className="flex min-w-0 flex-col gap-2">
							<span className="text-text-default tr-text-ui">
								{t("chat.parallel.strayPart", { label: part.label, title: part.title ?? "" })}
							</span>
							<span className="break-words tr-code-text-small text-text-muted">
								{(part.outOfBounds ?? []).join(", ")}
							</span>
						</li>
					))}
				</ul>
				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						data-testid="integration-stray-confirm"
						onClick={() => {
							onOpenChange(false);
							onConfirm();
						}}
					>
						{t("chat.parallel.strayConfirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function IntegrationPane({
	batch,
	pending,
	error,
	onApply,
	onStop,
	onDiscard,
	onReview,
	onOpenTranscript,
}: IntegrationPaneProps) {
	const t = useT();
	const [conflict, setConflict] = useState<{
		label: string;
		summary: SubagentIsolatedSummary;
	} | null>(null);
	const [strayOpen, setStrayOpen] = useState(false);
	const [discardOpen, setDiscardOpen] = useState(false);
	const live = isBatchLive(batch);
	const decided = batch.state === "applied" || batch.state === "discarded";
	const parts = orderedParts(batch);
	const left = partsToApply(batch);
	const stray = strayParts(batch);
	const conflictOf = (member: SubagentBatchMember | undefined) =>
		member?.isolated?.state === "conflict"
			? { label: member.label, summary: member.isolated }
			: null;
	const apply = (labels: string[] | "all", options: PartsApplyOptions) => {
		void onApply(labels, options).then((next) => {
			const stopped = next ? partsToApply(next).find((member) => conflictOf(member)) : undefined;
			setConflict(options.mode === "markers" ? null : conflictOf(stopped));
		});
	};
	const applyAll = () => {
		const first = left[0];
		const open = conflictOf(first);
		if (open) return setConflict(open);
		if (stray.length > 0) return setStrayOpen(true);
		apply("all", { mode: "apply", confirmOutOfBounds: false });
	};

	return (
		<section
			aria-label={t("chat.parallel.title", { count: batch.members.length })}
			data-testid="integration-pane"
			data-state={batch.state}
			className="flex min-h-0 min-w-0 flex-1 flex-col gap-12 overflow-y-auto"
		>
			<header className="flex min-w-0 shrink-0 flex-col gap-4">
				<div className="flex min-w-0 flex-wrap items-center gap-8">
					<Parts aria-hidden className="size-16 shrink-0 text-text-muted" />
					<h2 className="shrink-0 tr-title-dialog text-text-default">
						{t("chat.parallel.title", { count: batch.members.length })}
					</h2>
					<span className="flex-1" />
					<span className="flex shrink-0 flex-wrap items-center gap-4">
						{!decided && !live && left.length > 0 ? (
							<Button
								variant="primary"
								size="m"
								iconLeft={Apply}
								loading={pending === "apply" || pending === "markers"}
								disabled={pending !== null}
								data-testid="integration-apply-all"
								onClick={applyAll}
							>
								{parts.some((member) => member.applied)
									? t("chat.parallel.applyRest")
									: t("chat.parallel.applyAll")}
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
								data-testid="integration-stop"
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
								data-testid="integration-discard"
								onClick={() => setDiscardOpen(true)}
							>
								{parts.some((member) => member.applied)
									? t("chat.parallel.discardRest")
									: t("chat.batch.discardBatch")}
							</Button>
						) : null}
					</span>
				</div>
				<p data-testid="integration-goal" className="min-w-0 text-text-default tr-text-ui">
					{batch.task}
				</p>
				<p data-testid="integration-status" className="text-text-muted tr-text-metadata">
					{statusText(t, batch)}
				</p>
				{error ? (
					<p role="alert" className="break-words text-feedback-error tr-text-metadata">
						{error}
					</p>
				) : null}
			</header>
			{batch.contract ? (
				<div className="flex min-w-0 shrink-0 flex-col gap-2">
					<span className="text-text-subtle tr-text-metadata">{t("chat.parallel.contract")}</span>
					<pre
						data-testid="integration-contract"
						className="max-h-120 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border-default bg-control-bg px-8 py-6 tr-code-text-small"
					>
						{batch.contract}
					</pre>
				</div>
			) : null}
			<ol aria-label={t("chat.parallel.parts")} className="flex min-w-0 shrink-0 flex-col">
				{parts.map((member) => (
					<PartRow
						key={member.label}
						member={member}
						pending={pending}
						onReview={() => onReview(member.label)}
						onOpenTranscript={() => onOpenTranscript(member.label)}
						onResolve={() => setConflict(conflictOf(member))}
					/>
				))}
			</ol>
			{batch.integration ? (
				<section
					aria-label={t("chat.parallel.checks")}
					data-testid="integration-checks"
					className="flex min-w-0 shrink-0 flex-col gap-4"
				>
					<h3 className="tr-title-compact text-text-default">{t("chat.parallel.checks")}</h3>
					{batch.integration.length > 0 ? (
						<ul className="flex min-w-0 flex-col gap-2">
							{batch.integration.map((check) => (
								<CheckRow key={check.command} check={check} environment={false} />
							))}
						</ul>
					) : (
						<p className="text-text-muted tr-text-metadata">{t("chat.parallel.noChecks")}</p>
					)}
				</section>
			) : null}
			{conflict ? (
				<IsolatedConflictDialog
					summary={conflict.summary}
					open
					busy={pending !== null}
					onOpenChange={(open) => setConflict(open ? conflict : null)}
					onMarkers={() => apply([conflict.label], { mode: "markers", confirmOutOfBounds: true })}
				/>
			) : null}
			<StrayDialog
				parts={stray}
				open={strayOpen}
				onOpenChange={setStrayOpen}
				onConfirm={() => apply("all", { mode: "apply", confirmOutOfBounds: true })}
			/>
			<DiscardBatchDialog
				open={discardOpen}
				onOpenChange={setDiscardOpen}
				onConfirm={onDiscard}
				description={t("chat.parallel.discardDescription")}
			/>
		</section>
	);
}
