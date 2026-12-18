import {
	RiArrowUpLine as ArrowUp,
	RiArrowDownSLine as ChevronDown,
	RiCollapseDiagonalLine as CollapseField,
	RiCornerDownLeftLine as EnterKey,
	RiExpandDiagonalLine as ExpandField,
	RiFileLine as FileIcon,
	RiFolderLine as FolderIcon,
	RiHistoryLine as History,
	RiSparkling2Line as Sparkles,
	RiStopFill as StopFill,
} from "@remixicon/react";
import type { ComposerGrowthLimit, ThinkingLevel, WireModel } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { hasPlatformModifier, isImeComposing, keyCap } from "@thinkrail/ui/keyboard";
import { Keycaps } from "@thinkrail/ui/keycaps";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import {
	type ChipSegment,
	PromptArea,
	type PromptAreaHandle,
	plainTextToSegments,
	type Segment,
} from "prompt-area";
import {
	type ClipboardEvent,
	type FocusEvent,
	forwardRef,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { LOCAL_KEY_DEFAULTS } from "@/keybindings";
import {
	applyTemplateSlotEdit,
	beginTemplateSlotSession,
	finalizeTemplateSlotSession,
	highlightSegments,
	type ParsedTemplate,
	type SlashCommandItem,
	SlashCommandMenu,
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
import type { ComposerView, PromptFile } from "@/store";
import { withoutSentDraft, withRestoredDraft } from "./attachments";
import {
	FOOTER_LINE,
	ISLAND,
	ISLAND_MIN_WIDTH,
	PICKER_BUBBLE,
	PICKER_BUBBLE_WIDTH,
	PICKER_MIN_WIDTH,
	SEND_COMPACT,
	STOP_COMPACT,
} from "./composerGeometry";
import {
	clearComposerHighlights,
	editorOffsetAt,
	type HighlightSpan,
	setComposerHighlights,
} from "./composerHighlights";
import {
	chipEditorRange,
	clipboardSource,
	commandChip,
	editorLength,
	editorOffset,
	FILE_TRIGGER,
	fileChip,
	isLongPaste,
	type MarkdownSpan,
	type MentionCandidate,
	markdownSpans,
	PASTE_TRIGGER,
	PR_TRIGGER,
	pasteChip,
	pasteLineCount,
	plainPasteText,
	referenceChip,
	replaceEditorRange,
	SEGMENTS_CLIPBOARD_TYPE,
	segmentsSource,
	shownText,
	sourceOffset,
	toggleBold,
	typedTrigger,
} from "./composerSegments";
import { FileChip } from "./FileChip";
import type { OpenChatFile } from "./fileTargets";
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
import { ReferenceMenu } from "./ReferenceMenu";
import type { ReferenceSearch } from "./referenceSearch";
import { composerShiftTabOut, composerTranscriptStep } from "./transcriptNavigation";
import type { ChatAttachment } from "./types";
import type { ModelPreferences } from "./useModelPreferences";

export type SubmitBehavior = "send" | "steer" | "followUp" | "interrupt";

export type ComposerSubmitDisposition = { accepted: true } | { accepted: false; reason: string };

export interface ComposerUpload {
	signal: AbortSignal;
	onCopied: (id: string, path: string) => void;
}

const COMPOSER_EDITOR_LIMIT_CLASS = {
	compact: "[&_.prompt-area-editor]:max-h-[calc(6lh+var(--space-8)+var(--space-8))]",
	roomy: "[&_.prompt-area-editor]:max-h-[calc(10lh+var(--space-8)+var(--space-8))]",
	"half-chat":
		"[&_.prompt-area-editor]:max-h-[calc(50cqh-var(--space-16)-var(--space-16)-var(--space-4)-var(--space-4)-var(--space-4)-var(--space-4))]",
} satisfies Record<ComposerGrowthLimit, string>;

const WIDE_ONLY = "@max-md:hidden";
const COMPACT_ONLY = "@md:hidden";

const SEGMENT =
	"flex items-center gap-4 transition-colors focus-visible:focus-ring disabled:pointer-events-none";

const SEND_PILL = cn("flex shrink-0 items-stretch rounded-full transition-colors", FOOTER_LINE);
const SEND_PILL_ARMED = "bg-control-primary-bg text-control-primary-text";
const SEND_PILL_INERT = "bg-control-bg-selected text-control-disabled-text";
const SEND_MAIN = cn(SEGMENT, "rounded-full pl-12", SEND_COMPACT);
const SEND_MORE = cn(SEGMENT, "rounded-r-full pr-8 pl-2");
const KEYCAP = "flex h-16 min-w-16 items-center justify-center rounded-xs bg-on-primary-soft px-2";

const COMPOSER_CONTROLS =
	"a,button,input,label,select,textarea,[role='button'],[role='menuitem'],[role='option'],[role='textbox']";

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
	empty,
}: {
	collapsible: boolean;
	holdOpen: boolean;
	empty: boolean;
}): boolean {
	return collapsible && !holdOpen && empty;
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
}: {
	available: number;
	model: number;
	bubbles: number;
	space: number;
}): boolean {
	return bubbles > 0 && model + bubbles + 2 * space + ISLAND_MIN_WIDTH > available;
}

const stopFocus = (event: FocusEvent) => event.stopPropagation();

function flattenDecorationAt(editor: HTMLElement, range: Range): void {
	let child: Node = range.startContainer;
	while (child.parentNode && child.parentNode !== editor) child = child.parentNode;
	if (child.parentNode !== editor || !(child instanceof HTMLElement) || child.tagName === "BR")
		return;
	if (child.hasAttribute("data-chip-trigger")) {
		range.setStartAfter(child);
		range.collapse(true);
		return;
	}
	const before = editor.ownerDocument.createRange();
	before.setStart(child, 0);
	before.setEnd(range.startContainer, range.startOffset);
	const offset = before.toString().length;
	const text = editor.ownerDocument.createTextNode(child.textContent ?? "");
	child.replaceWith(text);
	range.setStart(text, offset);
	range.collapse(true);
}

function clearPasteTarget(editor: HTMLElement): void {
	const selection = editor.ownerDocument.getSelection();
	const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	if (!selection || !range || !editor.contains(range.commonAncestorContainer)) return;
	range.deleteContents();
	flattenDecorationAt(editor, range);
	selection.removeAllRanges();
	selection.addRange(range);
}

function insertPlainText(editor: HTMLElement, text: string): void {
	const selection = editor.ownerDocument.getSelection();
	const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	if (!selection || !range || !editor.contains(range.commonAncestorContainer)) return;
	range.deleteContents();
	flattenDecorationAt(editor, range);
	const lines = text.split("\n");
	const fragment = editor.ownerDocument.createDocumentFragment();
	lines.forEach((line, index) => {
		if (index > 0) fragment.append(editor.ownerDocument.createElement("br"));
		if (line) fragment.append(line);
	});
	const last = fragment.lastChild;
	range.insertNode(fragment);
	if (last instanceof HTMLBRElement && last === editor.lastChild) {
		const sentinel = editor.ownerDocument.createElement("br");
		sentinel.dataset.sentinel = "true";
		editor.append(sentinel);
	}
	if (last) range.setStartAfter(last);
	range.collapse(true);
	selection.removeAllRanges();
	selection.addRange(range);
	editor.dispatchEvent(new Event("input", { bubbles: true }));
}

function pointOffset(editor: HTMLElement, x: number, y: number): number | null {
	const page = editor.ownerDocument;
	const position = page.caretPositionFromPoint?.(x, y);
	if (position) return editorOffsetAt(editor, position.offsetNode, position.offset);
	const range = page.caretRangeFromPoint?.(x, y);
	return range ? editorOffsetAt(editor, range.startContainer, range.startOffset) : null;
}

function nativeLineBreakText(event: InputEvent): string | null {
	if (event.isComposing) return null;
	if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") return "\n";
	return event.inputType === "insertText" && event.data?.includes("\n") ? event.data : null;
}

function editsField(event: KeyboardEvent<HTMLElement>): boolean {
	if (event.key === "Enter" || event.key === "Backspace" || event.key === "Delete") return true;
	return hasPlatformModifier(event.nativeEvent) && /^[ivxyz]$/i.test(event.key);
}

function contentWidth(element: HTMLElement): number {
	const style = getComputedStyle(element);
	return (
		element.getBoundingClientRect().width -
		[style.borderLeftWidth, style.borderRightWidth, style.paddingLeft, style.paddingRight].reduce(
			(sum, value) => sum + Number.parseFloat(value),
			0,
		)
	);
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
				controls: controls.getBoundingClientRect().width,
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
): boolean {
	const [ownRow, setOwnRow] = useState(false);
	useLayoutEffect(() => {
		const row = rowRef.current;
		const bubbles = bubblesRef.current;
		if (!active || !row || !bubbles) return;
		const measure = () =>
			setOwnRow(
				islandNeedsOwnRow({
					available: contentWidth(row),
					model: modelRef.current?.getBoundingClientRect().width ?? 0,
					bubbles: bubbles.getBoundingClientRect().width,
					space: Number.parseFloat(getComputedStyle(row).columnGap) || 0,
				}),
			);
		measure();
		const observer = new ResizeObserver(measure);
		for (const element of [row, bubbles, modelRef.current]) if (element) observer.observe(element);
		return () => observer.disconnect();
	}, [active, rowRef, modelRef, bubblesRef]);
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

export type { MentionCandidate } from "./composerSegments";

interface ComposerProps {
	value: string;
	onChange: (value: string) => void;
	readDraft: () => string;
	imageOwner?: PromptImagesOwner;
	acceptsFiles: boolean;
	onAttachmentNotice: (message: string) => void;
	isStreaming: boolean;
	awaitingResponse: boolean;
	growthLimit: ComposerGrowthLimit;
	commands: SlashCommandItem[];
	templatePending: boolean;
	searchMentions: (query: string, signal: AbortSignal) => Promise<MentionCandidate[]>;
	onReferenceQuery?: (query: string | null) => void;
	onOpenFile?: OpenChatFile | undefined;
	view: ComposerView;
	onViewChange: (view: ComposerView) => void;
	recentPrompts: string[];
	models: WireModel[];
	modelsRefreshing: boolean;
	onRefreshModels: (force: boolean) => void;
	currentModel: WireModel | null;
	thinkingLevel: ThinkingLevel;
	modelPreferences: ModelPreferences;
	onSlashActive: (active: boolean) => void;
	onSelectModel: (selection: ModelSelection) => void;
	onSelectThinking: (level: ThinkingLevel) => void;
	onSubmit: (
		text: string,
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
	/** The issues and pull requests a `#` trigger offers, once the host has answered. */
	references?: ReferenceSearch | null;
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
}

export interface ComposerHandle {
	insertText: (text: string) => void;
	insertAtCaret: (text: string) => void;
	applyEdit: (kind: "replace" | "paste", text: string) => void;
	insertAndSubmit: (text: string, behavior: SubmitBehavior) => void;
	insertTemplate: (parsed: ParsedTemplate) => void;
	restoreAttachments: (attachments: ChatAttachment[]) => void;
	openHistory: () => void;
	refocus: () => void;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
	{
		value,
		onChange,
		readDraft,
		imageOwner,
		acceptsFiles,
		onAttachmentNotice,
		isStreaming,
		awaitingResponse,
		growthLimit,
		commands,
		templatePending,
		searchMentions,
		onReferenceQuery,
		onOpenFile,
		view,
		onViewChange,
		recentPrompts,
		models,
		modelsRefreshing,
		onRefreshModels,
		currentModel,
		thinkingLevel,
		modelPreferences,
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
		references = null,
		pullRequestNotice,
		collapsible = false,
		holdOpen = false,
		focusKeys = [],
		activity = null,
		activityPreview,
		outcome = null,
		background,
		placement = "bottom",
	},
	handleRef,
) {
	const t = useT();
	const keys = useLocalKeys("composer", LOCAL_KEY_DEFAULTS.composer);
	const fieldRef = useRef<PromptAreaHandle>(null);
	const boxRef = useRef<HTMLDivElement>(null);
	const editorRef = useRef<HTMLDivElement | null>(null);
	const pickerRef = useRef<ModelEffortPickerHandle>(null);
	const chipsRef = useRef<PromptChipsHandle>(null);
	const caretRef = useRef(0);
	const attachedImages = usePromptImages(imageOwner, acceptsFiles);
	const { images, files, errors: attachmentErrors, uploading } = attachedImages;
	const [submitError, setSubmitError] = useState<string | null>(null);
	const pendingImages = attachedImages.pending;
	const attachmentCount = images.length + files.length;
	useEffect(() => {
		if (attachmentCount === 0) setSubmitError(null);
	}, [attachmentCount]);
	const [field, setField] = useState(() => ({
		source: value,
		segments: plainTextToSegments(value),
		external: false,
	}));
	const [repick, setRepick] = useState<{ index: number; query: string } | null>(null);
	if (field.source !== value) {
		setField({ source: value, segments: plainTextToSegments(value), external: true });
		setRepick(null);
	}
	const [shownView, setShownView] = useState(view);
	const [richSnapshot, setRichSnapshot] = useState<{ source: string; segments: Segment[] } | null>(
		null,
	);
	if (shownView !== view) {
		setShownView(view);
		const restored =
			view === "rich" && richSnapshot?.source === value ? richSnapshot.segments : null;
		setRichSnapshot(view === "raw" ? { source: value, segments: field.segments } : null);
		setRepick(null);
		setField({
			source: value,
			segments: restored ?? plainTextToSegments(value),
			external: true,
		});
	}
	const segments = field.segments;
	const rich = view === "rich";
	const [typingCaret, setTypingCaret] = useState(0);
	const [mentionResults, setMentionResults] = useState<{
		query: string | null;
		items: MentionCandidate[];
	}>({ query: null, items: [] });
	const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
	const mentionMenu = useRef<HTMLDivElement>(null);
	const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
	const [hashActiveUrl, setHashActiveUrl] = useState<string | null>(null);
	const chipPress = useRef<{ modified: boolean; ordinal: number } | null>(null);
	const linkSpans = useRef<MarkdownSpan[]>([]);
	const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number } | null>(
		null,
	);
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
	const viewRowRef = useRef<HTMLFieldSetElement>(null);
	const [draftNeedsExpansion, setDraftNeedsExpansion] = useState(false);
	const expanded = isStreaming || draftNeedsExpansion;

	useLayoutEffect(() => {
		const editor = boxRef.current?.querySelector<HTMLDivElement>(".prompt-area-editor") ?? null;
		editorRef.current = editor;
		if (!editor) return;
		editor.dataset.testid = "chat-input";
		editor.dataset.dictationFallback = "";
		editor.dataset.focusDefault = "";
	}, []);

	const measureDraftExpansion = useCallback(() => {
		const editor = editorRef.current;
		if (!editor) return;
		const styles = getComputedStyle(editor);
		const oneLineHeight =
			Number.parseFloat(styles.lineHeight) +
			Number.parseFloat(styles.paddingTop) +
			Number.parseFloat(styles.paddingBottom);
		setDraftNeedsExpansion(value.includes("\n") || editor.scrollHeight > oneLineHeight + 1);
	}, [value]);

	useLayoutEffect(() => {
		const editor = editorRef.current;
		if (!editor) return;
		measureDraftExpansion();
		const observer = new ResizeObserver(measureDraftExpansion);
		observer.observe(editor);
		return () => observer.disconnect();
	}, [measureDraftExpansion]);

	const slashQuery = slashCommandQuery(value);
	useEffect(() => onSlashActive(slashQuery !== null), [slashQuery, onSlashActive]);

	useEffect(() => {
		if (field.external) editorRef.current?.dispatchEvent(new Event("input", { bubbles: true }));
	}, [field]);

	const focusSelection = useCallback((start: number, end: number = start) => {
		setPendingSelection({ start, end });
	}, []);
	useEffect(() => {
		if (pendingSelection === null) return;
		const handle = fieldRef.current;
		if (handle) {
			handle.focus();
			handle.setSelection(
				editorOffset(segments, pendingSelection.start),
				editorOffset(segments, pendingSelection.end),
			);
		}
		caretRef.current = editorOffset(segments, pendingSelection.start);
		setTypingCaret(caretRef.current);
		setPendingSelection(null);
	}, [pendingSelection, segments]);

	useEffect(() => {
		const editor = editorRef.current;
		if (!editor) return;
		let pointing = false;
		const track = () => {
			const selection = fieldRef.current?.getSelection();
			if (!selection) return;
			caretRef.current = selection.start;
			setTypingCaret(selection.start);
		};
		const point = (event: Event) => {
			pointing = event.type === "pointerdown";
			if (!(event instanceof PointerEvent) || !pointing) return;
			const chip =
				event.target instanceof Element ? event.target.closest("[data-chip-trigger]") : null;
			chipPress.current = chip
				? {
						modified: event.metaKey || event.ctrlKey,
						ordinal: [...editor.querySelectorAll(":scope > [data-chip-trigger]")].indexOf(chip),
					}
				: null;
		};
		const restoreCaret = () => {
			if (!pointing) fieldRef.current?.setSelection(caretRef.current, caretRef.current);
			pointing = false;
		};
		const openLink = (event: globalThis.MouseEvent) => {
			if (!(event.metaKey || event.ctrlKey)) return;
			const at = pointOffset(editor, event.clientX, event.clientY);
			const link = linkSpans.current.find(
				(span) => at !== null && at >= span.start && at < span.end,
			);
			if (!link?.url) return;
			event.preventDefault();
			event.stopPropagation();
			window.open(link.url, "_blank", "noopener,noreferrer");
		};
		document.addEventListener("selectionchange", track);
		editor.addEventListener("click", openLink, true);
		editor.addEventListener("pointerdown", point);
		editor.addEventListener("pointerup", point);
		editor.addEventListener("focus", restoreCaret);
		editor.addEventListener("blur", track);
		return () => {
			document.removeEventListener("selectionchange", track);
			editor.removeEventListener("click", openLink, true);
			editor.removeEventListener("pointerdown", point);
			editor.removeEventListener("pointerup", point);
			editor.removeEventListener("focus", restoreCaret);
			editor.removeEventListener("blur", track);
		};
	}, []);

	const readSelection = () => {
		const selection = fieldRef.current?.getSelection();
		if (!selection) return null;
		return {
			start: sourceOffset(segments, selection.start),
			end: sourceOffset(segments, selection.end),
		};
	};
	const caret = () => sourceOffset(segments, caretRef.current);

	const replaceDraft = useCallback(
		(text: string, caret?: number, focus = true) => {
			const selection = caret ?? text.length;
			recallIdxRef.current = null;
			setSlotSession(null);
			setSubmitError(null);
			onChange(text);
			if (focus) focusSelection(selection);
			else caretRef.current = selection;
		},
		[onChange, focusSelection],
	);

	const [dictating, setDictating] = useState(false);
	useEffect(() => {
		const element = boxRef.current;
		if (!element) return;
		const onDictation = (event: Event) => {
			if (event instanceof CustomEvent)
				setDictating(Reflect.get(Object(event.detail), "listening") === true);
		};
		element.addEventListener(DICTATION_EVENT, onDictation);
		return () => element.removeEventListener(DICTATION_EVENT, onDictation);
	}, []);

	useEffect(() => {
		const editor = editorRef.current;
		if (!editor) return;
		const onBeforeInput = (event: InputEvent) => {
			if (uploading) {
				event.preventDefault();
				return;
			}
			const text = nativeLineBreakText(event);
			if (text === null) return;
			event.preventDefault();
			insertPlainText(editor, text);
		};
		editor.addEventListener("beforeinput", onBeforeInput, true);
		return () => editor.removeEventListener("beforeinput", onBeforeInput, true);
	}, [uploading]);

	const typed = repick ? null : typedTrigger(segments, typingCaret);
	const mentionQuery = repick?.query ?? (typed?.char === FILE_TRIGGER ? typed.query : null);
	const hashQuery = typed?.char === PR_TRIGGER ? typed.query : null;
	const menuKey = repick
		? `chip ${repick.index} ${repick.query}`
		: typed
			? `${typed.char} ${typed.start} ${typed.query}`
			: null;
	const mentionCandidates = mentionResults.query === mentionQuery ? mentionResults.items : [];
	useEffect(() => {
		if (menuKey === null) setMentionDismissed(null);
	}, [menuKey]);
	useEffect(() => {
		if (mentionQuery === null) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			void searchMentions(mentionQuery, controller.signal).then((items) => {
				if (!controller.signal.aborted) setMentionResults({ query: mentionQuery, items });
			});
		}, 120);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [mentionQuery, searchMentions]);
	useEffect(() => onReferenceQuery?.(hashQuery), [hashQuery, onReferenceQuery]);
	useEffect(() => {
		setMentionActiveIndex(0);
	}, [mentionQuery]);
	useEffect(() => {
		setHashActiveUrl(null);
	}, [hashQuery]);

	const [focusInside, setFocusInside] = useState(false);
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
	const [maximize, setMaximize] = useState(false);
	const island = ISLAND[top ? "header" : "bottom"];
	const [pickerHold, setPickerHold] = useState(false);
	const holdForChips =
		top && (attachmentCount > 0 || attachmentErrors.length > 0 || pendingImages > 0);
	const collapsed = isComposerCollapsed({
		collapsible,
		holdOpen: holdOpen || holdForChips || pickerHold,
		empty,
	});
	const maximized = maximize && !collapsed && !top;
	const menuEdge = maximized ? "top-40" : top ? "top-full mt-4" : "bottom-full mb-4";
	const footer = useFooterFit(!collapsed, shellRef, footerBubblesRef, controlsRef);
	const islandOwnRow = useIslandRow(
		collapsed && background !== undefined,
		islandRowRef,
		modelBubbleRef,
		islandBubblesRef,
	);
	const bubbleRow = footer.ownRow;
	const footerRow = bubbleRow ? "row-start-3" : "row-start-2";
	useLayoutEffect(() => {
		const editor = editorRef.current;
		if (!collapsed || !editor) return;
		editor.scrollLeft = 0;
		editor.scrollTop = 0;
	}, [collapsed]);

	const canSubmit = (raw: string) =>
		!dictating &&
		!templatePending &&
		pendingImages === 0 &&
		!uploading &&
		(!!raw.trim() || attachmentCount > 0);
	const canSend = canSubmit(value);

	const openModelPicker = (query: string) => {
		setPickerHold(true);
		replaceDraft("");
		pickerRef.current?.open(query);
	};

	const submitText = (raw: string, behavior: SubmitBehavior) => {
		if (!canSubmit(raw)) return;
		const text = raw;
		const modelQuery = parseModelCommand(text);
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
			setMaximize(false);
			onChange(withoutSentDraft(readDraft(), sentDraft));
			attachedImages.clearSent(sentChips);
			recallIdxRef.current = null;
			setSlotSession(null);
		};
		let disposition: ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>;
		try {
			disposition = onSubmit(
				text,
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

	const holdText = (text: string) => onChange(withRestoredDraft(text, readDraft()));

	const applySegments = (next: Segment[], caretAt: number, selectionEnd = caretAt) => {
		if (uploading || dictating) return;
		const source = segmentsSource(next, rich);
		recallIdxRef.current = null;
		setSlotSession(null);
		setSubmitError(null);
		setRepick(null);
		setField({ source, segments: next, external: true });
		onChange(source);
		focusSelection(sourceOffset(next, caretAt), sourceOffset(next, selectionEnd));
	};
	const insertAt = (start: number, end: number, inserted: Segment[]) =>
		applySegments(
			replaceEditorRange(segments, start, end, inserted),
			start + editorLength(inserted),
		);
	const textSegment = (text: string): Segment => ({ type: "text", text });

	const pickMention = (candidate: MentionCandidate) => {
		if (repick && segments[repick.index]?.type !== "chip") return;
		const range = repick ? chipEditorRange(segments, repick.index) : typed;
		if (!range) return;
		setMentionDismissed(null);
		if (candidate.kind === "dir") {
			insertAt(range.start, range.end, [textSegment(`${FILE_TRIGGER}${candidate.path}/`)]);
			return;
		}
		const mention = rich
			? fileChip(candidate.path)
			: textSegment(`${FILE_TRIGGER}${candidate.path}`);
		insertAt(range.start, range.end, repick ? [mention] : [mention, textSegment(" ")]);
	};

	const pickHash = (index: number) => {
		const reference = references?.references[index];
		if (!reference || !typed) return;
		insertAt(typed.start, typed.end, [
			rich ? referenceChip(reference) : textSegment(reference.url),
			textSegment(" "),
		]);
	};

	const onChipClick = (chip: ChipSegment) => {
		const press = chipPress.current;
		chipPress.current = null;
		const chips = segments.flatMap((segment, at) => (segment.type === "chip" ? [at] : []));
		const index =
			(press ? chips[press.ordinal] : undefined) ??
			segments.findIndex(
				(segment) =>
					segment.type === "chip" &&
					segment.trigger === chip.trigger &&
					segment.value === chip.value,
			);
		if (index < 0) return;
		if (chip.trigger === PASTE_TRIGGER) {
			const { start, end } = chipEditorRange(segments, index);
			insertAt(start, end, [textSegment(chip.value)]);
			return;
		}
		if (press?.modified) {
			if (chip.trigger === FILE_TRIGGER) onOpenFile?.(chip.value.replace(/[/\\]$/, ""));
			else if (chip.trigger === PR_TRIGGER)
				window.open(chip.value, "_blank", "noopener,noreferrer");
			return;
		}
		if (chip.trigger === FILE_TRIGGER) {
			setMentionDismissed(null);
			setRepick({ index, query: /^(.*[/\\])?[^/\\]+[/\\]?$/.exec(chip.value)?.[1] ?? "" });
		}
	};

	const slashCompletion = useSlashCommandCompletion({
		value,
		commands,
		onSelect: (command) => {
			if (isModelCommand(command)) openModelPicker("");
			else if (command.source === "prompt" && onPickTemplate) onPickTemplate(command.name);
			else if (rich) {
				const chipped = [commandChip(command.name), textSegment(" ")];
				applySegments(chipped, editorLength(chipped));
			} else replaceDraft(selectedSlashCommandValue(command));
		},
	});

	const prChipRef = useRef<HTMLButtonElement>(null);
	const pickPullRequest = (index: number) => {
		const pr = pullRequests?.pick(index);
		const argument = slashArgument(value, commands);
		if (!pr || !argument) return;
		const start = editorOffset(segments, argument.start);
		insertAt(start, editorLength(segments), [textSegment(`${pr.url} `)]);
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
	const tintArgument = slots ? null : slashArgument(value, commands);
	const tintLink = tintArgument?.query.split(/\s/)[0] ?? "";
	const promptTint = tintArgument
		? slashArgumentTint(value, tintArgument, pullRequestReferenceOf(tintLink) ? tintLink.length : 0)
		: null;
	useEffect(() => {
		const editor = editorRef.current;
		if (!editor) return;
		const spans: HighlightSpan[] = [];
		const add = (name: HighlightSpan["name"], start: number, end: number) =>
			spans.push({ name, start: editorOffset(segments, start), end: editorOffset(segments, end) });
		if (!collapsed && slots && !uploading) {
			let at = 0;
			for (const run of highlightSegments(value, slots, slotIdx)) {
				if (run.state !== "plain") add(`composer-slot-${run.state}`, at, at + run.text.length);
				at += run.text.length;
			}
		}
		if (!collapsed && promptTint) {
			for (const run of promptTint) {
				if (run.tone !== "plain")
					add(`composer-${run.tone}`, run.start, run.start + run.text.length);
			}
		}
		const markdown = rich ? markdownSpans(shownText(segments)) : [];
		linkSpans.current = markdown.filter((span) => span.kind === "link");
		for (const span of markdown) spans.push({ name: `composer-${span.kind}`, ...span });
		setComposerHighlights(boxRef, editor, spans);
	});
	useEffect(() => () => clearComposerHighlights(boxRef), []);

	const slashOpen = !uploading && slashCompletion.open;
	const mentionOpen =
		!uploading &&
		mentionQuery !== null &&
		mentionDismissed !== menuKey &&
		mentionCandidates.length > 0;
	const hashOpen =
		!uploading &&
		hashQuery !== null &&
		mentionDismissed !== menuKey &&
		prCompletion.argument === null &&
		references !== null;
	const hashRows = references?.references ?? [];
	const hashCount = hashRows.length;
	const hashActive = Math.max(
		hashRows.findIndex((row) => row.url === hashActiveUrl),
		0,
	);
	const menuOpen = mentionOpen || hashOpen || slashOpen || prMenuOpen;
	const slotsActive = slots !== null && !uploading;
	useEffect(() => {
		if (!mentionOpen) return;
		mentionMenu.current
			?.querySelectorAll<HTMLElement>('[data-testid="mention-item"]')
			[mentionActiveIndex]?.scrollIntoView({ block: "nearest" });
	}, [mentionOpen, mentionActiveIndex, mentionCandidates.length]);

	const openHistory = () => {
		setMentionDismissed(menuKey);
		setRepick(null);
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
			const at = Math.min(caret(), value.length);
			const before = value.slice(0, at);
			const after = value.slice(at);
			const lead = before === "" || /\s$/.test(before) ? "" : " ";
			const trail = after === "" || /^\s/.test(after) ? "" : " ";
			replaceDraft(
				`${before}${lead}${text}${trail}${after}`,
				before.length + lead.length + text.length,
			);
		},
		applyEdit: (kind: "replace" | "paste", text: string) => {
			const editor = editorRef.current;
			const focused = editor !== null && editor === document.activeElement;
			if (kind === "replace") {
				replaceDraft(text, text.length, focused);
				return;
			}
			const selection = focused ? readSelection() : null;
			const start = selection?.start ?? value.length;
			const end = selection?.end ?? value.length;
			replaceDraft(
				`${value.slice(0, start)}${text}${value.slice(end)}`,
				start + text.length,
				focused,
			);
		},
		insertAndSubmit: (text: string, behavior: SubmitBehavior) =>
			uploading
				? holdText(text)
				: canSubmit(text)
					? submitText(text, behavior)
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
			focusSelection(caret());
		},
		openHistory,
		refocus: () => {
			const slot = slots?.[slotIdx];
			if (slot) focusSelection(slot.start, slot.end);
			else focusSelection(caret());
		},
	}));

	const submit = (behavior: SubmitBehavior) => {
		submitText(finalizeTemplateSlotSession(value, slotSession), behavior);
	};

	const stepSlot = (direction: 1 | -1) => {
		if (!slotSession) return;
		const transition = stepTemplateSlotSession(value, slotSession, direction);
		if (transition.value !== value) onChange(transition.value);
		setSlotSession(transition.session);
		focusSelection(transition.selection.start, transition.selection.end);
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (isImeComposing(e.nativeEvent)) return;
		if (uploading && e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
			e.preventDefault();
			attachedImages.cancelUpload();
			return;
		}
		if ((uploading || dictating) && editsField(e)) {
			e.preventDefault();
			return;
		}
		const local = keys.match(e.nativeEvent);
		if (onEnterTranscript && local === "composer.enterTranscript") {
			e.preventDefault();
			const selection = readSelection();
			const atStart = selection?.start === 0 && selection.end === 0;
			if (composerTranscriptStep(draftNeedsExpansion, atStart) === "enter") onEnterTranscript();
			else focusSelection(0);
			return;
		}
		if (local === "composer.bold") {
			e.preventDefault();
			const selection = fieldRef.current?.getSelection();
			if (!selection || selection.start === selection.end) return;
			const bold = toggleBold(segments, selection.start, selection.end);
			applySegments(bold.segments, bold.start, bold.end);
			return;
		}
		if (local === "composer.interrupt" || local === "composer.followUp") {
			e.preventDefault();
			submit(isStreaming ? (local === "composer.interrupt" ? "interrupt" : "followUp") : "send");
			return;
		}
		const fixed = local === null && !e.altKey && !e.ctrlKey && !e.metaKey;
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
			const count = mentionCandidates.length;
			if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey) {
				e.preventDefault();
				const step = e.key === "ArrowDown" ? 1 : -1;
				setMentionActiveIndex((index) => (index + step + count) % count);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setMentionDismissed(menuKey);
				setRepick(null);
				return;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const candidate = mentionCandidates[mentionActiveIndex];
				if (candidate) pickMention(candidate);
				return;
			}
		}
		if (fixed && hashOpen) {
			if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey && hashCount > 0) {
				e.preventDefault();
				const step = e.key === "ArrowDown" ? 1 : -1;
				setHashActiveUrl(hashRows[(hashActive + step + hashCount) % hashCount]?.url ?? null);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setMentionDismissed(menuKey);
				return;
			}
			if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && hashCount > 0) {
				e.preventDefault();
				pickHash(hashActive);
				return;
			}
		}
		if (fixed && prMenuOpen && prCompletion.handleKeyDown(e)) return;
		if (fixed && slashOpen && slashCompletion.handleKeyDown(e)) return;
		const shiftTabOut = composerShiftTabOut(e, menuOpen || slotsActive);
		if (shiftTabOut && (onShiftTabOut?.() || chipsRef.current?.focus())) {
			e.preventDefault();
			return;
		}
		if (
			onScrollTranscript &&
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
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			if (!hasPlatformModifier(e.nativeEvent)) submit(isStreaming ? "steer" : "send");
		}
	};

	const questionWarning = awaitingResponse && focusInside;
	const sendMenu = isStreaming && (!collapsed || focusInside);
	const islandStatus =
		collapsed && value === "" && !questionWarning
			? activity
				? { kind: "live" as const, node: <LiveActivity status={activity} /> }
				: outcome && !isStreaming
					? { kind: "outcome" as const, node: <RoundOutcomeFlash {...outcome} /> }
					: null
			: null;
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
	);
	const onRawPaste = (e: ClipboardEvent<HTMLDivElement>) => {
		onPaste(e);
		if (e.defaultPrevented) return;
		if (uploading) {
			e.preventDefault();
			return;
		}
		const text = plainPasteText(e.clipboardData);
		if (!rich) {
			e.preventDefault();
			if (text) insertPlainText(e.currentTarget, text);
			return;
		}
		if (!text || e.clipboardData.types.includes(SEGMENTS_CLIPBOARD_TYPE)) return;
		if (isLongPaste(text)) {
			e.preventDefault();
			const at = fieldRef.current?.getSelection() ?? {
				start: editorLength(segments),
				end: editorLength(segments),
			};
			const label = t("chat.composer.pastedText", { count: pasteLineCount(text) });
			insertAt(at.start, at.end, [pasteChip(text, label)]);
			return;
		}
		clearPasteTarget(e.currentTarget);
	};
	const rewriteCopiedChips = (e: ClipboardEvent<HTMLDivElement>) => {
		const source = clipboardSource(e.clipboardData.getData(SEGMENTS_CLIPBOARD_TYPE), rich);
		if (source !== null) e.clipboardData.setData("text/plain", source);
	};
	const onFieldChange = (next: Segment[]) => {
		if (uploading) {
			setField({ source: value, segments: [...field.segments], external: true });
			return;
		}
		const source = segmentsSource(next, rich);
		const selection = fieldRef.current?.getSelection();
		const nextCaret = selection ? sourceOffset(next, selection.start) : source.length;
		if (selection) {
			caretRef.current = selection.start;
			setTypingCaret(selection.start);
		}
		setRepick(null);
		setField({ source, segments: next, external: false });
		setSubmitError(null);
		const recalled = recallIdxRef.current;
		if (recalled !== null && source !== recentPrompts[recalled]) recallIdxRef.current = null;
		if (slotSession) {
			setSlotSession(applyTemplateSlotEdit(value, source, nextCaret, slotSession));
		}
		onChange(source);
	};
	const placeholder = islandStatus
		? ""
		: awaitingResponse
			? t("chat.composer.placeholderQuestion")
			: isStreaming
				? t("chat.composer.placeholderStreaming")
				: expanded && !collapsed
					? t("chat.composer.placeholderExpanded")
					: t("chat.composer.placeholder");
	useLayoutEffect(() => {
		const editor = editorRef.current;
		if (!editor) return;
		editor.setAttribute("aria-placeholder", placeholder);
		if (uploading || dictating) editor.setAttribute("aria-readonly", "true");
		else editor.removeAttribute("aria-readonly");
	}, [placeholder, uploading, dictating]);
	const refocusField = () => focusSelection(caret());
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

	return (
		<fieldset
			data-testid="chat-composer"
			data-expanded={expanded}
			data-collapsed={collapsed}
			data-streaming={isStreaming}
			data-view={view}
			data-maximized={maximized}
			aria-label={t("chat.composer.label")}
			onDragOver={onDragOver}
			onDrop={onDrop}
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
				}, 0);
			}}
			onMouseDown={(e) => {
				if (collapsed && e.button === 0 && isChipPress(e, shellRef.current?.parentElement)) {
					e.preventDefault();
					return;
				}
				if (collapsed && isIslandPress(e, shellRef.current)) {
					if (e.target instanceof Node && editorRef.current?.contains(e.target)) return;
					e.preventDefault();
					if (e.target instanceof Element && e.target.closest("button")) return;
					fieldRef.current?.focus();
					return;
				}
				if (isComposerDeadZone(e, shellRef.current)) {
					e.preventDefault();
					fieldRef.current?.focus();
				}
			}}
			className={cn(
				"relative m-0 flex min-w-0 shrink-0 flex-col border-0 bg-container-workspace-bg p-0",
				maximized && "min-h-0 flex-1",
				top
					? collapsed
						? "col-start-1 row-start-1 self-center bg-transparent"
						: "col-span-2 col-start-1 row-start-2 border-border-muted border-b"
					: !collapsed && "border-border-muted border-t",
			)}
		>
			{collapsed ? null : prMenuOpen && pullRequests ? (
				<PullRequestCompletionMenu
					completion={pullRequests}
					activeIndex={prCompletion.activeIndex}
					onPick={pickPullRequest}
					onHover={prCompletion.setActiveIndex}
					firstChipRef={prChipRef}
					onLeaveFilters={() => fieldRef.current?.focus()}
					{...(pullRequestNotice ? { notice: pullRequestNotice } : {})}
					anchor={maximized ? viewRowRef : shellRef}
					side={maximized || top ? "bottom" : "top"}
					className="w-[min(36rem,var(--radix-popover-trigger-width))]"
				/>
			) : hashOpen && references ? (
				<ReferenceMenu
					references={references.references}
					problem={references.problem}
					activeIndex={hashActive}
					onPick={pickHash}
					onHover={(index) => setHashActiveUrl(hashRows[index]?.url ?? null)}
					onRetry={references.retry}
					className={cn("absolute left-12", menuEdge)}
				/>
			) : mentionOpen ? (
				<div
					ref={mentionMenu}
					data-testid="mention-menu"
					className={cn(
						"absolute left-12 max-h-[40vh] w-[min(28rem,90%)] overflow-y-auto rounded-md border border-border-default bg-container-elevated-bg p-4 shadow-[var(--shadow-md)]",
						menuEdge,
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
				</div>
			) : slashOpen ? (
				<SlashCommandMenu
					commands={slashCompletion.matches}
					activeIndex={slashCompletion.activeIndex}
					onSelect={slashCompletion.pick}
					className={cn("absolute left-12", menuEdge)}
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
				/>
			) : null}

			{slots && !uploading && !menuOpen && !collapsed ? (
				<TemplateSlotHint
					activeIndex={slotIdx}
					count={slots.length}
					onNext={() => stepSlot(1)}
					className={cn("absolute left-12", menuEdge)}
				/>
			) : null}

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
				{collapsed ? null : (
					<fieldset
						ref={viewRowRef}
						aria-label={t("chat.composer.view.label")}
						className="m-0 mb-4 flex shrink-0 items-center justify-end gap-2 border-0 p-0"
					>
						{(["rich", "raw"] as const).map((option) => (
							<ToggleSegment
								key={option}
								testid={`composer-view-${option}`}
								label={t(option === "rich" ? "chat.composer.view.rich" : "chat.composer.view.raw")}
								active={view === option}
								onClick={() => {
									onViewChange(option);
									refocusField();
								}}
							/>
						))}
						{top ? null : (
							<IconButton
								icon={maximized ? CollapseField : ExpandField}
								data-testid="composer-expand"
								aria-pressed={maximized}
								selected={maximized}
								size="s"
								label={t(maximized ? "chat.composer.restoreField" : "chat.composer.expandField")}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => setMaximize(!maximized)}
							/>
						)}
					</fieldset>
				)}
				<div
					ref={shellRef}
					data-testid="chat-composer-shell"
					className={cn(
						"relative w-full max-w-full overflow-hidden border border-control-border-default bg-control-bg bg-clip-padding focus-within:border-control-border-active has-[.prompt-area-editor:focus-visible]:focus-ring",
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
							className="flex min-w-0 flex-1"
						>
							{islandStatus.kind === "live" ? withPreview(islandStatus.node) : islandStatus.node}
						</span>
					) : collapsed && activity ? (
						<LiveActivity status={activity} labelled={false} className="shrink-0" />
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
						ref={boxRef}
						onCopy={rewriteCopiedChips}
						onCut={rewriteCopiedChips}
						className={cn(
							"relative overflow-hidden rounded-sm tr-text-ui",
							collapsed
								? cn(island.editor, islandStatus ? "w-24 flex-none" : "min-w-0 flex-1")
								: cn("col-span-4 col-start-1 row-start-1 min-h-0", maximized && "self-stretch"),
						)}
					>
						<PromptArea
							ref={fieldRef}
							value={segments}
							onChange={onFieldChange}
							markdown={rich}
							markdownHeadings={rich}
							submitOnEnter={false}
							onChipClick={onChipClick}
							minHeight={0}
							aria-label={t("chat.composer.fieldLabel")}
							onKeyDown={onKeyDown}
							onRawPaste={onRawPaste}
							className={cn(
								"chat-prompt-area tr-text-ui text-text-default [&_.prompt-area-editor]:overflow-x-hidden [&_.prompt-area-editor]:rounded-sm",
								collapsed
									? cn(
											"[&_.prompt-area-editor]:overflow-y-hidden [&_.prompt-area-editor]:whitespace-pre [&_.prompt-area-editor]:px-4",
											island.fieldInset,
										)
									: cn(
											"[&_.prompt-area-editor]:min-h-[calc(1lh+var(--space-8)+var(--space-8))]! [&_.prompt-area-editor]:overflow-y-auto [&_.prompt-area-editor]:px-12 [&_.prompt-area-editor]:py-8",
											maximized
												? "h-full [&>div]:h-full [&_.prompt-area-editor]:h-full"
												: COMPOSER_EDITOR_LIMIT_CLASS[growthLimit],
										),
							)}
						/>
						{value === "" && placeholder ? (
							<div
								aria-hidden
								className={cn(
									"pointer-events-none absolute inset-x-0 top-0 truncate text-text-muted",
									collapsed ? cn("px-4", island.editorInset) : "px-12 py-8",
								)}
							>
								{placeholder}
							</div>
						) : null}
					</div>
					{collapsed && !focusInside && focusKeys.length > 0 ? (
						<Keycaps keys={focusKeys} className="shrink-0 @max-xs:hidden" />
					) : null}
					{collapsed || !background ? null : (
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
							!collapsed && cn("col-start-4 ml-4 self-end", footerRow),
						)}
					>
						<span className={cn("contents", collapsed && !focusInside && "hidden")}>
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
								className={cn(collapsed && "@max-xs:hidden")}
							/>
						</span>
						{isStreaming ? (
							<Button
								variant="ghost"
								size="m"
								iconLeft={StopFill}
								data-testid="chat-abort"
								aria-label={t("chat.composer.stop")}
								tooltip={t("chat.composer.stop")}
								onClick={onAbort}
								className={cn("shrink-0", STOP_COMPACT, collapsed && island.stop)}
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
							)}
						>
							<button
								type="button"
								data-testid="chat-send"
								aria-label={isStreaming ? t("chat.composer.steer") : t("chat.composer.send")}
								onClick={() => {
									submit(isStreaming ? "steer" : "send");
									editorRef.current?.focus({ preventScroll: true });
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
										: isStreaming
											? "rounded-r-none pr-4"
											: "pr-12",
								)}
							>
								<ArrowUp className={cn("size-16", COMPACT_ONLY, collapsed && "@md:block")} />
								<span className={cn(WIDE_ONLY, collapsed && "hidden")}>
									{isStreaming ? t("chat.composer.steer") : t("chat.composer.send")}
								</span>
								<kbd aria-hidden className={cn(KEYCAP, WIDE_ONLY, collapsed && "hidden")}>
									<EnterKey className="size-12" />
								</kbd>
							</button>
							{sendMenu ? (
								<Popover open={sendMenuOpen} onOpenChange={setSendMenuOpen}>
									<IconTooltip label={t("chat.composer.sendOptions")} wrapTrigger>
										<PopoverTrigger asChild>
											<button
												type="button"
												data-testid="send-menu"
												aria-label={t("chat.composer.sendOptions")}
												className={cn(
													SEND_MORE,
													collapsed && "rounded-r-sm pr-4 pl-0",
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
		</fieldset>
	);
});
