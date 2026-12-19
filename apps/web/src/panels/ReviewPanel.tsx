import {
	RiRobotLine as Bot,
	RiCheckboxCircleLine as CheckCircle2,
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
	RiCloseCircleLine as Dismissed,
	RiFileTextLine as FileText,
	RiChat1Line as MessageSquare,
	RiArrowGoBackLine as Reopen,
	RiSendPlaneLine as Send,
	RiDeleteBin6Line as Trash2,
} from "@remixicon/react";
import type { ReviewComment, ReviewOverrideAction } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { outdatedReason } from "@thinkrail/resource-renderers";
import { IconButton, InlineButton } from "@thinkrail/ui/button";
import { PopoverTrigger } from "@thinkrail/ui/popover";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import { QuietScrollArea } from "@/components/QuietScrollArea";
import { PlanStatusIcon, SectionLabel } from "../chat/planKit";
import { sessionGlance } from "../chat/planView";
import { reviewTallyText } from "../chat/ReviewLoopStrip";
import { glanceIcon } from "../chat/TodoList";
import { useToolRegistry } from "../chat/toolRegistry";
import {
	type ReviewFindingState,
	type ReviewLoopRound,
	reviewFindingState,
	reviewLoopRounds,
	reviewLoopTally,
} from "../lib";
import { type ReviewFocusSurface, selectDiffScope, toast, useAppStore } from "../store";
import { errorText, getTransport } from "../transport";
import { ConfirmPopover } from "./ConfirmPopover";
import { openChatInTab } from "./openChat";
import { openDiffInTab, openFileInTab } from "./openTabs";
import {
	allDraftIds,
	commentSurface,
	fileSummaries,
	lineRef,
	type ReviewFileSummary,
	type ReviewSurface,
	reviewFileSurface,
	statusLabel,
	tabReviewPaths,
} from "./reviewModel";
import { sendReviewComment } from "./reviewSend";
import { SendAllReviewsButton, SendReviewButton } from "./SendReviewButton";

export function ReviewPanel({ workspaceId, failed }: { workspaceId: string; failed: boolean }) {
	const t = useT();
	const snapshot = useAppStore((s) => s.reviewsByWorkspace[workspaceId]);
	const activeReviewedPath = useAppStore((s) => selectActiveReviewedPath(s, workspaceId));
	const [sending, setSending] = useState(false);
	const [clearing, setClearing] = useState(false);
	const [expanded, setExpanded] = useState<ReadonlySet<string | null>>(
		() => new Set(activeReviewedPath === null ? [] : [activeReviewedPath]),
	);

	const [followedPath, setFollowedPath] = useState(activeReviewedPath);
	if (followedPath !== activeReviewedPath) {
		setFollowedPath(activeReviewedPath);
		if (activeReviewedPath !== null && !expanded.has(activeReviewedPath))
			setExpanded(new Set(expanded).add(activeReviewedPath));
	}

	const openChat = (sessionId: string) => openChatInTab(workspaceId, sessionId);

	const focusSurface = (surface: ReviewSurface): ReviewFocusSurface =>
		surface.kind === "file"
			? { kind: "inline" }
			: {
					kind: "diff",
					scope: surface.scope ?? selectDiffScope(useAppStore.getState(), workspaceId),
				};

	const openSurface = (path: string, target: ReviewFocusSurface) => {
		if (target.kind === "inline") void openFileInTab(workspaceId, path, "preview");
		else void openDiffInTab(workspaceId, target.scope, path, "preview");
	};

	const navigateTo = (comment: ReviewComment) => {
		const path = comment.anchor?.path;
		if (!path) return;
		const target = focusSurface(commentSurface(comment));
		useAppStore.getState().requestReviewFocus(workspaceId, comment.id, target);
		openSurface(path, target);
	};

	const sendOne = async (comment: ReviewComment) => {
		setSending(true);
		await sendReviewComment(workspaceId, comment.id)
			.catch(() => {})
			.finally(() => setSending(false));
	};

	if (failed && !snapshot) {
		return (
			<p data-testid="review-failed" className="px-8 py-4 tr-text-metadata text-text-subtle">
				{t("review.panel.loadFailed")}
			</p>
		);
	}
	if (!snapshot) {
		return <LoadingRegion rows={5} className="px-8 py-4" />;
	}

	const fileComments = snapshot.comments.filter((comment) => !comment.loop);
	const files = fileSummaries(fileComments, snapshot.review.doneFiles);
	const loopRounds = reviewLoopRounds(snapshot.comments);
	const finishFile = async (path: string | null) => {
		const params = { workspaceId, path: path ?? "" };
		try {
			await getTransport().request("review.fileDone", params);
		} catch (err) {
			toast.error(errorText(err), t("review.panel.finishFailed"));
		}
	};
	const clearReview = async () => {
		try {
			await getTransport().request("review.close", { workspaceId });
		} catch (err) {
			toast.error(errorText(err), t("review.panel.clearFailed"));
		}
	};
	const hasDrafts = allDraftIds(snapshot.comments).length > 0;
	const hasComments = snapshot.comments.length > 0;
	const toggleFile = (file: ReviewFileSummary) => {
		const isOpen = expanded.has(file.path);
		const next = new Set(expanded);
		if (isOpen) next.delete(file.path);
		else next.add(file.path);
		setExpanded(next);
		if (!isOpen && file.path)
			openSurface(file.path, focusSurface(reviewFileSurface(snapshot.comments, file.path)));
	};

	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="review-panel">
			{hasComments && (
				<div className="flex h-panel-header-row shrink-0 items-center justify-end gap-8 border-border-default border-b px-12">
					{hasDrafts && <SendAllReviewsButton workspaceId={workspaceId} />}
					<ConfirmPopover
						open={clearing}
						onOpenChange={setClearing}
						title={t("review.panel.clearTitle")}
						description={t("review.panel.clearDescription")}
						confirmLabel={t("review.panel.clear")}
						destructive
						confirmTestId="review-clear-confirm"
						onConfirm={() => void clearReview()}
						align="end"
					>
						<IconTooltip label={t("review.panel.clearTooltip")} wrapTrigger>
							<PopoverTrigger asChild>
								<button
									type="button"
									data-testid="review-clear"
									aria-label={t("review.panel.clearLabel")}
									className="flex shrink-0 items-center gap-4 px-4 tr-text-metadata text-text-subtle hover:text-feedback-error focus-visible:focus-ring"
								>
									<Trash2 className="size-14" />
									{t("review.panel.clear")}
								</button>
							</PopoverTrigger>
						</IconTooltip>
					</ConfirmPopover>
				</div>
			)}
			<QuietScrollArea className="min-h-0 flex-1" viewportClassName="p-panel-inset">
				{loopRounds.map((group) => (
					<LoopSection
						key={`${group.loopId}:${group.round}`}
						workspaceId={workspaceId}
						group={group}
						sending={sending}
						onSend={sendOne}
						onOpenChat={openChat}
						onNavigate={navigateTo}
					/>
				))}
				{files.length === 0 && loopRounds.length > 0 ? null : files.length === 0 ? (
					<p data-testid="review-empty" className="px-8 py-4 tr-text-metadata text-text-subtle">
						{hasComments ? t("review.panel.allFinished") : t("review.panel.empty")}
					</p>
				) : (
					<ul data-focus-list="review-files" className="motion-safe:animate-reveal">
						{files.map((file) => {
							const isOpen = expanded.has(file.path);
							const finishable = file.total === 0 && file.resolved > 0;
							return (
								<li
									key={file.path ?? "@review"}
									data-testid="review-file-section"
									data-path={file.path ?? ""}
									data-focus-row={file.path ?? ""}
									data-expanded={isOpen}
								>
									<div className="flex items-center hover:bg-control-bg-hovered">
										<button
											type="button"
											data-testid="review-file-row"
											data-focus-row-primary
											data-focus-fallback={`review-comments:${file.path ?? ""}`}
											className="flex min-h-panel-row min-w-0 flex-1 items-center gap-8 px-4 text-left tr-text-ui focus-visible:focus-ring-inset"
											onClick={() => toggleFile(file)}
										>
											{isOpen ? (
												<ChevronDown className="size-16 shrink-0 text-text-subtle" />
											) : (
												<ChevronRight className="size-16 shrink-0 text-text-subtle" />
											)}
											<span className="min-w-0 flex-1 truncate text-text-muted">
												{file.path ?? t("review.panel.wholeChangeSet")}
											</span>
											<span className="shrink-0 tr-text-metadata text-text-subtle">
												{[
													file.drafts > 0 && t("review.panel.drafts", { count: file.drafts }),
													file.total > file.drafts &&
														t("review.panel.sent", { count: file.total - file.drafts }),
													file.resolved > 0 && t("review.panel.resolved", { count: file.resolved }),
												]
													.filter(Boolean)
													.join(" · ")}
											</span>
										</button>
										{finishable && (
											<IconTooltip label={t("review.panel.finishFile")}>
												<button
													type="button"
													data-testid="review-file-done"
													aria-label={t("review.panel.finishFile")}
													onClick={() => void finishFile(file.path)}
													className="flex h-panel-row shrink-0 items-center px-4 text-text-subtle hover:text-feedback-success focus-visible:focus-ring-inset"
												>
													<CheckCircle2 className="size-14" />
												</button>
											</IconTooltip>
										)}
									</div>
									{isOpen && (
										<FileSection
											workspaceId={workspaceId}
											path={file.path}
											comments={fileComments}
											sending={sending}
											onSend={sendOne}
											onOpenChat={openChat}
											onNavigate={navigateTo}
										/>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</QuietScrollArea>
		</div>
	);
}

function LoopSection({
	workspaceId,
	group,
	sending,
	onSend,
	onOpenChat,
	onNavigate,
}: {
	workspaceId: string;
	group: ReviewLoopRound;
	sending: boolean;
	onSend: (comment: ReviewComment) => Promise<void>;
	onOpenChat: (sessionId: string) => void;
	onNavigate: (comment: ReviewComment) => void;
}) {
	const t = useT();
	const tally = reviewLoopTally(group.comments);
	const tallyText = reviewTallyText(t, tally);
	return (
		<section
			data-testid="review-loop-section"
			data-loop={group.loopId}
			data-round={group.round}
			data-escalated={tally.escalated > 0 || undefined}
			className="pb-4"
		>
			<div className="flex min-h-panel-row items-center gap-8 px-4">
				<Bot aria-hidden className="size-16 shrink-0 text-text-subtle" />
				<span className="shrink-0 tr-text-ui text-text-muted">
					{t("review.panel.loopRound", { round: group.round })}
				</span>
				<span
					data-testid="review-loop-section-tally"
					title={tallyText}
					className="ml-auto min-w-0 truncate tr-text-metadata text-text-subtle"
				>
					{tallyText}
				</span>
			</div>
			<div data-focus-list={`review-loop:${group.loopId}:${group.round}`} className="px-4 pl-12">
				{group.comments.map((comment) => (
					<CommentRow
						key={comment.id}
						workspaceId={workspaceId}
						comment={comment}
						sending={sending}
						onSend={() => void onSend(comment)}
						onOpenChat={onOpenChat}
						onNavigate={() => onNavigate(comment)}
					/>
				))}
			</div>
		</section>
	);
}

function triageLabel(t: Translator, state: ReviewFindingState): string {
	switch (state) {
		case "fixed":
			return t("review.panel.triage.fixed");
		case "dismissed":
			return t("review.panel.triage.dismissed");
		case "escalated":
			return t("review.panel.triage.escalated");
		case "open":
			return t("review.panel.triage.open");
		case "draft":
			return t("review.panel.triage.draft");
	}
}

const TRIAGE_TONE: Record<ReviewFindingState, string> = {
	fixed: "text-feedback-success",
	dismissed: "text-text-subtle",
	escalated: "text-feedback-warning",
	open: "text-primary",
	draft: "text-text-subtle",
};

function triageReason(t: Translator, comment: ReviewComment, state: ReviewFindingState): string {
	const reason = comment.resolveNote ?? comment.triage?.reason;
	if (!reason) return "";
	if (state === "dismissed") return t("review.panel.dismissedReason", { reason });
	if (state === "escalated") return t("review.panel.escalatedReason", { reason });
	return state === "fixed" ? reason : "";
}

function FileSection({
	workspaceId,
	path,
	comments,
	sending,
	onSend,
	onOpenChat,
	onNavigate,
}: {
	workspaceId: string;
	path: string | null;
	comments: ReviewComment[];
	sending: boolean;
	onSend: (comment: ReviewComment) => Promise<void>;
	onOpenChat: (sessionId: string) => void;
	onNavigate: (comment: ReviewComment) => void;
}) {
	const t = useT();
	const fileComments = comments.filter((c) => (c.anchor?.path ?? null) === path);
	const inProgress = fileComments.filter((c) => c.status === "sent");
	const drafts = fileComments.filter((c) => c.status === "draft");
	const resolved = fileComments.filter((c) => c.status === "resolved");
	return (
		<div data-focus-list={`review-comments:${path ?? ""}`} className="px-4 pb-4 pl-12">
			{drafts.length > 0 && (
				<div className="flex items-center justify-end gap-4 px-4 py-4">
					<SendReviewButton workspaceId={workspaceId} path={path} testid="review-panel-send" />
				</div>
			)}
			{drafts.length > 0 && (
				<>
					<SectionLabel label={t("review.panel.draftsSection")} />
					{drafts.map((comment, index) => (
						<CommentRow
							key={comment.id}
							workspaceId={workspaceId}
							comment={comment}
							ordinal={index + 1}
							sending={sending}
							onSend={() => void onSend(comment)}
							onOpenChat={onOpenChat}
							onNavigate={() => onNavigate(comment)}
						/>
					))}
				</>
			)}
			{inProgress.length > 0 && (
				<>
					<SectionLabel label={t("review.panel.inProgressSection")} />
					{inProgress.map((comment) => (
						<CommentRow
							key={comment.id}
							workspaceId={workspaceId}
							comment={comment}
							sending={sending}
							onSend={() => void onSend(comment)}
							onOpenChat={onOpenChat}
							onNavigate={() => onNavigate(comment)}
						/>
					))}
				</>
			)}
			{resolved.length > 0 && (
				<>
					<SectionLabel label={t("review.panel.resolvedSection")} />
					{resolved.map((comment) => (
						<ResolvedRow key={comment.id} comment={comment} onOpenChat={onOpenChat} />
					))}
				</>
			)}
		</div>
	);
}

export function selectActiveReviewedPath(
	s: {
		activeWorkspaceId: string | null;
		tabsByWorkspace: Record<
			string,
			{ id: string; kind: string; path?: string; before?: string | undefined }[]
		>;
		activeTabByWorkspace: Record<string, string | null>;
		reviewsByWorkspace: Record<string, { comments: ReviewComment[] }>;
	},
	workspaceId: string,
): string | null {
	const activeId = s.activeTabByWorkspace[workspaceId];
	const tab = (s.tabsByWorkspace[workspaceId] ?? []).find((t) => t.id === activeId);
	if (!tab || (tab.kind !== "file" && tab.kind !== "diff") || !tab.path) return null;
	const comments = s.reviewsByWorkspace[workspaceId]?.comments ?? [];
	return (
		tabReviewPaths({ path: tab.path, before: tab.before }).find((path) =>
			comments.some(
				(c) => (c.status === "draft" || c.status === "sent") && (c.anchor?.path ?? null) === path,
			),
		) ?? null
	);
}

function CommentRow({
	workspaceId,
	comment,
	ordinal,
	sending,
	onSend,
	onOpenChat,
	onNavigate,
}: {
	workspaceId: string;
	comment: ReviewComment;
	ordinal?: number;
	sending: boolean;
	onSend: () => void;
	onOpenChat: (sessionId: string) => void;
	onNavigate: () => void;
}) {
	const t = useT();
	const isDraft = comment.status === "draft";
	const [confirmDelete, setConfirmDelete] = useState(false);
	const ref = lineRef(comment);
	const toolRegistry = useToolRegistry();
	const glance = useAppStore((s) => {
		const runtime = comment.sessionId ? s.sessions[comment.sessionId] : undefined;
		return runtime ? sessionGlance(runtime, toolRegistry) : "waiting";
	});
	const [overriding, setOverriding] = useState(false);
	const state = comment.loop ? reviewFindingState(comment) : undefined;
	const reason = state ? triageReason(t, comment, state) : "";
	const closed = state === "fixed" || state === "dismissed";

	const override = async (action: ReviewOverrideAction) => {
		setOverriding(true);
		await getTransport()
			.request("review.commentOverride", { workspaceId, commentId: comment.id, action })
			.catch((err: unknown) => toast.error(errorText(err), t("review.panel.overrideFailed")));
		setOverriding(false);
	};

	const update = async (patch: { status?: ReviewComment["status"] }) => {
		try {
			await getTransport().request("review.commentUpdate", {
				workspaceId,
				id: comment.id,
				...patch,
			});
		} catch (err) {
			toast.error(errorText(err), t("review.panel.updateFailed"));
		}
	};

	const removeDraft = async () => {
		try {
			await getTransport().request("review.commentDelete", { workspaceId, id: comment.id });
		} catch (err) {
			toast.error(errorText(err), t("review.panel.deleteFailed"));
		}
	};

	return (
		<div
			data-testid="review-comment"
			data-focus-row={comment.id}
			data-status={statusLabel(comment)}
			data-anchor={comment.anchorState}
			data-triage={state}
			className="group relative"
		>
			<button
				type="button"
				data-testid="review-comment-open"
				data-focus-row-primary
				onClick={() => (comment.sessionId ? onOpenChat(comment.sessionId) : onNavigate())}
				title={comment.sessionId ? t("review.panel.openDiscussion") : t("review.panel.showInFile")}
				className="flex w-full items-start gap-8 rounded-sm px-4 py-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				{ordinal !== undefined ? (
					<span className="w-16 shrink-0 text-center tr-code-text text-text-subtle">
						{ordinal}.
					</span>
				) : state === "fixed" ? (
					<PlanStatusIcon kind="done" />
				) : state === "dismissed" ? (
					<Dismissed aria-hidden className="size-12 shrink-0 text-text-subtle" />
				) : isDraft ? (
					<PlanStatusIcon kind="pending" />
				) : (
					<GlanceGlyph glance={glance} />
				)}
				<span className="min-w-0 flex-1">
					<span
						className={cn(
							"line-clamp-2 block tr-text-ui",
							closed ? "text-text-subtle" : "text-text-default",
						)}
					>
						{comment.body}
					</span>
					<span className="flex items-center gap-4">
						{state && (
							<span
								data-testid="review-comment-triage"
								data-state={state}
								data-by={comment.triage?.by}
								className={cn("tr-text-eyebrow", TRIAGE_TONE[state])}
							>
								{comment.triage?.by === "user"
									? `${triageLabel(t, state)} · ${t("review.panel.triageByYou")}`
									: triageLabel(t, state)}
							</span>
						)}
						{comment.author === "agent" && !state && (
							<span
								data-testid="review-comment-agent"
								title={t("review.panel.agentFiled")}
								className="flex items-center gap-2 tr-text-eyebrow text-text-subtle"
							>
								<Bot className="size-12" /> ThinkRail
							</span>
						)}
						{ref && <span className="tr-code-text text-text-subtle">{ref}</span>}
						{closed ? null : comment.stale ? (
							<span
								data-testid="review-comment-stale"
								title={t("review.panel.staleTitle")}
								className="tr-text-eyebrow text-feedback-warning"
							>
								{t("review.panel.stale")}
							</span>
						) : (
							comment.anchorState === "outdated" && (
								<span
									className="tr-text-eyebrow text-text-subtle"
									title={outdatedReason(t, comment.anchor)}
								>
									{t("review.panel.outdated")}
								</span>
							)
						)}
					</span>
					{reason && (
						<span
							data-testid="review-comment-reason"
							className="line-clamp-2 block tr-text-metadata text-text-muted"
						>
							{reason}
						</span>
					)}
				</span>
			</button>
			{state === "escalated" && (
				<span className="flex items-center gap-4 pb-4 pl-24">
					<InlineButton
						iconLeft={CheckCircle2}
						data-testid="review-comment-override-fix"
						disabled={overriding}
						onClick={() => void override("fix")}
					>
						{t("review.panel.fix")}
					</InlineButton>
					<InlineButton
						iconLeft={Dismissed}
						data-testid="review-comment-override-dismiss"
						disabled={overriding}
						onClick={() => void override("dismiss")}
					>
						{t("review.panel.dismiss")}
					</InlineButton>
				</span>
			)}
			<span
				data-hint-reveal
				className="absolute top-4 right-8 flex items-center gap-4 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100"
			>
				{isDraft && (
					<>
						<IconButton
							variant="ghost"
							size="s"
							icon={Send}
							label={t("review.comment.send")}
							wrapTrigger
							data-testid="review-comment-send"
							disabled={sending}
							onClick={onSend}
						/>
						<ConfirmPopover
							open={confirmDelete}
							onOpenChange={setConfirmDelete}
							title={t("review.panel.deleteTitle")}
							confirmLabel={t("common.delete")}
							destructive
							confirmTestId="review-comment-delete-confirm"
							onConfirm={() => void removeDraft()}
							align="end"
						>
							<IconTooltip label={t("review.comment.deleteDraft")} wrapTrigger>
								<PopoverTrigger asChild>
									<button
										type="button"
										data-testid="review-comment-delete"
										aria-label={t("review.comment.deleteDraft")}
										className="text-text-subtle hover:text-feedback-error focus-visible:focus-ring"
									>
										<Trash2 className="size-14" />
									</button>
								</PopoverTrigger>
							</IconTooltip>
						</ConfirmPopover>
					</>
				)}
				{comment.sessionId && (
					<IconButton
						variant="ghost"
						size="s"
						icon={FileText}
						label={t("review.panel.showInFile")}
						data-testid="review-comment-file"
						onClick={onNavigate}
					/>
				)}
				{closed && comment.sessionId && (
					<IconButton
						variant="ghost"
						size="s"
						icon={Reopen}
						label={t("review.panel.fixAnyway")}
						wrapTrigger
						data-testid="review-comment-fix-anyway"
						disabled={overriding}
						onClick={() => void override("fix")}
					/>
				)}
				{comment.status === "sent" && (
					<IconTooltip label={t("review.panel.markResolved")}>
						<button
							type="button"
							data-testid="review-comment-resolve"
							aria-label={t("review.panel.markResolved")}
							onClick={() => void update({ status: "resolved" })}
							className="text-text-subtle hover:text-feedback-success focus-visible:focus-ring"
						>
							<CheckCircle2 className="size-14" />
						</button>
					</IconTooltip>
				)}
			</span>
		</div>
	);
}

function ResolvedRow({
	comment,
	onOpenChat,
}: {
	comment: ReviewComment;
	onOpenChat: (sessionId: string) => void;
}) {
	const t = useT();
	return (
		<div
			data-testid="review-comment-resolved"
			className="group relative flex min-h-panel-row items-center gap-8 rounded-sm px-4"
		>
			<PlanStatusIcon kind="done" />
			<span
				className="min-w-0 flex-1 truncate tr-text-ui text-text-subtle line-through"
				title={comment.body}
			>
				{comment.body}
			</span>
			<span
				data-hint-reveal
				className="flex shrink-0 items-center gap-4 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
			>
				{comment.sessionId && (
					<IconButton
						variant="ghost"
						size="s"
						icon={MessageSquare}
						label={t("review.panel.openLinkedChat")}
						data-testid="review-comment-chat"
						onClick={() => comment.sessionId && onOpenChat(comment.sessionId)}
					/>
				)}
			</span>
		</div>
	);
}

function GlanceGlyph({ glance }: { glance: ReturnType<typeof sessionGlance> }) {
	const t = useT();
	const { Icon, className, label } = glanceIcon(t, glance);
	return (
		<Icon data-glance={glance} aria-label={label} className={cn("size-16 shrink-0", className)} />
	);
}
