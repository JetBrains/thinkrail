import type { MessageKey } from "@thinkrail/locales";
import type { Translator } from "@thinkrail/locales/react";
import type { ComponentType, ReactNode } from "react";

export { languageFromPath, numArg, resultText, strArg } from "./toolHelpers";
export {
	type ParsedToolResultContent,
	parseToolResultContent,
	toolValueText,
} from "./toolResultContent";

export type ToolStatus = "running" | "done" | "error";

export type ToolPlacement = "dock" | "stub";

export interface ToolInteractionState<R = unknown> {
	response?: R | undefined;
	superseded: boolean;
	ended: boolean;
	accepting: boolean;
}

export interface ToolInteraction<R = unknown> {
	state: ToolInteractionState<R>;
	respond: (response: R) => Promise<void>;
	focusScope: object;
	prepareLayoutChange: (
		anchor: () => HTMLElement | null,
		provenance?: "user" | "automatic",
	) => () => void;
	focusComposer: () => void;
	focusTranscript: () => void;
	mayClaimFocus: () => boolean;
	landingChord: string;
	hostProtocol?: number | undefined;
	placement?: ToolPlacement | undefined;
}

export interface ToolRenderProps {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	result: unknown;
	status: ToolStatus;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
	streaming: boolean;
	interaction?: ToolInteraction | undefined;
}

export type ToolChrome = "card" | "bare";

export type ToolProminence = "routine" | "primary";

export type ToolWidth = "column" | "content";

export type ToolRenderer = (props: ToolRenderProps) => ReactNode;

export type ToolSummary = (props: ToolRenderProps, t: Translator) => string;

export type ComposerSuggestionsReader = (
	args: Record<string, unknown>,
	result: unknown,
) => readonly string[];

export interface ToolRegistrationOptions {
	summary?: ToolSummary;
	chrome?: ToolChrome;
	prominence?: ToolProminence;
	width?: ToolWidth;
	defaultExpanded?: boolean;
	interactive?: boolean;
	dock?: boolean;
	composerSuggestions?: ComposerSuggestionsReader;
}

export interface GlobalOverlayProps {
	isTextEntry: (target: EventTarget | null) => boolean;
	activeLayer: () => ParentNode;
	platform: string;
	onCommand: (listener: (id: string) => void) => () => void;
	matchCommand: (event: KeyboardEvent) => string | null;
	claimKeyboard: (active: boolean) => void;
}

export interface ExtensionChord {
	readonly code: string;
	readonly key: string;
	readonly mod?: boolean;
	readonly ctrl?: boolean;
	readonly alt?: boolean;
	readonly shift?: boolean;
}

export type ExtensionShortcutKey = ExtensionChord;

export interface ExtensionCommand {
	readonly id: string;
	readonly title: MessageKey;
	readonly scope?: string;
	readonly chords: readonly ExtensionChord[];
}

export interface ExtensionShortcut {
	readonly id: string;
	readonly title: MessageKey;
	readonly keys: readonly [ExtensionShortcutKey, ...ExtensionShortcutKey[]];
}

export type PanelScope = "project" | "session";

/** A place inside a chat: a message of the host's display projection, optionally a tool call in it. */
export interface PanelChatAnchor {
	messageIndex: number;
	anchorText: string;
	toolCallId?: string | undefined;
	/** The anchor is the nearest shown ancestor of what the panel points at; the chat says so. */
	approximate?: boolean | undefined;
}

export interface PanelChatTarget {
	projectId: string;
	workspaceId: string;
	sessionId: string;
	at?: PanelChatAnchor | undefined;
}

/** A recorded tool call for `PanelHost.renderToolCall`; `result` has the chat's `{ content, details }` shape. */
export interface PanelToolCall {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	result: unknown;
	status: "done" | "error";
}

export interface PanelHostScope {
	workspaceId: string;
	projectId: string;
}

export interface PanelHost {
	/** `extension.query` for this panel's own extension; rejects with the host's coded errors; an aborted signal rejects locally only. */
	query(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown>;
	openChat(target: PanelChatTarget): void;
	/** The view state this panel last saved for its tab (`saveViewState`), `undefined` the first time. */
	readonly viewState?: unknown;
	/** Keeps a JSON-like view state for this tab in the host, so a remount (the tab brought back) restores it. */
	saveViewState?(state: unknown): void;
	/**
	 * Opens, or focuses, another panel of this extension in a center tab of `scope`'s workspace; `title` names the tab.
	 * `intent` (JSON-like, not part of the tab's identity) is handed to that tab through its `onIntent`.
	 */
	openPanel(
		panel: string,
		params?: Readonly<Record<string, string>>,
		title?: string,
		intent?: unknown,
	): void;
	/** Takes the intents sent to this tab: those pending since it was asked to open, then each new one; returns the unsubscribe. */
	onIntent?(listener: (intent: unknown) => void): () => void;
	/** The chat's own renderer for the tool (edit → diff, bash → command and output), without chat chrome. */
	renderToolCall(call: PanelToolCall): ReactNode;
	/** Opens a workspace file in a center tab, at `line` when given; `path` is relative to the workspace. */
	openFile(workspaceId: string, path: string, line?: number): void;
	/** Reveals the Artifacts tool of `scope`'s workspace, where files an extension wrote there show; absent on a host without one. */
	openArtifacts?(): void;
	/** Asks the badges of this extension's panels again now, after the panel changed what they count. */
	refreshBadge?(): void;
	readonly scope: PanelHostScope;
	readonly hostProtocol: number | null;
	readonly hostApiVersion: number | undefined;
}

export interface PanelProps {
	host: PanelHost;
	params: Readonly<Record<string, string>>;
}

/** The panel's tab opens *for a chat*: from the chat's header, its tab's menu and the chat lists' menus. */
export interface PanelChatAction {
	/** The header's link beside the chat's usage figures; the panel's `title` where absent. */
	label?: MessageKey;
	/** The item in a chat's menus, worded as what it does. */
	menuLabel: MessageKey;
	/** The panel's params for that chat (never with `at`). */
	params: (chat: PanelChatTarget) => Readonly<Record<string, string>>;
	/**
	 * Sent to the opened tab through `onIntent`. Without it the tab is named after the chat; with it the tab
	 * keeps the panel's own title, since one tab (the same `params`) can serve every chat.
	 */
	intent?: (chat: PanelChatTarget) => unknown;
}

export type PanelBadgeTone = "error" | "warning" | "info";

/** What a badge query answers (other fields are ignored): the count, shown unless 0, in `tone`. */
export interface PanelBadgeValue {
	count: number;
	tone: PanelBadgeTone;
}

/**
 * A count on the panel's rail icon and chat action, for the project they open it in. The host asks
 * `query` of the extension's own server half with `{ projectId }`, now and then while the page is visible;
 * an answer that is not a `PanelBadgeValue` shows none.
 */
export interface PanelBadge {
	query: string;
	/** A plural key taking `{{count}}` ("3 findings to look at"): the badge's accessible text and tooltip. */
	label: MessageKey;
}

/** The panel's icon in the left rail, after the tools, in a workspace and on Project Home. */
export interface PanelRail {
	/** The icon's name and tooltip; the panel's `title` where absent. */
	label?: MessageKey;
	/** The id of one of the extension's global `commands`: its chord opens the panel instead of reaching the overlay. */
	command?: string;
}

export interface PanelDeclaration {
	title: MessageKey;
	/** Space-separated words the panel's entry points also match, translated like the title. */
	keywords?: MessageKey;
	icon: ComponentType<{ className?: string | undefined }>;
	scopes: readonly PanelScope[];
	chatAction?: PanelChatAction;
	/** A wide view: opening its tab hides the side and bottom panes once. */
	wide?: true;
	rail?: PanelRail;
	badge?: PanelBadge;
	load: () => Promise<{ default: ComponentType<PanelProps> }>;
}

export interface WebExtension {
	name: string;
	title?: MessageKey;
	description?: MessageKey;
	toolRenderers?: Record<string, { renderer: ToolRenderer; options?: ToolRegistrationOptions }>;
	globalOverlay?: ComponentType<GlobalOverlayProps>;
	commands?: readonly ExtensionCommand[];
	shortcuts?: readonly ExtensionShortcut[];
	panels?: Record<string, PanelDeclaration>;
}

export function defineWebExtension<T extends WebExtension>(extension: T): T {
	return extension;
}
