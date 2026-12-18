import {
	RiArrowUpLine as ArrowUp,
	RiArrowDownSLine as ChevronDown,
	RiCollapseDiagonalLine as CollapseField,
	RiCornerDownLeftLine as EnterKey,
	RiExpandDiagonalLine as ExpandField,
	RiEyeLine as Eye,
	RiEyeFill as EyeFill,
	RiFileLine as FileIcon,
	RiFolderLine as FolderIcon,
	RiHistoryLine as History,
	RiSparkling2Line as Sparkles,
	RiStopFill as StopFill,
	RiFontSize as ToolbarIcon,
} from "@remixicon/react";
import type { ComposerGrowthLimit, ThinkingLevel, WireModel } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { canFocus } from "@thinkrail/ui/focus";
import { hasPlatformModifier, isImeComposing, keyCap } from "@thinkrail/ui/keyboard";
import { Keycaps } from "@thinkrail/ui/keycaps";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import {
	type FocusEvent,
	forwardRef,
	type MouseEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { LOCAL_KEY_DEFAULTS } from "@/keybindings";
import {
	applyTemplateSlotEdit,
	beginTemplateSlotSession,
	highlightSegments,
	type ParsedTemplate,
	promptTintClass,
	replaceSlashArgument,
	type SlashCommandItem,
	SlashCommandMenu,
	type SlotHighlightState,
	type SlotSegment,
	selectedSlashCommandValue,
	slashArgument,
	slashArgumentTint,
	slashCommandQuery,
	stepTemplateSlotSession,
	TemplateSlotHint,
	type TemplateSlotSessionState,
	useArgumentCompletion,
	useSlashCommandCompletion,
} from "@/prompt";
import { DICTATION_EVENT } from "@/speech";
import type { ComposerChip, PromptFile } from "@/store";
import { withoutSentDraft } from "./attachments";
import { ComposerCodeHeader } from "./ComposerCodeHeader";
import { ComposerFormatBar } from "./ComposerFormatBar";
import { ComposerPasteBar } from "./ComposerPasteBar";
import { ComposerPreview } from "./ComposerPreview";
import { ComposerTableBar } from "./ComposerTableBar";
import {
	activeMention,
	type ComposerDraft,
	editDraft,
	finalizeDraft,
	restoreDraft,
	trackTemplateChips,
} from "./composerDraft";
import type { ComposerFormat, ComposerFormatState } from "./composerFormat";
import {
	FOOTER_LINE,
	ICON_COMPACT,
	ISLAND,
	ISLAND_OFFSTAGE,
	ISLAND_OFFSTAGE_XS,
	PICKER_BUBBLE,
	PICKER_BUBBLE_WIDTH,
	PICKER_MIN_WIDTH,
	SEND_COMPACT,
	TOOLBAR_DIVIDER,
	TOOLBAR_GROUP,
	WIDE_ONLY,
} from "./composerGeometry";
import {
	type ComposerSnapshot,
	closesComposerLayer,
	inertOutside,
	nextLayerStop,
	strayLayerKey,
} from "./composerLayer";
import type { ComposerTableAction } from "./composerTableEdit";
import { FileChip } from "./FileChip";
import type { BubblePlacement } from "./IslandBubbles";
import {
	LiveActivity,
	type RoundOutcome,
	RoundOutcomeFlash,
	type StreamStatus,
} from "./LiveActivity";
import {
	ModelEffortPicker,
	type ModelEffortPickerHandle,
	type ModelSelection,
} from "./ModelEffortPicker";
import { isModelCommand, parseModelCommand } from "./nativeCommands";
import { PullRequestCompletionMenu } from "./PullRequestCompletionMenu";
import {
	AttachFilesButton,
	attachmentPasteDropHandlers,
	type PromptChipsHandle,
	PromptImageChips,
	type PromptImagesOwner,
	usePromptImages,
} from "./promptImages";
import { isPullRequestArgumentComplete, pullRequestReferenceOf } from "./pullRequestArguments";
import type { PullRequestCompletion } from "./pullRequestCompletion";
import { composerShiftTabOut, composerTranscriptStep } from "./transcriptNavigation";
import type { ChatAttachment } from "./types";
import { type ComposerHighlight, useComposerEditor } from "./useComposerEditor";
import type { ModelPreferences } from "./useModelPreferences";

export type SubmitBehavior = "send" | "steer" | "followUp" | "interrupt";

export type ComposerSubmitDisposition = { accepted: true } | { accepted: false; reason: string };

export interface ComposerUpload {
	signal: AbortSignal;
	onCopied: (id: string, path: string) => void;
}

const COMPOSER_EDITOR_LIMIT_CLASS = {
	compact: "max-h-[calc(6lh+var(--space-8)+var(--space-8))]",
	roomy: "max-h-[calc(10lh+var(--space-8)+var(--space-8))]",
	"half-chat":
		"max-h-[calc(50cqh-var(--space-16)-var(--space-16)-var(--space-4)-var(--space-4)-var(--space-4)-var(--space-4))]",
} satisfies Record<ComposerGrowthLimit, string>;

const COMPACT_ONLY = "@md:hidden";

const SEGMENT =
	"flex items-center gap-4 transition-colors focus-visible:focus-ring disabled:pointer-events-none";

const SEND_PILL = cn("flex shrink-0 items-stretch rounded-full transition-colors", FOOTER_LINE);
const SEND_PILL_ARMED = "bg-control-primary-bg text-control-primary-text";
const SEND_PILL_INERT = "bg-control-bg-selected text-control-disabled-text";
const SEND_MAIN = cn(SEGMENT, "rounded-full pl-12");
const SEND_MORE = cn(SEGMENT, "rounded-r-full pr-8 pl-2");
const KEYCAP = "flex h-16 min-w-16 items-center justify-center rounded-xs bg-on-primary-soft px-2";

const COMPOSER_CONTROLS =
	"a,button,input,label,select,[contenteditable],[role='button'],[role='menuitem'],[role='option'],[data-composer-preview],[data-composer-history]";

function isComposerDeadZone(
	{ button, target }: MouseEvent<HTMLElement>,
	shell: HTMLElement | null,
) {
	return (
		button === 0 &&
		target instanceof Element &&
		shell?.contains(target) === true &&
		!target.closest(COMPOSER_CONTROLS)
	);
}

export function isComposerCollapsed({
	collapsible,
	holdOpen,
	opened,
	empty,
}: {
	collapsible: boolean;
	holdOpen: boolean;
	opened: boolean;
	empty: boolean;
}): boolean {
	return collapsible && !holdOpen && !opened && empty;
}

export interface FooterFit {
	ownRow: boolean;
	compactPicker: boolean;
}

export function footerFit({
	available,
	bubbles,
	controls,
	space,
}: {
	available: number;
	bubbles: number;
	controls: number;
	space: number;
}): FooterFit {
	const beside = available - controls - space;
	const rest = bubbles > 0 ? beside - bubbles - space : beside;
	if (rest >= PICKER_MIN_WIDTH) return { ownRow: false, compactPicker: false };
	if (bubbles === 0 || rest >= PICKER_BUBBLE_WIDTH) return { ownRow: false, compactPicker: true };
	return { ownRow: true, compactPicker: beside < PICKER_MIN_WIDTH };
}

const FULL_FOOTER: FooterFit = { ownRow: false, compactPicker: false };

export function islandNeedsOwnRow({
	available,
	model,
	bubbles,
	space,
	island,
}: {
	available: number;
	model: number;
	bubbles: number;
	space: number;
	island: number;
}): boolean {
	return bubbles > 0 && model + bubbles + 2 * space + island > available;
}

const stopFocus = (event: FocusEvent) => event.stopPropagation();

function horizontalChrome(style: CSSStyleDeclaration): number {
	return [
		style.borderLeftWidth,
		style.borderRightWidth,
		style.paddingLeft,
		style.paddingRight,
	].reduce((sum, value) => sum + Number.parseFloat(value), 0);
}

function contentWidth(element: HTMLElement): number {
	return element.getBoundingClientRect().width - horizontalChrome(getComputedStyle(element));
}

function flexItems(element: Element): Element[] {
	return [...element.children].flatMap((child) =>
		getComputedStyle(child).display === "contents" ? flexItems(child) : [child],
	);
}

const ISLAND_FACE = "[data-island-face]";

const laidOut = (element: Element) => element.getClientRects().length > 0;
const offstage = (element: Element) => getComputedStyle(element).position === "absolute";

function floorWidth(element: Element): number {
	const { flexShrink, minWidth } = getComputedStyle(element);
	return flexShrink === "0"
		? element.getBoundingClientRect().width
		: Number.parseFloat(minWidth) || 0;
}

function layoutGap(element: Element): number {
	let parent = element.parentElement;
	while (parent && getComputedStyle(parent).display === "contents") parent = parent.parentElement;
	return parent ? Number.parseFloat(getComputedStyle(parent).columnGap) || 0 : 0;
}

function islandWidth(shell: HTMLElement): number {
	const style = getComputedStyle(shell);
	const items = flexItems(shell).filter((item) => laidOut(item) && !offstage(item));
	let width =
		horizontalChrome(style) +
		items.reduce((sum, item) => sum + floorWidth(item), 0) +
		(Number.parseFloat(style.columnGap) || 0) * Math.max(0, items.length - 1);
	const faces = { focused: 0, unfocused: 0 };
	for (const element of shell.querySelectorAll<HTMLElement>(ISLAND_FACE)) {
		if (!laidOut(element)) continue;
		const share = floorWidth(element) + layoutGap(element);
		const face = element.dataset.islandFace;
		if (face === "focused" || face === "unfocused") {
			faces[face] += share;
			if (!offstage(element)) width -= share;
		} else if (offstage(element)) width += share;
	}
	return width + Math.max(faces.focused, faces.unfocused);
}

function unwrappedWidth(element: HTMLElement): number {
	const widths = flexItems(element)
		.map((item) => item.getBoundingClientRect().width)
		.filter((width) => width > 0);
	const gap = Number.parseFloat(getComputedStyle(element).columnGap) || 0;
	return widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
}

function useFooterFit(
	active: boolean,
	shellRef: { current: HTMLElement | null },
	bubblesRef: { current: HTMLElement | null },
	controlsRef: { current: HTMLElement | null },
): FooterFit {
	const [fit, setFit] = useState(FULL_FOOTER);
	useLayoutEffect(() => {
		const shell = shellRef.current;
		const bubbles = bubblesRef.current;
		const controls = controlsRef.current;
		if (!active || !shell || !controls) return;
		const measure = () => {
			const next = footerFit({
				available: contentWidth(shell),
				bubbles: bubbles?.getBoundingClientRect().width ?? 0,
				controls: unwrappedWidth(controls),
				space: Number.parseFloat(getComputedStyle(controls).marginLeft),
			});
			setFit((prev) =>
				prev.ownRow === next.ownRow && prev.compactPicker === next.compactPicker ? prev : next,
			);
		};
		measure();
		const observer = new ResizeObserver(measure);
		for (const element of [shell, bubbles, controls]) if (element) observer.observe(element);
		return () => observer.disconnect();
	}, [active, shellRef, bubblesRef, controlsRef]);
	return active ? fit : FULL_FOOTER;
}

function useIslandRow(
	active: boolean,
	rowRef: { current: HTMLElement | null },
	modelRef: { current: HTMLElement | null },
	bubblesRef: { current: HTMLElement | null },
	shellRef: { current: HTMLElement | null },
): boolean {
	const [ownRow, setOwnRow] = useState(false);
	useLayoutEffect(() => {
		const row = rowRef.current;
		const bubbles = bubblesRef.current;
		const shell = shellRef.current;
		if (!active || !row || !bubbles || !shell) return;
		const measure = () =>
			setOwnRow(
				islandNeedsOwnRow({
					available: contentWidth(row),
					model: modelRef.current?.getBoundingClientRect().width ?? 0,
					bubbles: bubbles.getBoundingClientRect().width,
					space: Number.parseFloat(getComputedStyle(row).columnGap) || 0,
					island: islandWidth(shell),
				}),
			);
		measure();
		const observer = new ResizeObserver(measure);
		for (const element of [row, bubbles, modelRef.current, ...shell.querySelectorAll(ISLAND_FACE)])
			if (element) observer.observe(element);
		return () => observer.disconnect();
	});
	return active && ownRow;
}

function isIslandPress({ button, target }: MouseEvent<HTMLElement>, shell: HTMLElement | null) {
	return button === 0 && target instanceof Element && shell?.contains(target) === true;
}

function isChipPress({ target }: MouseEvent<HTMLElement>, gutter: HTMLElement | null | undefined) {
	return (
		target instanceof Element && target.closest("button") !== null && !gutter?.contains(target)
	);
}

const FORMAT_KEYS: Readonly<Record<string, ComposerFormat>> = {
	"composer.bold": "strong",
	"composer.italic": "em",
	"composer.strikethrough": "strike",
	"composer.inlineCode": "code",
	"composer.link": "link",
};

const STREAMING_SEND_MODES = [
	{
		behavior: "steer" as const,
		name: "chat.composer.mode.steer",
		meaning: "chat.composer.mode.steerMeaning",
		command: null,
		testid: "send-mode-steer",
	},
	{
		behavior: "followUp" as const,
		name: "chat.composer.mode.queue",
		meaning: "chat.composer.mode.queueMeaning",
		command: "composer.followUp",
		testid: "send-mode-queue",
	},
	{
		behavior: "interrupt" as const,
		name: "chat.composer.mode.interrupt",
		meaning: "chat.composer.mode.interruptMeaning",
		command: "composer.interrupt",
		testid: "send-mode-interrupt",
	},
] satisfies {
	behavior: SubmitBehavior;
	name: MessageKey;
	meaning: MessageKey;
	command: string | null;
	testid: string;
}[];

export interface MentionCandidate {
	path: string;
	name: string;
	kind: "file" | "dir";
}

function withOffsets(segments: SlotSegment[]): (SlotSegment & { start: number })[] {
	let offset = 0;
	return segments.map((seg) => {
		const start = offset;
		offset += seg.text.length;
		return { ...seg, start };
	});
}

function highlightTint(state: SlotHighlightState): string {
	switch (state) {
		case "unfilled":
			return "rounded-xs bg-primary-soft";
		case "active":
			return "rounded-xs bg-primary-muted";
		case "filled":
			return "rounded-xs bg-primary-subtle";
		case "plain":
			return "";
	}
}

interface ComposerProps {
	value: string;
	chips: readonly ComposerChip[];
	onChange: (value: string, chips?: readonly ComposerChip[]) => void;
	readDraft: () => ComposerDraft;
	imageOwner?: PromptImagesOwner;
	acceptsFiles: boolean;
	onAttachmentNotice: (message: string) => void;
	isStreaming: boolean;
	awaitingResponse: boolean;
	growthLimit: ComposerGrowthLimit;
	commands: SlashCommandItem[];
	submissionCommands: readonly SlashCommandItem[];
	templatePending: boolean;
	mentionCandidates: MentionCandidate[];
	recentPrompts: string[];
	models: WireModel[];
	modelsRefreshing: boolean;
	onRefreshModels: (force: boolean) => void;
	currentModel: WireModel | null;
	thinkingLevel: ThinkingLevel;
	modelPreferences: ModelPreferences;
	onMentionQuery: (query: string | null) => void;
	onSlashActive: (active: boolean) => void;
	onSelectModel: (selection: ModelSelection) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSubmit: (
		submitted: ComposerDraft,
		attachments: ChatAttachment[],
		behavior: SubmitBehavior,
		files: PromptFile[],
		upload: ComposerUpload,
	) => ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>;
	onAbort: () => void;
	onEnterTranscript?: () => void;
	onShiftTabOut?: () => boolean;
	onScrollTranscript?: (direction: -1 | 1) => void;
	onHistoryOpen?: () => void;
	onPickTemplate?: (name: string) => void;
	onManageTemplates?: () => void;
	templatesEmpty?: boolean;
	/** The pull requests a `/<command> <argument>` draft offers, when its command declares a PR argument. */
	pullRequests?: PullRequestCompletion | null;
	/** One line above the pull-request filters (the chat says where a review would run). */
	pullRequestNotice?: string;
	collapsible?: boolean;
	holdOpen?: boolean;
	focusKeys?: readonly string[];
	activity?: StreamStatus | null;
	activityPreview?: ReactNode;
	outcome?: RoundOutcome | null;
	background?: (placement: BubblePlacement, opensDown: boolean) => ReactNode;
	placement?: "bottom" | "header";
	liveMarkdown?: boolean;
	toolbar?: boolean;
	onToolbarChange?: (shown: boolean) => void;
	history?: (side: "above" | "below") => ReactNode;
}

interface FieldReturn {
	readonly opened: boolean;
	readonly snapshot: ComposerSnapshot | null;
	readonly focus: HTMLElement | null;
}

export interface ComposerHandle {
	insertText: (text: string) => void;
	insertAtCaret: (text: string) => void;
	applyEdit: (kind: "replace" | "paste", text: string, chips?: readonly ComposerChip[]) => void;
	insertAndSubmit: (text: string, behavior: SubmitBehavior) => void;
	insertTemplate: (parsed: ParsedTemplate) => void;
	restoreAttachments: (attachments: ChatAttachment[]) => void;
	openHistory: () => void;
	refocus: (open?: boolean) => void;
	collapse: () => void;
}

function spansMultipleLines(field: HTMLElement): boolean {
	const styles = getComputedStyle(field);
	const oneLine =
		Number.parseFloat(styles.lineHeight) +
		Number.parseFloat(styles.paddingTop) +
		Number.parseFloat(styles.paddingBottom);
	return field.scrollHeight > oneLine + 1;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
	{
		value,
		chips,
		onChange,
		readDraft,
		imageOwner,
		acceptsFiles,
		onAttachmentNotice,
		isStreaming,
		awaitingResponse,
		growthLimit,
		commands,
		submissionCommands,
		templatePending,
		mentionCandidates,
		recentPrompts,
		models,
		modelsRefreshing,
		onRefreshModels,
		currentModel,
		thinkingLevel,
		modelPreferences,
		onMentionQuery,
		onSlashActive,
		onSelectModel,
		onSelectThinking,
		onSubmit,
		onAbort,
		onEnterTranscript,
		onShiftTabOut,
		onScrollTranscript,
		onHistoryOpen,
		onPickTemplate,
		onManageTemplates,
		templatesEmpty,
		pullRequests = null,
		pullRequestNotice,
		collapsible = false,
		holdOpen = false,
		focusKeys = [],
		activity = null,
		activityPreview,
		outcome = null,
		background,
		placement = "bottom",
		liveMarkdown = true,
		toolbar = true,
		onToolbarChange,
		history,
	},
	handleRef,
) {
	const t = useT();
	const keys = useLocalKeys("composer", LOCAL_KEY_DEFAULTS.composer);
	const draft = { text: value, chips };
	const pickerRef = useRef<ModelEffortPickerHandle>(null);
	const chipsRef = useRef<PromptChipsHandle>(null);
	const [caret, setCaret] = useState(0);
	const attachedImages = usePromptImages(imageOwner, acceptsFiles);
	const { images, files, errors: attachmentErrors, uploading } = attachedImages;
	const [submitError, setSubmitError] = useState<string | null>(null);
	const pendingImages = attachedImages.pending;
	const attachmentCount = images.length + files.length;
	useEffect(() => {
		if (attachmentCount === 0) setSubmitError(null);
	}, [attachmentCount]);
	const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
	const mentionMenu = useRef<HTMLDivElement>(null);
	const [frame, setFrame] = useState<HTMLFieldSetElement | null>(null);
	const [mentionDismissed, setMentionDismissed] = useState(false);
	const [sendMenuOpen, setSendMenuOpen] = useState(false);
	const recallIdxRef = useRef<number | null>(null);
	const [slotSession, setSlotSession] = useState<TemplateSlotSessionState | null>(null);
	const slots = slotSession?.slots ?? null;
	const slotIdx = slotSession?.activeIndex ?? 0;
	const shellRef = useRef<HTMLDivElement>(null);
	const footerBubblesRef = useRef<HTMLDivElement>(null);
	const islandRowRef = useRef<HTMLDivElement>(null);
	const modelBubbleRef = useRef<HTMLSpanElement>(null);
	const islandBubblesRef = useRef<HTMLDivElement>(null);
	const controlsRef = useRef<HTMLDivElement>(null);
	const [draftNeedsExpansion, setDraftNeedsExpansion] = useState(false);
	const expanded = isStreaming || draftNeedsExpansion;
	const [dictating, setDictating] = useState(false);
	const [preview, setPreview] = useState(false);
	const [maximized, setMaximized] = useState(false);
	const fieldReturn = useRef<FieldReturn | null>(null);
	const layerRef = useRef<HTMLDivElement>(null);
	const collapsedReturn = useRef<(FieldReturn & { kept: boolean }) | null>(null);

	const [focusInside, setFocusInside] = useState(false);
	const [opened, setOpened] = useState(false);
	const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(
		() => () => {
			if (blurTimer.current) clearTimeout(blurTimer.current);
		},
		[],
	);
	const empty =
		value === "" &&
		attachmentCount === 0 &&
		pendingImages === 0 &&
		attachmentErrors.length === 0 &&
		slotSession === null &&
		submitError === null &&
		!uploading &&
		!dictating;
	const top = placement === "header";
	const island = ISLAND[top ? "header" : "bottom"];
	const [pickerHold, setPickerHold] = useState(false);
	const collapsed = isComposerCollapsed({
		collapsible,
		holdOpen: holdOpen || pickerHold || maximized,
		opened,
		empty,
	});
	useEffect(() => {
		if (collapsed) setPreview(false);
	}, [collapsed]);
	const previewing = preview && !collapsed;
	const previewRef = useRef<HTMLElement>(null);
	const refocusAfterPreview = useRef(false);
	const editorArea = maximized ? "self-stretch" : COMPOSER_EDITOR_LIMIT_CLASS[growthLimit];
	const footer = useFooterFit(!collapsed, shellRef, footerBubblesRef, controlsRef);
	const islandOwnRow = useIslandRow(
		collapsed && background !== undefined,
		islandRowRef,
		modelBubbleRef,
		islandBubblesRef,
		shellRef,
	);
	const bubbleRow = footer.ownRow;
	const footerRow = bubbleRow ? "row-start-3" : "row-start-2";
	const questionWarning = awaitingResponse && focusInside;
	const islandStatus = collapsed
		? activity
			? { kind: "live" as const, node: <LiveActivity status={activity} /> }
			: outcome && !isStreaming
				? { kind: "outcome" as const, node: <RoundOutcomeFlash {...outcome} /> }
				: null
		: null;
	const placeholder =
		islandStatus && !questionWarning
			? ""
			: awaitingResponse
				? t("chat.composer.placeholderQuestion")
				: isStreaming
					? t("chat.composer.placeholderStreaming")
					: expanded && !collapsed
						? t("chat.composer.placeholderExpanded")
						: t("chat.composer.placeholder");
	const highlights: ComposerHighlight[] = [];
	if (slots) {
		for (const { state, start, text } of withOffsets(highlightSegments(value, slots, slotIdx))) {
			if (state !== "plain")
				highlights.push({
					from: start,
					to: start + text.length,
					attrs: {
						class: highlightTint(state),
						"data-testid": "slot-highlight",
						"data-slot-state": state,
					},
				});
		}
	} else {
		const argument = slashArgument(value, commands);
		if (argument) {
			const link = argument.query.split(/\s/, 1)[0] ?? "";
			for (const { tone, start, text } of slashArgumentTint(
				value,
				argument,
				pullRequestReferenceOf(link) ? link.length : 0,
			)) {
				if (tone !== "plain")
					highlights.push({
						from: start,
						to: start + text.length,
						attrs: { class: promptTintClass(tone), "data-tint": tone },
					});
			}
		}
	}
	const {
		host,
		field: ref,
		select: selectField,
		selection,
		gapPrefix,
		pasteText,
		liveKey,
		table,
		tableAction,
		enterKey,
		format,
		formatAction,
		insertAction,
		insertState,
		overlayAnchor,
		paste,
		pasteAction,
		pasteDismiss,
		inlineCode,
		codeHeaders,
		codeAction,
		codeText,
		refocus: refocusEditor,
		keepSelection,
		snapshot,
		untouched,
		reveal,
		scrollTo,
	} = useComposerEditor({
		draft,
		meta: slotSession,
		editMeta: (session, before, after, changed) =>
			before.text === after.text
				? session
				: applyTemplateSlotEdit(before.text, after.text, changed, session),
		highlights,
		readOnly: uploading,
		dictating,
		liveMarkdown,
		attributes: {
			role: "textbox",
			tabindex: "0",
			"aria-multiline": "true",
			"aria-label": t("chat.composer.fieldLabel"),
			"aria-placeholder": placeholder,
			"aria-readonly": String(uploading || dictating),
			"data-testid": "chat-input",
			"data-dictation-fallback": "true",
			"data-focus-default": "true",
			class: cn(
				"relative min-h-0 w-full min-w-0 overflow-x-hidden rounded-sm bg-transparent tr-text-ui text-text-default outline-none [font-variant-ligatures:none] [overflow-wrap:anywhere] [&.ProseMirror-hideselection]:caret-transparent [&.ProseMirror-hideselection_*::selection]:bg-transparent [&_img.ProseMirror-separator]:inline",
				!value &&
					"before:pointer-events-none before:absolute before:max-w-full before:truncate before:text-text-muted before:content-[attr(aria-placeholder)]",
				collapsed
					? cn("h-full overflow-y-hidden whitespace-nowrap px-4", island.editorInset)
					: "overflow-y-auto whitespace-pre-wrap px-12 py-8",
				maximized && "max-h-full self-start",
			),
		},
		onInput(next, offset, session) {
			if (document.activeElement === ref.current) setOpened(true);
			setSubmitError(null);
			const recalled = recallIdxRef.current;
			if (recalled !== null && next.text !== recentPrompts[recalled]) recallIdxRef.current = null;
			setSlotSession(session);
			onChange(next.text, next.chips);
			setCaret(offset);
		},
		onCaret: setCaret,
		onKeyDown: (event) => onKeyDown(event),
		liveParagraph: () => !menuOpen,
	});
	const focusSelection = (start: number, end = start, focus = true) => {
		if (focus) setPreview(false);
		selectField(start, end, focus);
	};
	useLayoutEffect(() => {
		if (previewing) previewRef.current?.focus({ preventScroll: true });
		else if (refocusAfterPreview.current) {
			refocusAfterPreview.current = false;
			refocusEditor();
		}
	}, [previewing, refocusEditor]);
	const mention = activeMention(draft, caret, inlineCode);
	const mentionQuery = mention?.query ?? null;
	const slashQuery = slashCommandQuery(value);

	useEffect(() => onMentionQuery(mentionQuery), [mentionQuery, onMentionQuery]);
	useEffect(() => onSlashActive(slashQuery !== null), [slashQuery, onSlashActive]);
	useEffect(() => {
		setMentionActiveIndex(0);
		setMentionDismissed(false);
	}, [mentionQuery]);

	const mentionOpen =
		!uploading && !mentionDismissed && mentionQuery !== null && mentionCandidates.length > 0;
	useEffect(() => {
		if (!mentionOpen) return;
		mentionMenu.current
			?.querySelectorAll<HTMLElement>('[data-testid="mention-item"]')
			[mentionActiveIndex]?.scrollIntoView({ block: "nearest" });
	}, [mentionOpen, mentionActiveIndex, mentionCandidates.length]);
	useLayoutEffect(() => {
		const field = ref.current;
		if (!field || collapsed) return;
		const measure = () => {
			if (field.getClientRects().length) setDraftNeedsExpansion(spansMultipleLines(field));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(field);
		return () => observer.disconnect();
	}, [collapsed, ref]);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const onDictation = (event: Event) => {
			if (event instanceof CustomEvent)
				setDictating(Reflect.get(Object(event.detail), "listening") === true);
		};
		element.addEventListener(DICTATION_EVENT, onDictation);
		return () => element.removeEventListener(DICTATION_EVENT, onDictation);
	}, [ref]);
	const replaceDraft = (
		text: string,
		at?: number,
		focus = true,
		ranges: readonly ComposerChip[] = [],
	) => {
		recallIdxRef.current = null;
		setSlotSession(null);
		setSubmitError(null);
		onChange(text, ranges);
		focusSelection(at ?? text.length, at, focus);
	};
	const replaceRange = (
		from: number,
		to: number,
		text: string,
		ranges?: readonly ComposerChip[],
		focus = true,
	) => {
		const next = editDraft(draft, from, to, text, ranges);
		replaceDraft(next.text, from + text.length, focus, next.chips);
	};

	const canSubmit = (raw: string) =>
		!dictating &&
		!templatePending &&
		pendingImages === 0 &&
		!uploading &&
		(!!raw.trim() || attachmentCount > 0);
	const canSend = canSubmit(value);

	const openModelPicker = (query: string) => {
		setPickerHold(true);
		setOpened(false);
		replaceDraft("");
		pickerRef.current?.open(query);
	};

	const submitText = (submitted: ComposerDraft, behavior: SubmitBehavior) => {
		if (!canSubmit(submitted.text)) return;
		const modelQuery = parseModelCommand(submitted.text);
		if (modelQuery !== null) {
			openModelPicker(modelQuery);
			return;
		}
		const sentDraft = value;
		const sentChips = [...attachmentErrors, ...images, ...files].map((chip) => chip.id);
		const upload = new AbortController();
		const failed: ComposerSubmitDisposition = {
			accepted: false,
			reason: t("chat.composer.submitFailed"),
		};
		const settle = (disposition: ComposerSubmitDisposition) => {
			if (!disposition.accepted) {
				if (!upload.signal.aborted) setSubmitError(disposition.reason);
				return;
			}
			setSubmitError(null);
			const current = readDraft();
			const remaining = withoutSentDraft(current.text, sentDraft);
			onChange(
				remaining,
				current.chips.filter((chip) => chip.to <= remaining.length),
			);
			attachedImages.clearSent(sentChips);
			recallIdxRef.current = null;
			setSlotSession(null);
			fieldReturn.current = null;
			setMaximized(false);
			setOpened(false);
		};
		let disposition: ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>;
		try {
			disposition = onSubmit(
				submitted,
				images.map(({ name, content }) => ({ name, content })),
				behavior,
				files,
				{ signal: upload.signal, onCopied: attachedImages.markCopied },
			);
		} catch {
			disposition = failed;
		}
		if (!(disposition instanceof Promise)) {
			settle(disposition);
			return;
		}
		const release = attachedImages.holdForUpload(upload);
		void disposition
			.catch(() => failed)
			.then((settled) => {
				release();
				settle(settled);
			})
			.finally(release);
	};

	const holdText = (text: string) => {
		const restored = restoreDraft({ text, chips: [] }, readDraft());
		onChange(restored.text, restored.chips);
	};

	const pickMention = (c: MentionCandidate) => {
		if (!mention) return;
		const insert = `@${c.path}`;
		if (c.kind === "dir") replaceRange(mention.start, caret, `${insert}/`);
		else
			replaceRange(mention.start, caret, `${insert} `, [
				{ kind: "file", from: 0, to: insert.length },
			]);
	};

	const slashCompletion = useSlashCommandCompletion({
		value,
		commands,
		onSelect: (command) => {
			if (isModelCommand(command)) openModelPicker("");
			else if (command.source === "prompt" && onPickTemplate) onPickTemplate(command.name);
			else replaceDraft(selectedSlashCommandValue(command));
		},
	});

	const prChipRef = useRef<HTMLButtonElement>(null);
	const pickPullRequest = (index: number) => {
		const pr = pullRequests?.pick(index);
		const argument = slashArgument(value, commands);
		if (pr && argument) replaceDraft(replaceSlashArgument(value, argument, pr.url));
	};
	const prCompletion = useArgumentCompletion({
		value,
		commands,
		itemCount: pullRequests?.optionCount ?? 0,
		isComplete: (argument) =>
			argument.command.argumentCompletion !== "pull-request" ||
			isPullRequestArgumentComplete(argument.query),
		onPick: pickPullRequest,
		onTab: () => prChipRef.current?.focus(),
	});
	const prMenuOpen = !uploading && prCompletion.argument !== null && pullRequests !== null;

	const slashOpen = !uploading && slashCompletion.open;
	const menuOpen = mentionOpen || slashOpen || prMenuOpen;
	const slotsActive = slots !== null && !uploading;

	const expandField = () => {
		const active = document.activeElement;
		fieldReturn.current = {
			opened,
			snapshot: snapshot(),
			focus:
				active instanceof HTMLElement && active !== document.body && !frame?.contains(active)
					? active
					: null,
		};
		setOpened(true);
		setMaximized(true);
		if (previewing) previewRef.current?.focus({ preventScroll: true });
		else refocusEditor();
	};
	const collapseField = () => {
		const before = fieldReturn.current;
		fieldReturn.current = null;
		const kept = before?.snapshot ? untouched(before.snapshot) : false;
		if (before && kept) setOpened(before.opened);
		collapsedReturn.current = before && { ...before, kept };
		setMaximized(false);
	};
	const openHistory = () => {
		setMentionDismissed(true);
		slashCompletion.dismiss();
		onHistoryOpen?.();
	};

	useImperativeHandle(handleRef, () => ({
		insertText: (text: string) => (uploading ? holdText(text) : replaceDraft(text)),
		insertAtCaret: (text: string) => {
			if (uploading) {
				holdText(text);
				return;
			}
			const at = Math.min(caret, value.length);
			const gap = gapPrefix(at);
			const before = value.slice(0, at) + gap;
			const after = value.slice(at);
			const lead = before === "" || /\s$/.test(before) ? "" : " ";
			const trail = after === "" || /^\s/.test(after) ? "" : " ";
			replaceRange(at, at, `${gap}${lead}${text}${trail}`);
		},
		applyEdit: (kind, text, ranges) => {
			const range = selection();
			if (kind === "replace") {
				replaceDraft(text, text.length, !!range, ranges);
				return;
			}
			const from = range?.start ?? value.length;
			const to = range?.end ?? value.length;
			const gap = from === to ? gapPrefix(from) : "";
			const shift = gap.length;
			const chips = ranges?.map((chip) => ({
				...chip,
				from: chip.from + shift,
				to: chip.to + shift,
			}));
			replaceRange(from, to, gap + text, chips, !!range);
		},
		insertAndSubmit: (text: string, behavior: SubmitBehavior) =>
			uploading
				? holdText(text)
				: canSubmit(text)
					? submitText(finalizeDraft({ text, chips: [] }, null, submissionCommands), behavior)
					: replaceDraft(text),
		insertTemplate: (parsed: ParsedTemplate) => {
			const transition = beginTemplateSlotSession(parsed);
			if (uploading) {
				holdText(transition.value);
				return;
			}
			recallIdxRef.current = null;
			setSubmitError(null);
			onChange(transition.value);
			setSlotSession(transition.session);
			focusSelection(transition.selection.start, transition.selection.end);
		},
		restoreAttachments: (attachments: ChatAttachment[]) => {
			if (attachments.length === 0) return;
			attachedImages.restore(attachments);
			setSubmitError(null);
			focusSelection(caret);
		},
		openHistory,
		refocus: (open = false) => {
			if (open) setOpened(true);
			const slot = slots?.[slotIdx];
			if (slot) focusSelection(slot.start, slot.end);
			else focusSelection(caret);
		},
		collapse: () => {
			if (maximized) collapseField();
		},
	}));

	const submit = (behavior: SubmitBehavior) =>
		submitText(finalizeDraft(draft, slotSession, submissionCommands), behavior);

	const stepSlot = (direction: 1 | -1) => {
		if (!slotSession) return;
		const tracked = trackTemplateChips(chips);
		const transition = stepTemplateSlotSession(value, slotSession, direction, tracked.onEdit);
		if (transition.value !== value) onChange(transition.value, tracked.chips);
		setSlotSession(transition.session);
		focusSelection(transition.selection.start, transition.selection.end);
	};

	const onKeyDown = (e: KeyboardEvent) => {
		if (isImeComposing(e) || dictating) return;
		if (uploading && e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
			e.preventDefault();
			attachedImages.cancelUpload();
			return;
		}
		const local = keys.match(e);
		if (onEnterTranscript && !maximized && local === "composer.enterTranscript") {
			e.preventDefault();
			const atStart = selection()?.end === 0;
			const multiline = ref.current ? spansMultipleLines(ref.current) : draftNeedsExpansion;
			if (composerTranscriptStep(multiline, atStart) === "enter") onEnterTranscript();
			else focusSelection(0);
			return;
		}
		if (local === "composer.interrupt" || local === "composer.followUp") {
			e.preventDefault();
			submit(isStreaming ? (local === "composer.interrupt" ? "interrupt" : "followUp") : "send");
			return;
		}
		const formatting = local === null ? undefined : FORMAT_KEYS[local];
		if (formatting) {
			e.preventDefault();
			formatAction(formatting);
			return;
		}
		const fixed = local === null && !e.altKey && !e.ctrlKey && !e.metaKey;
		if (fixed && !e.shiftKey && e.key === "Home" && !draftNeedsExpansion && !uploading) {
			e.preventDefault();
			focusSelection(0);
			return;
		}
		if (fixed && slotsActive && !menuOpen) {
			if (e.key === "Tab") {
				e.preventDefault();
				stepSlot(e.shiftKey ? -1 : 1);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setSlotSession(null);
				return;
			}
		}
		if (fixed && mentionOpen) {
			const menuLen = mentionCandidates.length;
			if (e.key === "ArrowDown" && !e.shiftKey) {
				e.preventDefault();
				setMentionActiveIndex((i) => (i + 1) % menuLen);
				return;
			}
			if (e.key === "ArrowUp" && !e.shiftKey) {
				e.preventDefault();
				setMentionActiveIndex((i) => (i - 1 + menuLen) % menuLen);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setMentionDismissed(true);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const candidate = mentionCandidates[mentionActiveIndex];
				if (candidate) pickMention(candidate);
				return;
			}
		}
		if (fixed && prMenuOpen && prCompletion.handleKeyDown(e)) return;
		if (fixed && slashOpen && slashCompletion.handleKeyDown(e)) return;
		if (fixed && !menuOpen && liveKey(e)) {
			e.preventDefault();
			return;
		}
		const shiftTabOut = composerShiftTabOut(e, menuOpen || slotsActive);
		if (shiftTabOut && ((!maximized && onShiftTabOut?.()) || chipsRef.current?.focus())) {
			e.preventDefault();
			return;
		}
		if (
			onScrollTranscript &&
			!maximized &&
			fixed &&
			(e.key === "PageUp" || e.key === "PageDown") &&
			!e.shiftKey
		) {
			e.preventDefault();
			onScrollTranscript(e.key === "PageUp" ? -1 : 1);
			return;
		}
		if (local !== null) return;
		const recallAt = recallIdxRef.current;
		const recallKey = fixed && !e.shiftKey && !uploading;
		if (
			recallKey &&
			e.key === "ArrowUp" &&
			(value === "" || recallAt !== null) &&
			recentPrompts.length > 0
		) {
			e.preventDefault();
			setSlotSession(null);
			setOpened(true);
			const next = recallAt === null ? 0 : Math.min(recallAt + 1, recentPrompts.length - 1);
			const text = recentPrompts[next] ?? "";
			recallIdxRef.current = next;
			onChange(text);
			focusSelection(text.length);
			return;
		}
		if (recallKey && e.key === "ArrowDown" && recallAt !== null) {
			e.preventDefault();
			setSlotSession(null);
			if (recallAt === 0) {
				recallIdxRef.current = null;
				onChange("");
				focusSelection(0);
			} else {
				const next = recallAt - 1;
				const text = recentPrompts[next] ?? "";
				recallIdxRef.current = next;
				onChange(text);
				focusSelection(text.length);
			}
			return;
		}
		if (e.key === "Enter" && !e.shiftKey && !hasPlatformModifier(e)) {
			e.preventDefault();
			submit(isStreaming ? "steer" : "send");
		}
	};

	const sendMenu = isStreaming && (!collapsed || focusInside);
	const withPreview = (node: ReactNode) =>
		activityPreview ? (
			<IconTooltip label={activityPreview} side={top ? "bottom" : "top"} passThrough>
				<span className="flex min-w-0">{node}</span>
			</IconTooltip>
		) : (
			node
		);

	const { onPaste, onDragOver, onDrop } = attachmentPasteDropHandlers(
		attachedImages,
		onAttachmentNotice,
		pasteText,
	);
	const refocusField = () => focusSelection(caret);
	const previewable = value !== "" || attachmentCount > 0 || pendingImages > 0;
	const closePreview = () => {
		refocusAfterPreview.current = true;
		setPreview(false);
	};
	const togglePreview = () => {
		if (previewing) closePreview();
		else setPreview(true);
	};
	useLayoutEffect(() => {
		const after = collapsedReturn.current;
		if (maximized || !after) return;
		collapsedReturn.current = null;
		const returnTo =
			after.kept && after.focus?.isConnected && canFocus(after.focus) ? after.focus : null;
		if (returnTo) returnTo.focus({ preventScroll: true });
		else if (previewing) previewRef.current?.focus({ preventScroll: true });
		else refocusEditor();
		if (!after.kept) reveal();
		else if (after.snapshot) scrollTo(after.snapshot.scroll);
	}, [maximized, previewing, refocusEditor, reveal, scrollTo]);
	useLayoutEffect(() => {
		const layer = layerRef.current;
		if (!maximized || !layer) return;
		return inertOutside(layer);
	}, [maximized]);
	const layerKey = (key: KeyboardEvent, layer: HTMLElement, from: Element): boolean => {
		if (closesComposerLayer(key, dictating)) {
			collapseField();
			return true;
		}
		if (key.key !== "Tab" || key.defaultPrevented || key.altKey || key.ctrlKey) return false;
		if (key.metaKey || isImeComposing(key)) return false;
		const next = nextLayerStop(layer, from, key.shiftKey);
		next?.focus();
		return next !== null;
	};
	const strayKey = useEffectEvent((key: KeyboardEvent) => {
		const target = key.target;
		if (!frame || !(target instanceof Element) || !strayLayerKey(frame, target)) return;
		if (layerKey(key, frame, target)) key.preventDefault();
	});
	useEffect(() => {
		if (!maximized) return;
		const listen = (key: KeyboardEvent) => strayKey(key);
		document.addEventListener("keydown", listen);
		return () => document.removeEventListener("keydown", listen);
	}, [maximized]);
	const expandIcon = maximized ? CollapseField : ExpandField;
	const expandLabel = maximized ? t("chat.composer.collapse") : t("chat.composer.expand");
	const escapeCaps = [keyCap("Escape")];
	const expandToggle = {
		"aria-keyshortcuts": maximized ? "Escape" : undefined,
		onMouseDown: (event: MouseEvent) => event.preventDefault(),
		onClick: maximized ? collapseField : expandField,
	};
	const runTableAction = (action: ComposerTableAction) => {
		tableAction(action);
		refocusEditor();
	};
	const runFormat = (kind: ComposerFormat) => {
		formatAction(kind);
		refocusEditor();
	};
	const convertPaste = (kind: "code" | "markdown") => {
		pasteAction(kind);
		refocusEditor();
	};
	const dismissPaste = () => {
		pasteDismiss();
		refocusEditor();
	};
	const editable = !uploading && !dictating && !previewing;
	const formatState: ComposerFormatState = slots
		? { ...format, disabled: [...format.disabled, "codeBlock"] }
		: format;
	const pasteOffer = focusInside && !menuOpen && !slots && !collapsed && editable ? paste : null;
	const docked = toolbar && !collapsed && !previewing;
	const edge = maximized ? "" : cn("absolute left-12", top ? "top-full mt-4" : "bottom-full mb-4");
	const placed = (overlay: ReactNode) =>
		maximized ? (
			<div
				ref={overlayAnchor}
				className="pointer-events-none absolute inset-x-12 z-10 flex flex-col items-start [&>*]:pointer-events-auto [&>*]:min-h-0"
			>
				{overlay}
			</div>
		) : (
			overlay
		);
	const islandControl = collapsed ? island.control : undefined;
	const pickerProps = {
		models,
		current: currentModel,
		level: thinkingLevel,
		refreshing: modelsRefreshing,
		onRefresh: onRefreshModels,
		onSelect: onSelectModel,
		onSelectLevel: onSelectThinking,
		preferences: modelPreferences,
	};

	const composer = (
		<fieldset
			ref={setFrame}
			data-testid="chat-composer"
			data-expanded={expanded}
			data-maximized={maximized}
			data-collapsed={collapsed}
			data-streaming={isStreaming}
			aria-label={t("chat.composer.label")}
			onKeyDown={(event) => {
				const { currentTarget, target } = event;
				if (!maximized || !(target instanceof Element) || !currentTarget.contains(target)) return;
				if (layerKey(event.nativeEvent, currentTarget, target)) event.preventDefault();
			}}
			onDragOver={onDragOver}
			onDropCapture={(event) => {
				if (dictating) event.preventDefault();
				else onDrop(event);
				if (event.isDefaultPrevented()) event.stopPropagation();
			}}
			onFocus={() => {
				if (blurTimer.current) clearTimeout(blurTimer.current);
				blurTimer.current = null;
				setFocusInside(true);
			}}
			onBlur={() => {
				if (blurTimer.current) clearTimeout(blurTimer.current);
				blurTimer.current = setTimeout(() => {
					blurTimer.current = null;
					if (!document.hasFocus()) return;
					setFocusInside(false);
					setOpened(false);
				}, 0);
			}}
			onMouseDown={(e) => {
				const inField =
					e.button === 0 && e.target instanceof Node && ref.current?.contains(e.target) === true;
				if (inField) setOpened(true);
				if (collapsed && e.button === 0 && isChipPress(e, shellRef.current?.parentElement)) {
					e.preventDefault();
					return;
				}
				if (collapsed && isIslandPress(e, shellRef.current)) {
					if (inField) return;
					e.preventDefault();
					if (e.target instanceof Element && e.target.closest("button")) return;
					setOpened(true);
					ref.current?.focus();
					return;
				}
				if (isComposerDeadZone(e, maximized ? islandRowRef.current : shellRef.current)) {
					e.preventDefault();
					setOpened(true);
					ref.current?.focus();
				}
			}}
			className={cn(
				"relative m-0 flex min-w-0 shrink-0 flex-col border-0 bg-container-workspace-bg p-0",
				maximized
					? "h-full [container-type:size]"
					: top
						? collapsed
							? "bg-transparent"
							: "border-border-muted border-b"
						: !collapsed && "border-border-muted border-t",
			)}
		>
			{maximized ? (
				<div
					aria-hidden
					className="flex h-0 shrink-0 [:root[data-window-chrome-drag-region=drag]_&]:h-topbar-row"
				>
					<div data-testid="composer-window-strip" className="min-w-0 flex-1 window-drag" />
					<div className="w-window-chrome-inset-right shrink-0" />
				</div>
			) : null}
			{collapsed ? null : prMenuOpen && pullRequests ? (
				<PullRequestCompletionMenu
					completion={pullRequests}
					activeIndex={prCompletion.activeIndex}
					onPick={pickPullRequest}
					onHover={prCompletion.setActiveIndex}
					firstChipRef={prChipRef}
					onLeaveFilters={() => ref.current?.focus()}
					{...(pullRequestNotice ? { notice: pullRequestNotice } : {})}
					anchor={maximized ? ref : shellRef}
					side={maximized || top ? "bottom" : "top"}
					boundary={maximized ? frame : null}
					className="w-[min(36rem,var(--radix-popover-trigger-width))]"
				/>
			) : mentionOpen ? (
				placed(
					<div
						ref={mentionMenu}
						data-testid="mention-menu"
						className={cn(
							"max-h-[40vh] w-[min(28rem,90%)] overflow-y-auto rounded-md border border-border-default bg-container-elevated-bg p-4 shadow-[var(--shadow-md)]",
							edge,
						)}
					>
						{mentionCandidates.map((candidate, index) => (
							<button
								key={candidate.path}
								type="button"
								data-testid="mention-item"
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => pickMention(candidate)}
								className={`flex min-h-menu-row w-full items-center gap-8 rounded-sm px-8 text-left tr-text-ui focus-visible:focus-ring-inset ${index === mentionActiveIndex ? "bg-control-bg-selected text-text-default" : "text-text-muted"}`}
							>
								{candidate.kind === "dir" ? (
									<FolderIcon className="size-14 shrink-0" />
								) : (
									<FileIcon className="size-14 shrink-0" />
								)}
								<span className="truncate">{candidate.path}</span>
							</button>
						))}
					</div>,
				)
			) : slashOpen ? (
				placed(
					<SlashCommandMenu
						commands={slashCompletion.matches}
						activeIndex={slashCompletion.activeIndex}
						onSelect={slashCompletion.pick}
						className={edge}
						footer={
							templatesEmpty && onManageTemplates ? (
								<button
									type="button"
									data-testid="slash-templates-empty"
									onClick={() => {
										replaceDraft("");
										onManageTemplates();
									}}
									className="flex w-full items-center gap-8 rounded-sm border-border-default border-t px-8 py-4 text-left text-text-muted tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
								>
									<Sparkles className="size-12 shrink-0" />
									<span className="truncate">{t("chat.composer.noTemplates")}</span>
								</button>
							) : null
						}
					/>,
				)
			) : null}

			{slots && !uploading && !menuOpen && !collapsed
				? placed(
						<TemplateSlotHint
							activeIndex={slotIdx}
							count={slots.length}
							onNext={() => stepSlot(1)}
							className={edge}
						/>,
					)
				: null}

			{maximized ? null : (
				<div
					role="none"
					data-composer-history
					className="contents"
					onFocus={stopFocus}
					onBlur={stopFocus}
				>
					{history?.(top ? "below" : "above")}
				</div>
			)}

			<PromptImageChips
				controller={attachedImages}
				handleRef={chipsRef}
				onField={refocusField}
				onTabOut={(backward) => (backward ? pickerRef.current?.focus() : refocusField())}
				leading={
					submitError ? (
						<FileChip
							data-testid="composer-command-error"
							tone="error"
							icon={false}
							title={submitError}
							label={submitError}
						/>
					) : null
				}
			/>

			<div
				ref={islandRowRef}
				data-island-row={collapsed ? (islandOwnRow ? "own" : "shared") : undefined}
				className={cn(
					pasteOffer && !top && "order-1",
					collapsed
						? cn(
								"mx-auto flex w-full max-w-[var(--chat-transcript-width)] flex-wrap items-center justify-center gap-4",
								top ? "px-8" : "p-chat-gutter",
							)
						: cn("p-chat-gutter", maximized && "flex min-h-0 flex-1 flex-col"),
				)}
			>
				{collapsed ? (
					<span
						ref={modelBubbleRef}
						role="none"
						className="flex shrink-0 @max-xs:hidden"
						onFocus={stopFocus}
						onBlur={stopFocus}
					>
						<ModelEffortPicker
							{...pickerProps}
							variant="bubble"
							frame={island.modelSize}
							testId="model-bubble"
							className={cn("border border-control-border-default bg-control-bg", island.model)}
						/>
					</span>
				) : null}
				<div
					ref={shellRef}
					data-testid="chat-composer-shell"
					className={cn(
						"relative w-full max-w-full overflow-hidden border border-control-border-default bg-control-bg bg-clip-padding focus-within:border-control-border-active has-[[contenteditable]:focus-visible]:focus-ring",
						collapsed
							? cn("flex min-w-0 flex-1 items-center gap-4 rounded-md pr-4", island.shell)
							: cn(
									"grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-end gap-y-4 rounded-md p-4",
									bubbleRow
										? "grid-rows-[minmax(0,1fr)_auto_auto]"
										: "grid-rows-[minmax(0,1fr)_auto]",
								),
						!collapsed && expanded && !maximized && growthLimit === "half-chat" && "max-h-[50cqh]",
						maximized && "min-h-0 flex-1",
					)}
				>
					{islandStatus ? (
						<span
							data-testid="composer-island-status"
							data-kind={islandStatus.kind}
							data-island-face={awaitingResponse ? "unfocused" : "any"}
							className={cn(
								"flex min-w-16 flex-1",
								questionWarning ? ISLAND_OFFSTAGE : focusInside && ISLAND_OFFSTAGE_XS,
							)}
						>
							{islandStatus.kind === "live" ? withPreview(islandStatus.node) : islandStatus.node}
						</span>
					) : null}
					{collapsed && activity && awaitingResponse ? (
						<span
							data-island-face="focused"
							className={cn("flex shrink-0 @max-xs:hidden", !questionWarning && ISLAND_OFFSTAGE)}
						>
							<LiveActivity status={activity} labelled={false} />
						</span>
					) : null}
					<div
						className={cn(
							"col-start-1 flex min-w-0 items-center self-end",
							footerRow,
							collapsed && "hidden",
						)}
					>
						<ModelEffortPicker
							ref={pickerRef}
							onOpenChange={(open) => {
								if (!open) setPickerHold(false);
							}}
							onTriggerKeyDown={(e) => {
								if (isImeComposing(e.nativeEvent) || e.key !== "Tab" || e.shiftKey) return;
								if (e.altKey || e.ctrlKey || e.metaKey) return;
								if (chipsRef.current?.focus()) e.preventDefault();
							}}
							{...pickerProps}
							variant={footer.compactPicker ? "bubble" : "pill"}
							className={
								footer.compactPicker
									? PICKER_BUBBLE
									: cn(
											"max-w-[60vw] px-4 sm:max-w-[320px]",
											activity && "max-w-[40%] sm:max-w-[160px]",
										)
							}
						/>
					</div>
					{activity && !collapsed ? (
						<div
							className={cn(
								"col-start-2 ml-4 flex min-w-0 items-center self-center overflow-hidden px-4",
								footerRow,
							)}
						>
							{withPreview(<LiveActivity status={activity} />)}
						</div>
					) : null}
					<div
						className={cn(
							collapsed
								? "contents"
								: cn(
										"col-span-4 col-start-1 row-start-1 grid min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] self-stretch",
										docked
											? "grid-rows-[auto_auto_minmax(0,1fr)] @3xl:grid-rows-[auto_minmax(0,1fr)]"
											: "grid-rows-[minmax(0,1fr)]",
									),
						)}
					>
						<div
							className={cn(
								"relative grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-sm tr-text-ui",
								collapsed
									? cn(
											island.editor,
											islandStatus
												? cn(
														awaitingResponse ? "min-w-0" : "min-w-8",
														questionWarning
															? "flex-1"
															: cn("w-24 flex-initial", focusInside && "@max-xs:flex-1"),
													)
												: "min-w-0 flex-1",
										)
									: cn(
											"min-h-0",
											docked
												? "col-span-3 row-start-3 rounded-t-none border-border-muted border-t @3xl:row-start-2"
												: "col-span-2 col-start-1 row-start-1",
											editorArea,
										),
								previewing && "hidden",
							)}
							ref={host}
							onPasteCapture={(event) => {
								if (dictating || uploading) event.preventDefault();
								else onPaste(event);
								if (event.isDefaultPrevented()) event.stopPropagation();
							}}
						/>
						{previewing ? (
							<ComposerPreview
								ref={previewRef}
								text={finalizeDraft(draft, slotSession, submissionCommands).text}
								images={images}
								files={files}
								pending={pendingImages}
								onClose={closePreview}
								className={cn("col-span-2 col-start-1 row-start-1", editorArea)}
							/>
						) : null}
						{collapsed && focusKeys.length > 0 ? (
							<span
								data-island-face="unfocused"
								className={cn("flex shrink-0 @max-xs:hidden", focusInside && ISLAND_OFFSTAGE)}
							>
								<Keycaps keys={focusKeys} />
							</span>
						) : null}
						{docked ? (
							<ComposerFormatBar
								state={formatState}
								disabled={!editable}
								onFormat={runFormat}
								caps={keys.caps}
								aria={keys.aria}
								insert={{
									disabled: menuOpen,
									unavailable: () => insertState(slots !== null),
									onInsert: insertAction,
									onMenuFocus: keepSelection,
									onMenuClose: refocusEditor,
								}}
								className="col-start-1 row-start-1 self-center pb-4 pl-8"
							/>
						) : null}
						{docked && table ? (
							<ComposerTableBar
								focus={table}
								disabled={!editable || menuOpen || slots !== null}
								onAction={runTableAction}
								className="col-span-3 row-start-2 border-border-muted border-t py-4 pl-8 @3xl:col-span-1 @3xl:col-start-2 @3xl:row-start-1 @3xl:ml-2 @3xl:self-center @3xl:border-border-default @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-2"
							/>
						) : null}
						<div
							className={cn(
								"flex shrink-0 items-center gap-4",
								!collapsed && cn("col-start-3 row-start-1 self-start pl-4", docked && "pb-4"),
							)}
						>
							<IconButton
								icon={ToolbarIcon}
								data-testid="composer-toolbar-toggle"
								label={t("chat.composer.toolbar")}
								aria-pressed={toolbar}
								selected={toolbar}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => onToolbarChange?.(!toolbar)}
								{...(islandControl ? { size: islandControl } : {})}
							/>
							<span
								className={cn(
									TOOLBAR_GROUP,
									TOOLBAR_DIVIDER,
									collapsed && "@max-xs:border-l-0 @max-xs:pl-0",
								)}
							>
								{collapsed ? (
									<IconButton
										icon={expandIcon}
										data-testid="composer-expand"
										label={expandLabel}
										size={island.control}
										{...expandToggle}
									/>
								) : (
									<Button
										variant="ghost"
										size="m"
										iconLeft={expandIcon}
										data-testid="composer-expand"
										aria-label={expandLabel}
										tooltip={expandLabel}
										tooltipShortcut={maximized ? escapeCaps : undefined}
										className={ICON_COMPACT}
										{...expandToggle}
									>
										<span className={WIDE_ONLY}>{expandLabel}</span>
										{maximized ? <Keycaps keys={escapeCaps} className={WIDE_ONLY} /> : null}
									</Button>
								)}
							</span>
						</div>
					</div>
					{maximized ? (
						<div
							role="none"
							data-composer-history
							className={cn("relative col-span-4 col-start-1 h-0 self-start", footerRow)}
							onFocus={stopFocus}
							onBlur={stopFocus}
						>
							{history?.("above")}
						</div>
					) : null}
					{collapsed || maximized || !background ? null : (
						<div
							ref={footerBubblesRef}
							data-testid="composer-footer-bubbles"
							data-row={bubbleRow ? "own" : "footer"}
							className={cn(
								"empty:hidden",
								bubbleRow
									? "col-span-4 col-start-1 row-start-2 max-w-full justify-self-end"
									: cn(
											"col-start-3 row-start-2 ml-4 flex w-max items-center self-end",
											FOOTER_LINE,
										),
							)}
						>
							{background("footer", top)}
						</div>
					)}
					<div
						ref={controlsRef}
						className={cn(
							"flex shrink-0 items-center gap-4",
							!collapsed && cn("col-start-4 ml-4 flex-wrap justify-end self-end", footerRow),
						)}
					>
						<span
							data-island-face={collapsed ? "focused" : undefined}
							className={
								collapsed
									? cn(
											"flex shrink-0 items-center gap-4 @max-xs:hidden",
											!focusInside && ISLAND_OFFSTAGE,
										)
									: "contents"
							}
						>
							<AttachFilesButton
								testId="composer-attach"
								disabled={uploading}
								onFiles={attachedImages.addFiles}
								onPicked={refocusField}
								size={islandControl}
							/>
							<IconButton
								icon={History}
								data-testid="history-open"
								data-history-trigger
								label={t("chat.composer.searchHistory")}
								onClick={openHistory}
								{...(islandControl ? { size: islandControl } : {})}
							/>
						</span>
						{collapsed ? null : (
							<span className="contents">
								<IconButton
									icon={previewing ? EyeFill : Eye}
									data-testid="composer-preview-toggle"
									label={t("chat.composer.preview.title")}
									aria-pressed={previewing}
									selected={previewing}
									disabled={!previewable && !previewing}
									onMouseDown={(event) => event.preventDefault()}
									onClick={togglePreview}
									onKeyDown={(event) => {
										if (!previewing || event.key !== "Escape") return;
										event.preventDefault();
										closePreview();
									}}
								/>
							</span>
						)}
						<span className="flex shrink-0 items-center gap-4">
							{isStreaming ? (
								<Button
									variant="ghost"
									size="m"
									iconLeft={StopFill}
									data-testid="chat-abort"
									aria-label={t("chat.composer.stop")}
									tooltip={t("chat.composer.stop")}
									onClick={onAbort}
									className={cn("shrink-0", collapsed ? island.stop : ICON_COMPACT)}
								>
									<span className={cn(WIDE_ONLY, collapsed && "hidden")}>
										{t("chat.composer.stop")}
									</span>
								</Button>
							) : null}
							<div
								data-testid="chat-send-pill"
								data-armed={canSend}
								className={cn(
									SEND_PILL,
									canSend ? SEND_PILL_ARMED : SEND_PILL_INERT,
									collapsed && "rounded-sm",
									collapsed && island.sendPill,
									previewing && "hidden",
								)}
							>
								<button
									type="button"
									data-testid="chat-send"
									aria-label={isStreaming ? t("chat.composer.steer") : t("chat.composer.send")}
									onClick={() => {
										submit(isStreaming ? "steer" : "send");
										ref.current?.focus({ preventScroll: true });
									}}
									disabled={!canSend}
									className={cn(
										SEND_MAIN,
										"tr-text-action hover:bg-control-primary-bg-hovered",
										collapsed
											? cn(
													"justify-center rounded-sm px-0",
													island.send,
													sendMenu && "rounded-r-none",
												)
											: cn(SEND_COMPACT, isStreaming ? "rounded-r-none pr-4" : "pr-12"),
									)}
								>
									<ArrowUp className={cn("size-16", COMPACT_ONLY, collapsed && "@md:block")} />
									<span className={cn(WIDE_ONLY, collapsed && "hidden")}>
										{isStreaming ? t("chat.composer.steer") : t("chat.composer.send")}
									</span>
									{enterKey && isStreaming ? null : (
										<kbd aria-hidden className={cn(KEYCAP, WIDE_ONLY, collapsed && "hidden")}>
											{enterKey ? (
												keys.label("composer.followUp")
											) : (
												<EnterKey className="size-12" />
											)}
										</kbd>
									)}
								</button>
								{isStreaming ? (
									<Popover open={sendMenu && sendMenuOpen} onOpenChange={setSendMenuOpen}>
										<IconTooltip label={t("chat.composer.sendOptions")} wrapTrigger>
											<PopoverTrigger asChild>
												<button
													type="button"
													data-testid="send-menu"
													data-island-face={collapsed ? "focused" : undefined}
													aria-label={t("chat.composer.sendOptions")}
													className={cn(
														SEND_MORE,
														collapsed && "shrink-0 rounded-r-sm pr-4 pl-0",
														!sendMenu && ISLAND_OFFSTAGE,
														canSend
															? "hover:bg-control-primary-bg-hovered"
															: "hover:text-text-default",
													)}
												>
													<ChevronDown className="size-14" />
												</button>
											</PopoverTrigger>
										</IconTooltip>
										<PopoverContent side={top ? "bottom" : "top"} align="end" className="w-320 p-4">
											<div className="flex flex-col gap-2">
												{STREAMING_SEND_MODES.map((mode) => (
													<button
														key={mode.behavior}
														type="button"
														data-testid={mode.testid}
														disabled={!canSend}
														onClick={() => {
															setSendMenuOpen(false);
															submit(mode.behavior);
														}}
														className="group flex w-full flex-col gap-2 rounded-sm px-8 py-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset disabled:pointer-events-none"
													>
														<span className="flex w-full items-baseline justify-between gap-8">
															<span className="text-text-default tr-text-ui group-disabled:text-control-disabled-text">
																{t(mode.name)}
															</span>
															<span className="shrink-0 text-text-muted tr-text-metadata group-disabled:text-control-disabled-text">
																{mode.command === null ? keyCap("Enter") : keys.label(mode.command)}
															</span>
														</span>
														<span className="text-text-muted tr-text-metadata group-disabled:text-control-disabled-text">
															{t(mode.meaning)}
														</span>
													</button>
												))}
											</div>
										</PopoverContent>
									</Popover>
								) : null}
							</div>
						</span>
					</div>
				</div>
				{collapsed && islandOwnRow ? (
					<span aria-hidden className={cn("h-0 basis-full", top ? "order-1" : "-order-1")} />
				) : null}
				{collapsed && background ? (
					<div
						ref={islandBubblesRef}
						className={cn(
							"flex max-w-full shrink-0 empty:hidden",
							islandOwnRow && (top ? "order-2 ml-auto" : "-order-2 ml-auto"),
						)}
					>
						{background(top ? "header" : "island", top)}
					</div>
				) : null}
			</div>
			{pasteOffer ? (
				<ComposerPasteBar
					offer={pasteOffer}
					onConvert={convertPaste}
					onDismiss={dismissPaste}
					className={cn("px-chat-gutter", top ? "pb-chat-gutter" : "pt-chat-gutter")}
				/>
			) : null}
			{codeHeaders.map(({ key, element, info }) =>
				createPortal(
					<ComposerCodeHeader
						element={element}
						info={info}
						onAction={codeAction}
						getText={codeText}
						onFocus={keepSelection}
						onMenuClose={refocusEditor}
					/>,
					element,
					key,
				),
			)}
		</fieldset>
	);
	return maximized ? (
		<div
			ref={layerRef}
			role="dialog"
			aria-modal="true"
			aria-label={t("chat.composer.label")}
			data-window-layer
			data-dictation-fallback-layer
			className="fixed inset-0 z-40 window-no-drag"
		>
			{composer}
		</div>
	) : (
		<div
			ref={layerRef}
			className={cn(
				"relative min-w-0",
				top &&
					(collapsed
						? "col-start-1 row-start-1 self-center"
						: "col-span-2 col-start-1 row-start-2"),
			)}
		>
			{composer}
		</div>
	);
});
