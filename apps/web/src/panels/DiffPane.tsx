import {
	RiCheckLine as Check,
	RiFileCopyLine as Copy,
	RiParagraph as Pilcrow,
	RiArrowGoBackLine as Revert,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import {
	DiffWrapToggle,
	RendererToggles,
	ResourcePreview,
	rendererImplementationKey,
} from "@thinkrail/resource-renderers";
import { withIconClass } from "@thinkrail/ui/button";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { useMemo, useState } from "react";
import { copyText, isPhoneViewport, usePhoneViewport } from "@/lib";
import type { DiffTab, FileComparisonTab, GitDiffTab } from "../store";
import { isFileComparison, selectDiffTabTargetRef, useAppStore } from "../store";
import { getTransport } from "../transport";
import { splitPath } from "./changesModel";
import { DiffSurfaceBody, useDiffSurface } from "./DiffSurface";
import { HeaderIconButton } from "./HeaderIconButton";
import { useResetViewStateOnImplementationChange } from "./resourcePane";
import { SendReviewButton } from "./SendReviewButton";
import { useLiveTabContent } from "./useLiveTabContent";
import { useResponsiveDiffView } from "./useResponsiveDiffView";

const CopiedCheck = withIconClass(Check, "text-feedback-success");

export function DiffPane({ tab }: { tab: DiffTab }) {
	return isFileComparison(tab) ? <FileComparisonPane tab={tab} /> : <GitDiffPane tab={tab} />;
}

function FileComparisonPane({ tab }: { tab: FileComparisonTab }) {
	const { before } = tab;
	const mobile = usePhoneViewport();
	const [viewRef, view] = useResponsiveDiffView(tab.view, mobile);
	const setTabRenderer = useAppStore((state) => state.setTabRenderer);
	const setDiffTabView = useAppStore((state) => state.setDiffTabView);
	const setTabViewState = useAppStore((state) => state.setTabViewState);
	return (
		<div
			ref={viewRef}
			data-testid="diff-pane"
			data-compare
			className="flex h-full min-h-0 flex-col"
		>
			<ResourcePreview
				workspaceId={tab.workspaceId}
				path={tab.path}
				before={before}
				rendererId={tab.rendererId}
				onRendererId={(rendererId) => setTabRenderer(tab.workspaceId, tab.id, rendererId)}
				layout={view === "inline" ? "unified" : "split"}
				onLayout={(layout) => {
					const next = layout === "unified" ? "inline" : "split";
					if (next !== view) setDiffTabView(tab.id, next);
				}}
				viewState={tab.viewState}
				onViewState={(viewState) => setTabViewState(tab.workspaceId, tab.id, viewState)}
				leading={
					<span
						data-testid="diff-path"
						title={`${before} → ${tab.path}`}
						className="truncate tr-code-text text-text-muted"
					>
						{before} → {tab.path}
					</span>
				}
				className="h-full"
			/>
		</div>
	);
}

function GitDiffPane({ tab }: { tab: GitDiffTab }) {
	const t = useT();
	const setTabRenderer = useAppStore((state) => state.setTabRenderer);
	const setDiffTabView = useAppStore((state) => state.setDiffTabView);
	const setDiffTabIgnoreWhitespace = useAppStore((state) => state.setDiffTabIgnoreWhitespace);
	const [copied, setCopied] = useState(false);
	const targetRef = useAppStore((state) => selectDiffTabTargetRef(state, tab));

	const { reload } = useLiveTabContent(
		tab,
		{
			read: () =>
				getTransport().request("git.diffFile", {
					workspaceId: tab.workspaceId,
					path: tab.path,
					scope: tab.scope,
				}),
			applyFresh: ({ original, modified, meta, originalOid }, tick) =>
				useAppStore
					.getState()
					.updateDiffTabContent(
						tab.workspaceId,
						tab.id,
						original,
						modified,
						meta,
						originalOid,
						tick,
						targetRef,
					),
			keepCurrent: (tick) =>
				useAppStore
					.getState()
					.updateDiffTabContent(
						tab.workspaceId,
						tab.id,
						tab.original,
						tab.modified,
						tab.meta,
						tab.originalOid,
						tick,
						tab.loadedTarget,
					),
		},
		targetRef,
		tab.loadedTarget,
	);

	const content = useMemo(
		() => ({
			original: tab.original,
			modified: tab.modified,
			meta: tab.meta,
			originalOid: tab.originalOid,
		}),
		[tab.meta, tab.modified, tab.original, tab.originalOid],
	);
	const surface = useDiffSurface({
		workspaceId: tab.workspaceId,
		path: tab.path,
		scope: tab.scope,
		content,
		rendererId: tab.rendererId,
		reload,
	});
	const { renderer, candidates, implementationKey, mobile, hunkActions } = surface;
	useResetViewStateOnImplementationChange(tab.workspaceId, tab.id, implementationKey);

	const [viewRef, view] = useResponsiveDiffView(tab.view, mobile);
	const ignoreWhitespace = tab.ignoreWhitespace ?? false;
	const { dir, base } = splitPath(tab.path);
	const copy = async () => {
		if (!(await copyText(tab.modified))) return;
		setCopied(true);
		setTimeout(() => setCopied(false), 1500);
	};
	const saveViewState = (state: unknown) => {
		const current = useAppStore
			.getState()
			.tabsByWorkspace[tab.workspaceId]?.find((candidate) => candidate.id === tab.id);
		if (
			current?.kind === "diff" &&
			(current.rendererId === undefined || current.rendererId === renderer.id) &&
			rendererImplementationKey(renderer.id, isPhoneViewport()) === implementationKey
		) {
			useAppStore.getState().setTabViewState(tab.workspaceId, tab.id, state);
		}
	};

	return (
		<div ref={viewRef} data-testid="diff-pane" className="flex h-full min-h-0 flex-col">
			<Toolbar
				data-testid="diff-view-toggle"
				aria-label={t("panels.diffPane.viewMode")}
				className="flex h-panel-header-row shrink-0 items-center gap-4 border-border-default border-b bg-container-header-bg px-12"
			>
				<span
					data-testid="diff-path"
					title={tab.path}
					className="mr-auto flex min-w-0 items-baseline tr-code-text"
				>
					{dir ? (
						<span data-testid="diff-path-dir" className="min-w-0 shrink truncate text-text-muted">
							{dir}
						</span>
					) : null}
					<span
						data-testid="diff-path-base"
						className="max-w-full shrink-0 truncate text-text-muted"
					>
						{base}
					</span>
				</span>
				<SendReviewButton workspaceId={tab.workspaceId} path={tab.path} />
				{hunkActions ? (
					<HeaderIconButton
						testid="diff-revert-file"
						label={t("panels.diffPane.revertFile")}
						onClick={() => void hunkActions.revertFile()}
						icon={Revert}
					/>
				) : null}
				{renderer.capabilities.whitespace ? (
					<HeaderIconButton
						testid="diff-toggle-whitespace"
						label={t("panels.diffPane.hideWhitespace")}
						active={ignoreWhitespace}
						onClick={() => setDiffTabIgnoreWhitespace(tab.id, !ignoreWhitespace)}
						icon={Pilcrow}
					/>
				) : null}
				{renderer.capabilities.copy ? (
					<HeaderIconButton
						testid="diff-copy"
						label={t("panels.diffPane.copyContents")}
						onClick={() => void copy()}
						icon={copied ? CopiedCheck : Copy}
					/>
				) : null}
				{renderer.capabilities.lineWrap ? <DiffWrapToggle /> : null}
				<RendererToggles
					candidates={candidates}
					renderer={renderer}
					onRendererId={(rendererId) => setTabRenderer(tab.workspaceId, tab.id, rendererId)}
					layout={{
						value: view === "inline" ? "unified" : "split",
						onChange: (layout) => {
							const next = layout === "unified" ? "inline" : "split";
							if (next !== view) setDiffTabView(tab.id, next);
						},
					}}
				/>
			</Toolbar>
			<DiffSurfaceBody
				surface={surface}
				view={view}
				ignoreWhitespace={ignoreWhitespace}
				viewState={tab.viewState}
				onViewState={saveViewState}
				onSelectRenderer={(rendererId) => setTabRenderer(tab.workspaceId, tab.id, rendererId)}
			/>
		</div>
	);
}
