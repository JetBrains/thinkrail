import { RiFullscreenLine as Fullscreen, RiArrowRightUpLine as OpenTab } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@thinkrail/ui/dialog";
import { ToolbarRoving } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import { useOptionalResourceHost, useResourceScope } from "../host";
import type { FrameFocus } from "../registry";
import { ResourcePreview, type ResourcePreviewLayout } from "./ResourcePreview";

export interface FramedResourcePreviewProps {
	path: string;
	before?: string | undefined;
	title: string;
	frameClassName: string;
	compact?: boolean | undefined;
	frameFocus?: FrameFocus | undefined;
	testIdPrefix: string;
	onFullscreen?: (() => void) | undefined;
}

export function FramedResourcePreview({
	path,
	before,
	title,
	frameClassName,
	compact,
	frameFocus,
	testIdPrefix,
	onFullscreen,
}: FramedResourcePreviewProps) {
	const t = useT();
	const host = useOptionalResourceHost();
	const workspaceId = useResourceScope()?.workspaceId;
	const [rendererId, setRendererId] = useState<string | undefined>(undefined);
	const [layout, setLayout] = useState<ResourcePreviewLayout>("split");
	const [viewState, setViewState] = useState<unknown>(undefined);
	const [fullscreen, setFullscreen] = useState(false);
	if (!host || !workspaceId) return null;
	const openTab = () =>
		before === undefined
			? host.openFile(workspaceId, path, { keep: true })
			: host.openComparison(workspaceId, before, path);
	const openTabAction = (
		<IconButton
			icon={OpenTab}
			label={t(before === undefined ? "viewer.preview.openInTab" : "viewer.preview.openDiffInTab")}
			data-testid={`${testIdPrefix}-open-tab`}
			tabIndex={0}
			onClick={openTab}
		/>
	);
	const shared = {
		path,
		before,
		rendererId,
		onRendererId: setRendererId,
		viewState,
		onViewState: setViewState,
	};
	return (
		<>
			<ResourcePreview
				{...shared}
				compact={compact}
				frameFocus={frameFocus}
				className={cn("rounded-sm border border-border-default", frameClassName)}
				actions={
					<>
						{openTabAction}
						<IconButton
							icon={Fullscreen}
							label={t("viewer.preview.fullScreen")}
							data-testid={`${testIdPrefix}-fullscreen`}
							tabIndex={0}
							onClick={onFullscreen ?? (() => setFullscreen(true))}
						/>
					</>
				}
			/>
			<Dialog open={fullscreen} onOpenChange={setFullscreen}>
				<DialogContent
					data-testid={`${testIdPrefix}-fullscreen-dialog`}
					className="h-[90vh] w-[95vw] max-w-[95vw] gap-8"
				>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
					</DialogHeader>
					{fullscreen ? (
						<ToolbarRoving value>
							<ResourcePreview
								{...shared}
								compact={false}
								layout={layout}
								onLayout={setLayout}
								className="min-h-0 flex-1 rounded-sm border border-border-default"
								actions={openTabAction}
							/>
						</ToolbarRoving>
					) : null}
				</DialogContent>
			</Dialog>
		</>
	);
}
