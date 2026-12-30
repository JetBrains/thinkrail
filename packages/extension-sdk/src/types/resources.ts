import * as resources from "@thinkrail/resource-renderers";
import type { ComponentType, ReactNode } from "react";

export type ResourcePreviewLayout = "split" | "unified";

export type HtmlViewport = "desktop" | "tablet" | "phone" | "responsive";

export type FrameFocus = "auto" | "manual";

export interface ResourceReveal {
	line: number;
	column?: number;
	length?: number;
	tick: number;
}

export interface DiffSideLabels {
	original: string;
	modified: string;
}

export interface ResourcePreviewProps {
	path: string;
	before?: string | undefined;
	workspaceId?: string | undefined;
	rendererId?: string | undefined;
	onRendererId?: ((rendererId: string) => void) | undefined;
	layout?: ResourcePreviewLayout | undefined;
	onLayout?: ((layout: ResourcePreviewLayout) => void) | undefined;
	viewState?: unknown;
	onViewState?: ((viewState: unknown) => void) | undefined;
	reveal?: ResourceReveal | undefined;
	leading?: ReactNode;
	actions?: ReactNode;
	className?: string | undefined;
	compact?: boolean | undefined;
	htmlViewport?: HtmlViewport | undefined;
	frameFocus?: FrameFocus | undefined;
	sideLabels?: DiffSideLabels | undefined;
	reviewable?: boolean | undefined;
}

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

export interface ResourceScope {
	workspaceId: string;
	sessionId?: string | undefined;
}

export interface ResourceMarkdownProps {
	text: string;
	className?: string;
}

export interface ResourceHost {
	markdown: ComponentType<ResourceMarkdownProps>;
	openFile(workspaceId: string, path: string, options?: { keep?: boolean }): void;
	openComparison(workspaceId: string, before: string, path: string): void;
}

export const ResourcePreview: (props: ResourcePreviewProps) => ReactNode =
	resources.ResourcePreview;
export const FramedResourcePreview: (props: FramedResourcePreviewProps) => ReactNode =
	resources.FramedResourcePreview;
export const useResourceScope: () => ResourceScope | null = resources.useResourceScope;
export const useOptionalResourceHost: () => ResourceHost | null =
	resources.useExtensionResourceHost;
export const HtmlViewportSwitch: ComponentType<{
	viewport: HtmlViewport;
	onViewport(viewport: HtmlViewport): void;
}> = resources.HtmlViewportSwitch;
export const outputFileLabel: (path: string) => { name: string; type: string | null } =
	resources.outputFileLabel;
export const outputFileIcon: (path: string) => ComponentType<{ className?: string | undefined }> =
	resources.outputFileIcon;
export const MermaidView: ComponentType<{ source: string; title?: string; fallback?: ReactNode }> =
	resources.MermaidView;
export const Collapsible: ComponentType<{ id: string; text: string; children: ReactNode }> =
	resources.Collapsible;
export const ToolFileLink: ComponentType<{
	path: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
	disabled?: boolean;
	className?: string;
}> = resources.ToolFileLink;
