import {
	RiArrowUpLine as ArrowUp,
	RiRobot2Line as Bot,
	RiArrowDownSLine as ChevronDown,
	RiCornerDownLeftLine as EnterKey,
	RiFileLine as FileIcon,
	RiFolderLine as FolderIcon,
	RiHistoryLine as History,
	RiSparkling2Line as Sparkles,
	RiStopFill as StopFill,
} from "@remixicon/react";
import type { ComposerGrowthLimit, ThinkingLevel, WireModel } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton, InlineButton } from "@thinkrail/ui/button";
import { hasPlatformModifier, isImeComposing, keyCap } from "@thinkrail/ui/keyboard";
import { Keycaps } from "@thinkrail/ui/keycaps";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import {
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
	usePendingSelection,
	useSlashCommandCompletion,
} from "@/prompt";
import { DICTATION_EVENT } from "@/speech";
import type { PromptFile } from "@/store";
import {
	type AgentChoice,
	type AgentInvocation,
	type AgentMenu,
	agentInvocation,
	agentInvocationTint,
	agentMatches,
} from "./agentInvocation";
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
import { isModelCommand, parseBestOfCommand, parseModelCommand } from "./nativeCommands";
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
	"a,button,input,label,select,textarea,[role='button'],[role='menuitem'],[role='option']";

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
	focusInside,
	empty,
}: {
	collapsible: boolean;
	holdOpen: boolean;
	focusInside: boolean;
	empty: boolean;
}): boolean {
	return collapsible && !holdOpen && (!focusInside || empty);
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

export interface MentionCandidate {
	path: string;
	name: string;
	kind: "file" | "dir";
}

export type MentionItem =
	| { kind: "agent"; agent: AgentChoice }
	| { kind: "file"; candidate: MentionCandidate };

export interface MentionMenu {
	agents: AgentChoice[];
	agentsOff: boolean;
	items: MentionItem[];
}

export function mentionMenu({
	query,
	atStart,
	agents,
	files,
}: {
	query: string | null;
	atStart: boolean;
	agents: AgentMenu | null;
	files: readonly MentionCandidate[];
}): MentionMenu {
	if (query === null) return { agents: [], agentsOff: false, items: [] };
	const matched = atStart && agents ? agentMatches(query, agents) : [];
	const shown = agents?.enabled ? matched : [];
	return {
		agents: shown,
		agentsOff: agents?.enabled === false && matched.length > 0,
		items: [
			...shown.map((agent): MentionItem => ({ kind: "agent", agent })),
			...files.map((candidate): MentionItem => ({ kind: "file", candidate })),
		],
	};
}

function activeToken(value: string, caret: number): { token: string; start: number } {
	const match = /(\S+)$/.exec(value.slice(0, caret));
	if (!match) return { token: "", start: caret };
	return { token: match[0], start: caret - match[0].length };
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
	mentionCandidates: MentionCandidate[];
	agents?: AgentMenu | null;
	onStartAgent?:
		| ((
				invocation: AgentInvocation,
		  ) => ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>)
		| undefined;
	onOpenAgentSettings?: (() => void) | undefined;
	/** `/best-of [task]` opens the best-of dialog with the task instead of sending. */
	onBestOf?: ((task: string) => void) | undefined;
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
		mentionCandidates,
		agents = null,
		onStartAgent,
		onOpenAgentSettings,
		onBestOf,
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
	},
	handleRef,
) {
	const t = useT();
	const keys = useLocalKeys("composer", LOCAL_KEY_DEFAULTS.composer);
	const ref = useRef<HTMLTextAreaElement>(null);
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
	const mentionMenuRef = useRef<HTMLDivElement>(null);
	const [mentionDismissed, setMentionDismissed] = useState(false);
	const [sendMenuOpen, setSendMenuOpen] = useState(false);
	const recallIdxRef = useRef<number | null>(null);
	const [slotSession, setSlotSession] = useState<TemplateSlotSessionState | null>(null);
	const slots = slotSession?.slots ?? null;
	const slotIdx = slotSession?.activeIndex ?? 0;
	const backdropRef = useRef<HTMLDivElement | null>(null);
	const editorSizerRef = useRef<HTMLDivElement | null>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const footerBubblesRef = useRef<HTMLDivElement>(null);
	const islandRowRef = useRef<HTMLDivElement>(null);
	const modelBubbleRef = useRef<HTMLSpanElement>(null);
	const islandBubblesRef = useRef<HTMLDivElement>(null);
	const controlsRef = useRef<HTMLDivElement>(null);
	const [draftNeedsExpansion, setDraftNeedsExpansion] = useState(false);
	const expanded = isStreaming || draftNeedsExpansion;
	const syncBackdropScroll = useCallback(() => {
		const backdrop = backdropRef.current;
		const textarea = ref.current;
		if (!backdrop || !textarea) return;
		backdrop.scrollLeft = textarea.scrollLeft;
		backdrop.scrollTop = textarea.scrollTop;
	}, []);
	const attachBackdrop = useCallback(
		(el: HTMLDivElement | null) => {
			backdropRef.current = el;
			syncBackdropScroll();
		},
		[syncBackdropScroll],
	);
	const measureDraftExpansion = useCallback(() => {
		const sizer = editorSizerRef.current;
		if (!sizer) return;
		const styles = getComputedStyle(sizer);
		const oneLineHeight =
			Number.parseFloat(styles.lineHeight) +
			Number.parseFloat(styles.paddingTop) +
			Number.parseFloat(styles.paddingBottom);
		setDraftNeedsExpansion(value.includes("\n") || sizer.scrollHeight > oneLineHeight + 1);
	}, [value]);

	useLayoutEffect(() => {
		const sizer = editorSizerRef.current;
		if (!sizer) return;
		measureDraftExpansion();
		const observer = new ResizeObserver(measureDraftExpansion);
		observer.observe(sizer);
		return () => observer.disconnect();
	}, [measureDraftExpansion]);

	useLayoutEffect(() => {
		syncBackdropScroll();
	});

	const { token, start } = activeToken(value, caret);
	const mentionQuery = token.startsWith("@") ? token.slice(1) : null;
	const slashQuery = slashCommandQuery(value);

	useEffect(() => onMentionQuery(mentionQuery), [mentionQuery, onMentionQuery]);
	useEffect(() => onSlashActive(slashQuery !== null), [slashQuery, onSlashActive]);
	useEffect(() => {
		setMentionActiveIndex(0);
		setMentionDismissed(false);
	}, [mentionQuery]);

	const menu = mentionMenu({
		query: mentionQuery,
		atStart: start === 0,
		agents: onStartAgent ? agents : null,
		files: mentionCandidates,
	});
	const mentionItems = menu.items;
	const mentionOpen =
		!uploading &&
		!mentionDismissed &&
		mentionQuery !== null &&
		(mentionItems.length > 0 || menu.agentsOff);
	useEffect(() => {
		if (!mentionOpen) return;
		mentionMenuRef.current
			?.querySelectorAll<HTMLElement>("[data-mention-option]")
			[mentionActiveIndex]?.scrollIntoView({ block: "nearest" });
	}, [mentionOpen, mentionActiveIndex, mentionItems.length]);
	const invocationOf = (raw: string) => (onStartAgent ? agentInvocation(raw, agents) : null);
	const invocation = invocationOf(value);

	const focusSelection = usePendingSelection(ref, setCaret);

	const replaceDraft = useCallback(
		(text: string, caret?: number, focus = true) => {
			const selection = caret ?? text.length;
			recallIdxRef.current = null;
			setSlotSession(null);
			setSubmitError(null);
			onChange(text);
			if (focus) focusSelection(selection);
			else setCaret(selection);
		},
		[onChange, focusSelection],
	);

	const [dictating, setDictating] = useState(false);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const onDictation = (event: Event) => {
			if (event instanceof CustomEvent)
				setDictating(Reflect.get(Object(event.detail), "listening") === true);
		};
		element.addEventListener(DICTATION_EVENT, onDictation);
		return () => element.removeEventListener(DICTATION_EVENT, onDictation);
	}, []);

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
	const island = ISLAND[top ? "header" : "bottom"];
	const [pickerHold, setPickerHold] = useState(false);
	const holdForChips =
		top && (attachmentCount > 0 || attachmentErrors.length > 0 || pendingImages > 0);
	const collapsed = isComposerCollapsed({
		collapsible,
		holdOpen: holdOpen || holdForChips || pickerHold,
		focusInside,
		empty,
	});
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
		const textarea = ref.current;
		if (!collapsed || !textarea) return;
		textarea.scrollLeft = 0;
		textarea.scrollTop = 0;
	}, [collapsed]);

	const [startingAgent, setStartingAgent] = useState(false);
	const holdAgentStart = () => {
		setStartingAgent(true);
		return () => setStartingAgent(false);
	};
	const canSubmit = (raw: string) => {
		if (dictating || templatePending || pendingImages > 0 || uploading || startingAgent)
			return false;
		const started = invocationOf(raw);
		return started ? started.task !== "" : !!raw.trim() || attachmentCount > 0;
	};
	const canSend = canSubmit(value);

	const openModelPicker = (query: string) => {
		setPickerHold(true);
		replaceDraft("");
		pickerRef.current?.open(query);
	};

	const submitText = (raw: string, behavior: SubmitBehavior) => {
		if (!canSubmit(raw)) return;
		const started = invocationOf(raw);
		if (started && onStartAgent) {
			if (attachmentCount > 0) setSubmitError(t("chat.composer.agentAttachments"));
			else dispatch(() => onStartAgent(started), false);
			return;
		}
		const text = raw.trim();
		const modelQuery = parseModelCommand(text);
		if (modelQuery !== null) {
			openModelPicker(modelQuery);
			return;
		}
		const bestOfTask = onBestOf ? parseBestOfCommand(text) : null;
		if (bestOfTask !== null && onBestOf) {
			replaceDraft("");
			onBestOf(bestOfTask);
			return;
		}
		dispatch((upload) =>
			onSubmit(
				text,
				images.map(({ name, content }) => ({ name, content })),
				behavior,
				files,
				{ signal: upload.signal, onCopied: attachedImages.markCopied },
			),
		);
	};

	const dispatch = (
		send: (
			upload: AbortController,
		) => ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>,
		holdsUpload = true,
	) => {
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
			onChange(withoutSentDraft(readDraft(), sentDraft));
			attachedImages.clearSent(sentChips);
			recallIdxRef.current = null;
			setSlotSession(null);
		};
		let disposition: ComposerSubmitDisposition | Promise<ComposerSubmitDisposition>;
		try {
			disposition = send(upload);
		} catch {
			disposition = failed;
		}
		if (!(disposition instanceof Promise)) {
			settle(disposition);
			return;
		}
		const release = holdsUpload ? attachedImages.holdForUpload(upload) : holdAgentStart();
		void disposition
			.catch(() => failed)
			.then((settled) => {
				release();
				settle(settled);
			})
			.finally(release);
	};

	const holdText = (text: string) => onChange(withRestoredDraft(text, readDraft()));

	const pickMention = (item: MentionItem) => {
		if (item.kind === "agent") {
			const head = `@${item.agent.name} `;
			replaceDraft(`${head}${value.slice(caret).trimStart()}`, head.length);
			return;
		}
		const c = item.candidate;
		const before = value.slice(0, start);
		const after = value.slice(caret);
		const file = /^\s/.test(c.path) ? `./${c.path}` : c.path;
		const insert = c.kind === "dir" ? `@${c.path}/` : `${file} `;
		replaceDraft(`${before}${insert}${after}`, before.length + insert.length);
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
	const tintArgument = slots ? null : slashArgument(value, commands);
	const tintLink = tintArgument?.query.split(/\s/)[0] ?? "";
	const promptTint =
		invocation && !slots
			? agentInvocationTint(value, invocation)
			: tintArgument
				? slashArgumentTint(
						value,
						tintArgument,
						pullRequestReferenceOf(tintLink) ? tintLink.length : 0,
					)
				: null;

	const slashOpen = !uploading && slashCompletion.open;
	const menuOpen = mentionOpen || slashOpen || prMenuOpen;
	const slotsActive = slots !== null && !uploading;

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
			const textarea = ref.current;
			const focused = textarea !== null && textarea === document.activeElement;
			if (kind === "replace") {
				replaceDraft(text, text.length, focused);
				return;
			}
			const start = focused ? textarea.selectionStart : value.length;
			const end = focused ? textarea.selectionEnd : value.length;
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
			focusSelection(caret);
		},
		openHistory,
		refocus: () => {
			const slot = slots?.[slotIdx];
			if (slot) focusSelection(slot.start, slot.end);
			else focusSelection(caret);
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

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (isImeComposing(e.nativeEvent)) return;
		if (uploading && e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
			e.preventDefault();
			attachedImages.cancelUpload();
			return;
		}
		const local = keys.match(e.nativeEvent);
		if (onEnterTranscript && local === "composer.enterTranscript") {
			e.preventDefault();
			const { selectionStart, selectionEnd } = e.currentTarget;
			const atStart = selectionStart === 0 && selectionEnd === 0;
			if (composerTranscriptStep(draftNeedsExpansion, atStart) === "enter") onEnterTranscript();
			else focusSelection(0);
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
		if (fixed && mentionOpen && e.key === "Escape") {
			e.preventDefault();
			setMentionDismissed(true);
			return;
		}
		if (fixed && mentionOpen && mentionItems.length > 0) {
			const menuLen = mentionItems.length;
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
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const item = mentionItems[mentionActiveIndex];
				if (item) pickMention(item);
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
		const field = e.currentTarget;
		if (
			recallKey &&
			e.key === "ArrowUp" &&
			(value === "" || recallAt !== null) &&
			!field.value.slice(0, field.selectionStart).includes("\n") &&
			recentPrompts.length > 0
		) {
			e.preventDefault();
			setSlotSession(null);
			if (recallAt === recentPrompts.length - 1) return;
			const next = recallAt === null ? 0 : Math.min(recallAt + 1, recentPrompts.length - 1);
			const text = recentPrompts[next] ?? "";
			recallIdxRef.current = next;
			onChange(text);
			focusSelection(text.length);
			return;
		}
		if (
			recallKey &&
			e.key === "ArrowDown" &&
			recallAt !== null &&
			!field.value.slice(field.selectionEnd).includes("\n")
		) {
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
		if (e.key === "Enter" && !e.shiftKey && !hasPlatformModifier(e.nativeEvent)) {
			e.preventDefault();
			submit(isStreaming ? "steer" : "send");
		}
	};

	const questionWarning = awaitingResponse && focusInside;
	const sendMenu = isStreaming && invocation === null && (!collapsed || focusInside);
	const sendLabel = invocation
		? t("chat.composer.startAgent", { agent: invocation.agent })
		: isStreaming
			? t("chat.composer.steer")
			: t("chat.composer.send");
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

	const mentionOption = (item: MentionItem, index: number) => {
		const rowClass = cn(
			"flex min-h-menu-row w-full items-center gap-8 rounded-sm px-8 text-left tr-text-ui focus-visible:focus-ring-inset",
			index === mentionActiveIndex ? "bg-control-bg-selected text-text-default" : "text-text-muted",
		);
		if (item.kind === "agent")
			return (
				<button
					key={`agent:${item.agent.name}`}
					type="button"
					data-mention-option
					data-testid="mention-agent"
					data-agent={item.agent.name}
					onClick={() => pickMention(item)}
					className={rowClass}
				>
					<Bot className="size-14 shrink-0" />
					<span className="shrink-0 tr-code-text text-text-default">{`@${item.agent.name}`}</span>
					<span className="min-w-0 truncate tr-text-metadata">{item.agent.description}</span>
				</button>
			);
		const candidate = item.candidate;
		return (
			<button
				key={candidate.path}
				type="button"
				data-mention-option
				data-testid="mention-item"
				onClick={() => pickMention(item)}
				className={rowClass}
			>
				{candidate.kind === "dir" ? (
					<FolderIcon className="size-14 shrink-0" />
				) : (
					<FileIcon className="size-14 shrink-0" />
				)}
				<span className="truncate">{candidate.path}</span>
			</button>
		);
	};

	const { onPaste, onDragOver, onDrop } = attachmentPasteDropHandlers(
		attachedImages,
		onAttachmentNotice,
	);
	const refocusField = () => focusSelection(caret);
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
					if (e.target === ref.current) return;
					e.preventDefault();
					if (e.target instanceof Element && e.target.closest("button")) return;
					ref.current?.focus();
					return;
				}
				if (isComposerDeadZone(e, shellRef.current)) {
					e.preventDefault();
					ref.current?.focus();
				}
			}}
			className={cn(
				"relative m-0 flex min-w-0 shrink-0 flex-col border-0 bg-container-workspace-bg p-0",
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
					onLeaveFilters={() => ref.current?.focus()}
					{...(pullRequestNotice ? { notice: pullRequestNotice } : {})}
					anchor={shellRef}
					side={top ? "bottom" : "top"}
					className="w-[min(36rem,var(--radix-popover-trigger-width))]"
				/>
			) : mentionOpen ? (
				<div
					ref={mentionMenuRef}
					data-testid="mention-menu"
					className={cn(
						"absolute left-12 max-h-[40vh] w-[min(28rem,90%)] overflow-y-auto rounded-md border border-border-default bg-container-elevated-bg p-4 shadow-[var(--shadow-md)]",
						top ? "top-full mt-4" : "bottom-full mb-4",
					)}
				>
					{menu.agents.length > 0 || menu.agentsOff ? (
						<div
							data-testid="mention-section"
							data-section="agents"
							className="px-8 pt-2 pb-2 text-text-subtle tr-text-metadata"
						>
							{t("chat.composer.agentsSection")}
						</div>
					) : null}
					{menu.agentsOff ? (
						<div
							data-testid="mention-agents-off"
							className="flex min-h-menu-row items-center gap-8 px-8 text-text-muted tr-text-ui"
						>
							<Bot className="size-14 shrink-0" />
							<span className="min-w-0 truncate">{t("chat.composer.agentsOff")}</span>
							{onOpenAgentSettings ? (
								<InlineButton
									data-testid="mention-agents-settings"
									onClick={onOpenAgentSettings}
									className="ml-auto shrink-0"
								>
									{t("chat.composer.agentsOffSettings")}
								</InlineButton>
							) : null}
						</div>
					) : null}
					{mentionItems
						.slice(0, menu.agents.length)
						.map((item, index) => mentionOption(item, index))}
					{(menu.agents.length > 0 || menu.agentsOff) && mentionCandidates.length > 0 ? (
						<div
							data-testid="mention-section"
							data-section="files"
							className="px-8 pt-4 pb-2 text-text-subtle tr-text-metadata"
						>
							{t("chat.composer.filesSection")}
						</div>
					) : null}
					{mentionItems
						.slice(menu.agents.length)
						.map((item, index) => mentionOption(item, index + menu.agents.length))}
				</div>
			) : slashOpen ? (
				<SlashCommandMenu
					commands={slashCompletion.matches}
					activeIndex={slashCompletion.activeIndex}
					onSelect={slashCompletion.pick}
					className={cn("absolute left-12", top ? "top-full mt-4" : "bottom-full mb-4")}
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
					className={cn("absolute left-12", top ? "top-full mt-4" : "bottom-full mb-4")}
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
						: "p-chat-gutter",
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
						"relative w-full max-w-full overflow-hidden border border-control-border-default bg-control-bg bg-clip-padding focus-within:border-control-border-active has-[textarea:focus-visible]:focus-ring",
						collapsed
							? cn("flex min-w-0 flex-1 items-center gap-4 rounded-md pr-4", island.shell)
							: cn(
									"grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-end gap-y-4 rounded-md p-4",
									bubbleRow
										? "grid-rows-[minmax(0,1fr)_auto_auto]"
										: "grid-rows-[minmax(0,1fr)_auto]",
								),
						!collapsed && expanded && growthLimit === "half-chat" && "max-h-[50cqh]",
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
						className={cn(
							"relative overflow-hidden rounded-sm tr-text-ui",
							collapsed
								? cn(island.editor, islandStatus ? "w-24 flex-none" : "min-w-0 flex-1")
								: cn(
										"col-span-4 col-start-1 row-start-1 min-h-0",
										COMPOSER_EDITOR_LIMIT_CLASS[growthLimit],
									),
						)}
					>
						<div
							ref={editorSizerRef}
							data-testid="chat-input-sizer"
							aria-hidden
							className={cn(
								"invisible w-full tr-text-ui",
								collapsed
									? cn("whitespace-nowrap px-4", island.editorInset)
									: "whitespace-pre-wrap break-words px-12 py-8",
							)}
						>
							{`${value}\u200b`}
						</div>
						{promptTint && !collapsed ? (
							<div
								ref={attachBackdrop}
								data-testid="prompt-tint"
								aria-hidden
								className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm"
							>
								<div className="w-full whitespace-pre-wrap break-words px-12 py-8 tr-text-ui">
									{promptTint.map((segment) => (
										<span
											key={segment.start}
											data-tint={segment.tone === "plain" ? undefined : segment.tone}
											className={`text-transparent ${promptTintClass(segment.tone)}`}
										>
											{segment.text}
										</span>
									))}
								</div>
							</div>
						) : null}
						{slots && !collapsed ? (
							<div
								ref={attachBackdrop}
								data-testid="slot-backdrop"
								aria-hidden
								className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm"
							>
								<div className="w-full whitespace-pre-wrap break-words px-12 py-8 tr-text-ui">
									{withOffsets(highlightSegments(value, slots, slotIdx)).map((seg) => (
										<span
											key={seg.start}
											data-testid={seg.state === "plain" ? undefined : "slot-highlight"}
											data-slot-state={seg.state === "plain" ? undefined : seg.state}
											className={`text-transparent ${highlightTint(seg.state)}`}
										>
											{seg.text}
										</span>
									))}
								</div>
							</div>
						) : null}
						<textarea
							ref={ref}
							data-testid="chat-input"
							aria-label={t("chat.composer.fieldLabel")}
							data-dictation-fallback
							data-focus-default
							value={value}
							onScroll={syncBackdropScroll}
							onChange={(e) => {
								const next = e.target.value;
								const nextCaret = e.target.selectionStart;
								setSubmitError(null);
								const recalled = recallIdxRef.current;
								if (recalled !== null && next !== recentPrompts[recalled]) {
									recallIdxRef.current = null;
								}
								if (slotSession) {
									setSlotSession(applyTemplateSlotEdit(value, next, nextCaret, slotSession));
								}
								onChange(next);
								setCaret(nextCaret);
							}}
							onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
							onClick={(e) => setCaret(e.currentTarget.selectionStart)}
							onKeyDown={onKeyDown}
							onPaste={onPaste}
							readOnly={uploading}
							rows={1}
							placeholder={
								islandStatus
									? ""
									: awaitingResponse
										? t("chat.composer.placeholderQuestion")
										: isStreaming
											? t("chat.composer.placeholderStreaming")
											: expanded && !collapsed
												? t("chat.composer.placeholderExpanded")
												: t("chat.composer.placeholder")
							}
							className={cn(
								"absolute inset-0 size-full resize-none overflow-x-hidden rounded-sm bg-transparent tr-text-ui text-text-default outline-none placeholder:text-text-muted",
								collapsed
									? cn("overflow-y-hidden whitespace-nowrap px-4", island.editorInset)
									: cn(
											"overflow-y-auto px-12 py-8",
											expanded ? "whitespace-pre-wrap" : "whitespace-nowrap",
										),
							)}
						/>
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
								data-agent={invocation?.agent}
								aria-label={sendLabel}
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
										: sendMenu
											? "rounded-r-none pr-4"
											: "pr-12",
								)}
							>
								<ArrowUp className={cn("size-16", COMPACT_ONLY, collapsed && "@md:block")} />
								<span className={cn(WIDE_ONLY, collapsed && "hidden")}>{sendLabel}</span>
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
