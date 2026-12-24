import type { Theme } from "@pierre/highlights";
import type { ResourceMeta } from "@thinkrail/contracts";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { createContext, useContext } from "react";
import type ReactMarkdown from "react-markdown";
import type { ResourceEnvironment, SurfaceReview } from "./registry";

type ReactMarkdownProps = ComponentProps<typeof ReactMarkdown>;

export type MarkdownRehypePlugins = ReactMarkdownProps["rehypePlugins"];

export interface ResourceMarkdownProps {
	text: string;
	className?: string;
	remarkPlugins?: ReactMarkdownProps["remarkPlugins"];
	rehypePlugins?: MarkdownRehypePlugins;
	urlTransform?: ReactMarkdownProps["urlTransform"];
	components?: ReactMarkdownProps["components"];
}

export type ResourceMarkdown = ComponentType<ResourceMarkdownProps>;

export interface ResourceCodeLanguage {
	id: string;
	extensions: readonly string[];
	aliases: readonly string[];
	filenames?: readonly string[];
}

export interface ResourceCodeHost {
	languages: readonly ResourceCodeLanguage[];
	languageId(value: string): string | null;
	editorTheme(
		readVariable: (name: string) => string,
	): Pick<editor.IStandaloneThemeData, "rules" | "colors">;
	pierreTheme: Theme;
}

export interface ResourceScope {
	workspaceId: string;
	sessionId?: string | undefined;
}

export interface ResourceReviewSendProps {
	workspaceId: string;
	paths: readonly string[];
	sessionId?: string | undefined;
}

export interface ResourceFileReviewProps {
	workspaceId: string;
	path: string;
	kind: "inline" | "diff";
	sessionId?: string | undefined;
	children: (review: SurfaceReview | undefined) => ReactNode;
}

export interface ResourceOpenInBrowserProps {
	workspaceId: string;
	path: string;
}

export interface ResourceHost {
	markdown: ResourceMarkdown;
	code: ResourceCodeHost;
	bytesUrl(workspaceId: string, path: string, oid?: string | null): string;
	openFile(workspaceId: string, path: string, options?: { keep?: boolean }): void;
	openComparison(workspaceId: string, before: string, path: string): void;
	readFile(
		workspaceId: string,
		path: string,
	): Promise<{ content: string; meta?: ResourceMeta | undefined }>;
	subscribeFileChanges(
		workspaceId: string,
		onChange: (paths: readonly string[] | null) => void,
	): () => void;
	FileReview: ComponentType<ResourceFileReviewProps>;
	ReviewSend: ComponentType<ResourceReviewSendProps>;
	OpenInBrowser?: ComponentType<ResourceOpenInBrowserProps>;
	FileActions?: ComponentType<ResourceOpenInBrowserProps>;
}

export type MarkdownOutlineSide = "left" | "right";

export interface ResourcePreferences {
	fileLineWidth: number;
	fileLineWidthBounded: boolean;
	diffWrapLines: boolean;
	setDiffWrapLines: (wrap: boolean) => void;
	markdownOutlineVisible: boolean | null;
	setMarkdownOutlineVisible: (visible: boolean) => void;
	markdownOutlineSide: MarkdownOutlineSide;
}

const ResourceHostContext = createContext<ResourceHost | null>(null);
const ResourcePreferencesContext = createContext<ResourcePreferences | null>(null);
const ResourceEnvironmentContext = createContext<ResourceEnvironment | null>(null);
const ResourceScopeContext = createContext<ResourceScope | null>(null);

export const ResourceHostProvider = ResourceHostContext.Provider;
export const ResourcePreferencesProvider = ResourcePreferencesContext.Provider;
export const ResourceEnvironmentProvider = ResourceEnvironmentContext.Provider;
export const ResourceScopeProvider = ResourceScopeContext.Provider;

export function useOptionalResourceHost(): ResourceHost | null {
	return useContext(ResourceHostContext);
}

export function useExtensionResourceHost() {
	const host = useOptionalResourceHost();
	if (!host) return null;
	const { markdown, openFile, openComparison } = host;
	return { markdown, openFile, openComparison };
}

export function useResourceHost(): ResourceHost {
	const host = useContext(ResourceHostContext);
	if (!host) throw new Error("Resource renderers need a ResourceHostProvider");
	return host;
}

export function useResourcePreferences(): ResourcePreferences {
	const preferences = useContext(ResourcePreferencesContext);
	if (!preferences) throw new Error("Resource renderers need a ResourcePreferencesProvider");
	return preferences;
}

export function useResourceScope(): ResourceScope | null {
	return useContext(ResourceScopeContext);
}

export function useFocusHome(): boolean {
	return useContext(ResourceEnvironmentContext)?.focusHome === true;
}

export function useResourceEnvironment(): ResourceEnvironment {
	const environment = useContext(ResourceEnvironmentContext);
	if (!environment) throw new Error("Resource renderers need a ResourceEnvironmentProvider");
	return environment;
}
