import {
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiArrowLeftSLine as ChevronLeft,
	RiArrowRightSLine as ChevronRight,
	RiArrowUpSLine as ChevronUp,
	RiGuideLine as Guide,
	RiParagraph as Pilcrow,
} from "@remixicon/react";
import type { GitFileChange, GitStatus } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { DiffWrapToggle, diffRendererCapabilities } from "@thinkrail/resource-renderers";
import { Button } from "@thinkrail/ui/button";
import { DiffStatBadge } from "@thinkrail/ui/diff-stat-badge";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { useShallow } from "zustand/react/shallow";
import { LOCAL_KEY_DEFAULTS } from "@/keybindings";
import { usePhoneViewport } from "@/lib";
import {
	type ChangesTab,
	selectChangesTabRendererIds,
	selectDiffBaseRef,
	selectDiffTabTargetRef,
	toast,
	useAppStore,
} from "../store";
import { errorText, wsErrorCode } from "../transport";
import { ChangesFileSection } from "./ChangesFileSection";
import { ChangesReviewGuide, guideSteps } from "./ChangesReviewGuide";
import { LARGE_SCOPE_FILES, scopeKey, scopeLabel, sectionCollapsedByDefault } from "./changesModel";
import { peekGitStatus, readGitStatus } from "./gitStatusCache";
import { HeaderIconButton } from "./HeaderIconButton";
import { focusWhenRevealed } from "./revealFocus";
import { ownsReviewShortcut } from "./reviewShortcuts";
import { SendAllReviewsButton } from "./SendReviewButton";
import { createSectionContentCache } from "./sectionContentCache";
import { useResponsiveDiffView } from "./useResponsiveDiffView";
import { useReviewReveal } from "./useReviewReveal";
import { useWorkspaceRead } from "./useWorkspaceRead";
import { useWorkspaceTurns } from "./useWorkspaceTurns";

interface ReviewListContext {
	tailHeight: number;
	fileCount: number;
}

function ReviewListFooter({ context }: { context?: ReviewListContext }) {
	const t = useT();
	return (
		<div
			data-testid="changes-review-end"
			style={{ minHeight: context?.tailHeight ?? 0 }}
			className="px-12 py-16 text-center tr-text-metadata text-text-subtle"
		>
			{t("changes.review.end", { count: context?.fileCount ?? 0 })}
		</div>
	);
}

const REVIEW_LIST_COMPONENTS = { Footer: ReviewListFooter };
const NOOP_TOGGLE = () => {};

function ReviewKey({ label }: { label: string }) {
	return label === "" ? null : (
		<kbd className="rounded-xs border border-control-border-default px-4 tr-code-text text-text-subtle">
			{label}
		</kbd>
	);
}

export function ChangesReviewPane({ tab }: { tab: ChangesTab }) {
	const t = useT();
	const keys = useLocalKeys("review", LOCAL_KEY_DEFAULTS.review);
	const { workspaceId, scope } = tab;
	const mobile = usePhoneViewport();
	const [error, setError] = useState<string | null>(null);
	const [scopeGone, setScopeGone] = useState(false);
	const warnedRef = useRef(false);
	const baseRef = useAppStore((state) => selectDiffBaseRef(state, workspaceId));
	const targetRef = useAppStore((state) => selectDiffTabTargetRef(state, { workspaceId, scope }));
	const [status, setStatus] = useState<GitStatus | null>(() =>
		peekGitStatus(workspaceId, scope, targetRef),
	);
	const [statusSettled, setStatusSettled] = useState(false);
	const layout = useAppStore((state) => state.changesLayout);
	const setStoreLayout = useAppStore((state) => state.setChangesLayout);
	const setView = useAppStore((state) => state.setChangesTabView);
	const setIgnoreWhitespace = useAppStore((state) => state.setChangesTabIgnoreWhitespace);
	const setViewed = useAppStore((state) => state.setChangesTabViewed);
	const setActivePath = useAppStore((state) => state.setChangesTabActivePath);
	const setCollapsed = useAppStore((state) => state.setChangesTabCollapsed);
	const requestReveal = useAppStore((state) => state.requestChangesTabReveal);
	const [cache] = useState(createSectionContentCache);
	const turns = useWorkspaceTurns(workspaceId);
	const reviewGuide = useAppStore((state) => state.reviewsByWorkspace[workspaceId]?.review.guide);
	const reviewComments = useAppStore((state) => state.reviewsByWorkspace[workspaceId]?.comments);
	const guideAvailable = useMemo(
		() => reviewGuide !== undefined || guideSteps(reviewGuide, reviewComments).length > 0,
		[reviewComments, reviewGuide],
	);
	const [guideHidden, setGuideHidden] = useState(false);
	const guideOpen = guideAvailable && !guideHidden && layout === "stacked" && !mobile;
	const [largeNoticeDismissed, setLargeNoticeDismissed] = useState(false);

	const readKey = `${scopeKey(scope)}:${targetRef}`;
	const { reload } = useWorkspaceRead(
		workspaceId,
		(id) => readGitStatus(id, scope, targetRef),
		{
			onResult: (result) => {
				setStatus(result);
				setStatusSettled(true);
				setError(null);
				setScopeGone(false);
				warnedRef.current = false;
			},
			onFailure: (_id, failure) => {
				setStatusSettled(true);
				if (wsErrorCode(failure) === "UNKNOWN_COMMIT") {
					setStatus(null);
					setScopeGone(true);
					setError(
						scope.kind === "turn"
							? t("changes.review.turnGone")
							: scope.kind === "isolated"
								? t("changes.review.isolatedGone")
								: t("changes.review.commitGone"),
					);
					return;
				}
				if (status && !warnedRef.current) {
					warnedRef.current = true;
					toast.error(t("changes.refreshFailed", { error: errorText(failure) }));
				}
				setError(errorText(failure));
			},
			onSwitch: () => {
				setStatus(peekGitStatus(workspaceId, scope, targetRef));
				setStatusSettled(false);
				setError(null);
				setScopeGone(false);
				warnedRef.current = false;
			},
		},
		readKey,
	);

	const files = useMemo(() => status?.changes ?? [], [status]);
	const viewedSet = useMemo(() => new Set(tab.viewed), [tab.viewed]);
	const isCollapsed = useCallback(
		(change: GitFileChange) => tab.collapsed[change.path] ?? sectionCollapsedByDefault(change),
		[tab.collapsed],
	);
	const totals = useMemo(
		() =>
			files.reduce(
				(sum, change) => ({
					added: sum.added + (change.added ?? 0),
					removed: sum.removed + (change.removed ?? 0),
				}),
				{ added: 0, removed: 0 },
			),
		[files],
	);
	const viewedCount = files.filter((change) => viewedSet.has(change.path)).length;
	const [viewRef, view] = useResponsiveDiffView(tab.view, mobile);
	const rendererIds = useAppStore(
		useShallow((state) => selectChangesTabRendererIds(state, workspaceId, tab.id)),
	);
	const controls = useMemo(() => {
		const capabilities = files.map((change) =>
			diffRendererCapabilities(workspaceId, change.path, scope, rendererIds[change.path], mobile),
		);
		return {
			layout: capabilities.some((candidate) => candidate.layout),
			whitespace: capabilities.some((candidate) => candidate.whitespace),
			lineWrap: capabilities.some((candidate) => candidate.lineWrap),
		};
	}, [files, mobile, rendererIds, scope, workspaceId]);
	const ignoreWhitespace = tab.ignoreWhitespace ?? false;

	const [lastIndex, setLastIndex] = useState(0);
	const foundIndex = files.findIndex((change) => change.path === tab.activePath);
	if (foundIndex >= 0 && foundIndex !== lastIndex) setLastIndex(foundIndex);
	const currentIndex =
		foundIndex >= 0 ? foundIndex : Math.min(lastIndex, Math.max(0, files.length - 1));
	const current = files[currentIndex];

	const rootRef = useRef<HTMLDivElement>(null);
	const {
		virtuoso,
		attachScroller,
		tailHeight,
		spyActiveSection,
		onTotalListHeightChanged,
		handoffPath,
		startHandoff,
		focusNextCommentReveal,
	} = useReviewReveal({
		workspaceId,
		tabId: tab.id,
		files,
		status,
		statusSettled,
		readKey,
		layout,
		reveal: tab.reveal,
		activePath: tab.activePath,
	});
	const setLayout = (next: typeof layout) => {
		startHandoff(next === "stacked" && layout === "single" ? (current?.path ?? null) : null);
		setStoreLayout(next);
	};

	useEffect(() => {
		if (!status || tab.reveal) return;
		if (tab.activePath !== null && files.some((change) => change.path === tab.activePath)) return;
		if (tab.activePath !== null && !statusSettled) return;
		setActivePath(workspaceId, tab.id, current?.path ?? null);
	}, [
		current,
		files,
		setActivePath,
		status,
		statusSettled,
		tab.activePath,
		tab.id,
		tab.reveal,
		workspaceId,
	]);

	const setPathViewed = useCallback(
		(path: string, next: boolean) => setViewed(workspaceId, tab.id, path, next),
		[setViewed, tab.id, workspaceId],
	);
	const toggleCollapsed = useCallback(
		(change: GitFileChange) => {
			const latest = useAppStore
				.getState()
				.tabsByWorkspace[workspaceId]?.find((candidate) => candidate.id === tab.id);
			const collapsed =
				(latest?.kind === "changes" ? latest.collapsed[change.path] : undefined) ??
				sectionCollapsedByDefault(change);
			setCollapsed(workspaceId, tab.id, { [change.path]: !collapsed });
		},
		[setCollapsed, tab.id, workspaceId],
	);
	const headerFocus = useRef<(() => void) | null>(null);
	useEffect(() => () => headerFocus.current?.(), []);
	const cancelHeaderFocus = () => {
		headerFocus.current?.();
		headerFocus.current = null;
	};
	const focusSectionHeader = (path: string) => {
		cancelHeaderFocus();
		headerFocus.current = focusWhenRevealed(() => {
			const section = Array.from(
				rootRef.current?.querySelectorAll<HTMLElement>('[data-testid="changes-section"]') ?? [],
			).find((candidate) => candidate.dataset.path === path);
			return (
				section?.querySelector<HTMLElement>('[data-testid="changes-section-toggle"]') ??
				section?.querySelector<HTMLElement>('[data-testid="changes-section-header"]')
			);
		});
	};
	const reveal = (path: string, commentId: string | undefined, focus: boolean) => {
		cancelHeaderFocus();
		focusNextCommentReveal(focus && commentId !== undefined);
		requestReveal(workspaceId, tab.id, path, commentId);
		if (focus && commentId === undefined) focusSectionHeader(path);
	};
	const goTo = (change: GitFileChange | undefined, focus: boolean) => {
		if (!change) return;
		cancelHeaderFocus();
		if (layout === "stacked") reveal(change.path, undefined, focus);
		else {
			setActivePath(workspaceId, tab.id, change.path);
			if (focus) focusSectionHeader(change.path);
		}
	};
	const step = (delta: number, focus = false) => goTo(files[currentIndex + delta], focus);
	const nextUnreviewed = (focus = false) => {
		const after = files.slice(currentIndex + 1).find((change) => !viewedSet.has(change.path));
		goTo(after ?? files.find((change) => !viewedSet.has(change.path)), focus);
	};
	const markViewedAndAdvance = (focus = false) => {
		if (!current) return;
		const wasViewed = viewedSet.has(current.path);
		setViewed(workspaceId, tab.id, current.path, !wasViewed);
		if (!wasViewed && layout === "single") step(1, focus);
	};
	const markAllViewed = () =>
		setViewed(
			workspaceId,
			tab.id,
			files.map((change) => change.path),
			true,
		);

	useEffect(() => {
		if (!status) return;
		const onKey = (event: KeyboardEvent) => {
			if (!ownsReviewShortcut(event, tab)) return;
			const local = keys.match(event);
			if (local === "review.nextFile") {
				event.preventDefault();
				step(1, true);
			} else if (local === "review.previousFile") {
				event.preventDefault();
				step(-1, true);
			} else if (local === "review.markViewed") {
				event.preventDefault();
				markViewedAndAdvance(true);
			} else if (local === "review.nextUnreviewed") {
				event.preventDefault();
				nextUnreviewed(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const targetLabel =
		scope.kind === "branch"
			? t("changes.review.versusBase", { ref: baseRef })
			: scope.kind === "uncommitted"
				? t("changes.review.worktree")
				: scope.kind === "turn"
					? t("changes.review.agentSnapshot")
					: scope.kind === "isolated"
						? t("changes.review.agentWorktree")
						: null;
	const showLargeNotice =
		layout === "stacked" && files.length > LARGE_SCOPE_FILES && !largeNoticeDismissed;

	return (
		<div ref={rootRef} data-testid="changes-review" className="flex h-full min-h-0 flex-col">
			<Toolbar
				data-testid="changes-review-toolbar"
				aria-label={t("changes.review.toolbar")}
				className="flex h-panel-header-row shrink-0 items-center gap-4 border-border-default border-b bg-container-header-bg px-12"
			>
				<span
					data-testid="changes-review-scope"
					className="flex min-w-0 shrink items-baseline gap-4 truncate tr-text-metadata"
				>
					<span className="text-text-default">{scopeLabel(t, scope, [], turns)}</span>
					{targetLabel ? <span className="truncate text-text-muted">{targetLabel}</span> : null}
				</span>
				{status ? (
					<span
						data-testid="changes-review-summary"
						className="flex min-w-0 shrink items-center gap-4 truncate tr-text-metadata text-text-muted"
					>
						<span>{t("changes.review.fileCount", { count: files.length })}</span>
						<DiffStatBadge added={totals.added} removed={totals.removed} />
						<span data-testid="changes-review-viewed-count">
							{t("changes.review.viewedCount", { viewed: viewedCount, total: files.length })}
						</span>
					</span>
				) : null}
				<span className="ml-auto flex shrink-0 items-center gap-4">
					<SendAllReviewsButton
						workspaceId={workspaceId}
						testid="changes-review-send"
						verb={t("changes.review.sendVerb")}
					/>
					{layout === "stacked" && files.length > 0 ? (
						<>
							<HeaderIconButton
								testid="changes-review-collapse-all"
								label={t("changes.review.collapseAll")}
								onClick={() =>
									setCollapsed(
										workspaceId,
										tab.id,
										Object.fromEntries(files.map((change) => [change.path, true])),
									)
								}
								icon={ChevronUp}
							/>
							<HeaderIconButton
								testid="changes-review-expand-all"
								label={t("changes.review.expandAll")}
								onClick={() =>
									setCollapsed(
										workspaceId,
										tab.id,
										Object.fromEntries(files.map((change) => [change.path, false])),
									)
								}
								icon={ChevronDown}
							/>
						</>
					) : null}
					{guideAvailable && layout === "stacked" && !mobile ? (
						<HeaderIconButton
							testid="changes-review-guide-toggle"
							label={guideOpen ? t("changes.review.hideGuide") : t("changes.review.showGuide")}
							active={guideOpen}
							onClick={() => setGuideHidden((hidden) => !hidden)}
							icon={Guide}
						/>
					) : null}
					{controls.whitespace ? (
						<HeaderIconButton
							testid="changes-review-toggle-whitespace"
							label={t("changes.review.hideWhitespace")}
							active={ignoreWhitespace}
							onClick={() => setIgnoreWhitespace(workspaceId, tab.id, !ignoreWhitespace)}
							icon={Pilcrow}
						/>
					) : null}
					{controls.lineWrap ? <DiffWrapToggle /> : null}
					{!mobile && controls.layout ? (
						<>
							<ToggleSegment
								testid="changes-review-toggle-split"
								label={t("changes.review.split")}
								active={view === "split"}
								onClick={() => {
									if (view !== "split") setView(workspaceId, tab.id, "split");
								}}
							/>
							<ToggleSegment
								testid="changes-review-toggle-inline"
								label={t("changes.review.inline")}
								active={view === "inline"}
								onClick={() => {
									if (view !== "inline") setView(workspaceId, tab.id, "inline");
								}}
							/>
							<span className="mx-4 h-16 w-px bg-border-default" />
						</>
					) : null}
					<ToggleSegment
						testid="changes-review-layout-stacked"
						label={t("changes.review.stacked")}
						active={layout === "stacked"}
						onClick={() => setLayout("stacked")}
					/>
					<ToggleSegment
						testid="changes-review-layout-single"
						label={t("changes.review.oneFile")}
						active={layout === "single"}
						onClick={() => setLayout("single")}
					/>
				</span>
			</Toolbar>
			{status === null && error !== null ? (
				<div data-testid="changes-review-error" className="flex flex-col items-start gap-4 p-12">
					<p className="tr-text-metadata text-feedback-error">
						{scopeGone ? error : t("changes.readFailed", { error })}
					</p>
					{scopeGone ? (
						<Button
							variant="ghost"
							size="s"
							data-testid="changes-review-all-changes"
							onClick={() =>
								useAppStore.getState().requestChangesView(workspaceId, null, { kind: "branch" })
							}
						>
							{t("changes.review.allChanges")}
						</Button>
					) : (
						<Button variant="ghost" size="s" data-testid="changes-review-retry" onClick={reload}>
							{t("common.retry")}
						</Button>
					)}
				</div>
			) : status === null ? (
				<LoadingRegion rows={8} className="p-12" />
			) : files.length === 0 ? (
				<p data-testid="changes-review-empty" className="p-12 tr-text-metadata text-text-muted">
					{t("changes.empty")}
				</p>
			) : (
				<div className="relative flex min-h-0 flex-1 flex-col">
					{(layout === "single" || handoffPath !== null) && current ? (
						<>
							<div
								data-testid="changes-review-walk"
								className="flex h-panel-header-row shrink-0 items-center gap-4 border-border-default border-b bg-container-header-bg px-12"
							>
								<HeaderIconButton
									testid="changes-review-prev"
									label={t("changes.review.previousFile")}
									shortcut={keys.caps("review.previousFile")}
									disabled={currentIndex === 0}
									onClick={() => step(-1)}
									icon={ChevronLeft}
								/>
								<span
									data-testid="changes-review-counter"
									className="tr-text-metadata tabular-nums text-text-muted"
								>
									{currentIndex + 1} / {files.length}
								</span>
								<HeaderIconButton
									testid="changes-review-next"
									label={t("changes.review.nextFile")}
									shortcut={keys.caps("review.nextFile")}
									disabled={currentIndex >= files.length - 1}
									onClick={() => step(1)}
									icon={ChevronRight}
								/>
								<Button
									variant="outline"
									size="s"
									iconLeft={Check}
									data-testid="changes-review-mark-viewed"
									aria-pressed={viewedSet.has(current.path)}
									selected={viewedSet.has(current.path)}
									onClick={() => markViewedAndAdvance()}
									className="ml-auto"
								>
									{viewedSet.has(current.path)
										? t("changes.review.viewed")
										: t("changes.review.markViewed")}
									<ReviewKey label={keys.label("review.markViewed")} />
								</Button>
							</div>
							<div
								ref={layout === "single" ? viewRef : undefined}
								data-focus-list={`changes-review:${tab.id}`}
								className="min-h-0 flex-1"
							>
								<ChangesFileSection
									key={current.path}
									workspaceId={workspaceId}
									tabId={tab.id}
									scope={scope}
									view={view}
									ignoreWhitespace={ignoreWhitespace}
									section={tab.sections[current.path]}
									keptList={tab.kept[current.path]}
									change={current}
									mode="single"
									collapsed={false}
									collapsedByDefault={false}
									viewed={viewedSet.has(current.path)}
									cache={cache}
									onToggleCollapsed={NOOP_TOGGLE}
									onSetViewed={setPathViewed}
								/>
							</div>
						</>
					) : null}
					{layout === "stacked" ? (
						<div
							className={
								handoffPath !== null ? "invisible absolute inset-0 flex" : "flex min-h-0 flex-1"
							}
						>
							{guideOpen ? (
								<ChangesReviewGuide
									tab={tab}
									files={files}
									guide={reviewGuide}
									comments={reviewComments}
									onReveal={reveal}
								/>
							) : null}
							<div
								ref={viewRef}
								data-focus-list={`changes-review:${tab.id}`}
								className="relative min-h-0 flex-1 bg-container-content-bg"
							>
								{showLargeNotice ? (
									<div
										data-testid="changes-review-large-notice"
										className="flex items-center gap-8 border-border-default border-b bg-feedback-info-subtle px-12 py-4 tr-text-metadata text-text-muted"
									>
										<span>{t("changes.review.largeNotice", { count: files.length })}</span>
										<button
											type="button"
											onClick={() => setLayout("single")}
											className="text-text-default underline-offset-2 hover:underline focus-visible:focus-ring"
										>
											{t("changes.review.switchToOneFile")}
										</button>
										<Button
											variant="ghost"
											size="s"
											onClick={() => setLargeNoticeDismissed(true)}
											className="ml-auto"
										>
											{t("common.dismiss")}
										</Button>
									</div>
								) : null}
								<Virtuoso<GitFileChange, ReviewListContext>
									ref={virtuoso}
									data={files}
									computeItemKey={(_index, change) => change.path}
									className="h-full min-h-0 [overflow-anchor:none]"
									increaseViewportBy={{ top: 200, bottom: 600 }}
									scrollerRef={attachScroller}
									onScroll={spyActiveSection}
									rangeChanged={spyActiveSection}
									totalListHeightChanged={onTotalListHeightChanged}
									itemContent={(_index, change) => (
										<ChangesFileSection
											workspaceId={workspaceId}
											tabId={tab.id}
											scope={scope}
											view={view}
											ignoreWhitespace={ignoreWhitespace}
											section={tab.sections[change.path]}
											keptList={tab.kept[change.path]}
											change={change}
											mode="stacked"
											collapsed={isCollapsed(change)}
											collapsedByDefault={sectionCollapsedByDefault(change)}
											viewed={viewedSet.has(change.path)}
											cache={cache}
											onToggleCollapsed={toggleCollapsed}
											onSetViewed={setPathViewed}
										/>
									)}
									context={{ tailHeight, fileCount: files.length }}
									components={REVIEW_LIST_COMPONENTS}
								/>
								<div
									data-testid="changes-review-triage"
									className="absolute inset-x-0 bottom-0 flex h-panel-header-row items-center gap-8 overflow-hidden whitespace-nowrap border-border-default border-t bg-container-header-bg px-12"
								>
									<span className="shrink-0 tr-text-metadata text-text-muted">
										{t("changes.review.progress", { viewed: viewedCount, total: files.length })}
									</span>
									<progress
										data-testid="changes-review-progress"
										aria-label={t("changes.review.progressLabel")}
										max={Math.max(files.length, 1)}
										value={viewedCount}
										className="h-4 w-120 min-w-0 shrink appearance-none overflow-hidden rounded-xs bg-control-bg-hovered accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-control-bg-hovered [&::-webkit-progress-value]:bg-primary"
									/>
									<span className="ml-auto flex shrink-0 items-center gap-4">
										<Button
											variant="outline"
											size="s"
											data-testid="changes-review-next-unreviewed"
											disabled={viewedCount >= files.length}
											onClick={() => nextUnreviewed()}
										>
											{t("changes.review.nextUnreviewed")}
											<ReviewKey label={keys.label("review.nextUnreviewed")} />
										</Button>
										<Button
											variant="outline"
											size="s"
											iconLeft={Check}
											data-testid="changes-review-mark-all"
											disabled={viewedCount >= files.length}
											onClick={markAllViewed}
										>
											{t("changes.review.markAllViewed")}
										</Button>
									</span>
								</div>
							</div>
						</div>
					) : null}
				</div>
			)}
		</div>
	);
}
