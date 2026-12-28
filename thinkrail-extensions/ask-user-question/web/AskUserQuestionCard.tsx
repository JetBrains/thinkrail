import { RiArrowDownSLine as CollapseGlyph, RiArrowUpSLine as ExpandGlyph } from "@remixicon/react";
import { useT } from "@thinkrail/extension-sdk/i18n";
import { AttentionLine } from "@thinkrail/extension-sdk/ui/attention-line";
import { Button, IconButton } from "@thinkrail/extension-sdk/ui/button";
import { focusAndReveal } from "@thinkrail/extension-sdk/ui/focus";
import { isImeComposing } from "@thinkrail/extension-sdk/ui/keyboard";
import { useLocalKeys } from "@thinkrail/extension-sdk/ui/local-keys";
import { cn } from "@thinkrail/extension-sdk/ui/utils";
import { resultText, type ToolRenderProps } from "@thinkrail/extension-sdk/web";
import type { AskUserQuestionResult } from "@thinkrail/pi-ask-user-question/core";
import {
	type FocusEvent,
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { ModeHint, TabChip } from "./controls";
import { forgetDockState, requestDockFocus, setDockCollapsed, useDockState } from "./dockState";
import {
	activeQuestionPage,
	createQuestionAttentionClaim,
	focusCurrentQuestionPage,
	focusQuestionAttention,
	focusTargetKind,
	hasCoarsePointer,
	isCardBackground,
	isInsidePreview,
	isTextEntryTarget,
	revealActiveTab,
	shouldClaimQuestionFocus,
} from "./focus";
import { GhostPage } from "./ghost";
import { CARD_COMMANDS, CARD_KEYS, CARD_SCOPE } from "./keys";
import { isHtmlSource, previewSource, scrollsWithPage } from "./previews";
import { ASK_DISCUSS_PROTOCOL_VERSION } from "./protocol";
import { QuestionBody } from "./QuestionBody";
import { readAskUserQuestionResult } from "./readResult";
import {
	AnsweredReceipt,
	ClosedRecord,
	ComposingCard,
	DockedStub,
	SupersededRecord,
	WaitingCard,
} from "./record";
import {
	type ChoiceNudge,
	customTextPatch,
	deriveAnswers,
	discussReasonPatch,
	emptyQState,
	type FootControl,
	footKeyAction,
	hasOptionPreviews,
	nudgeShowsOnPage,
	openNotePatch,
	pageKeyTarget,
	parseQuestions,
	type QState,
	selectOptionPatch,
	toggleCustomPatch,
	toggleMultiPatch,
} from "./state";

const noLayoutChange = () => () => undefined;

type Announced = "plain" | "elsewhere" | null;
type ReplyVia = "key" | "click";

const via = (event: { detail: number }): ReplyVia => (event.detail === 0 ? "key" : "click");

const isPlainEscape = (event: KeyboardEvent<HTMLElement>) =>
	event.key === "Escape" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;

const panelDomId = (toolCallId: string) => `ask-panel-${toolCallId}`;
const tabDomId = (toolCallId: string, page: number) => `ask-tab-${toolCallId}-${page}`;

const claimQuestionAttention = createQuestionAttentionClaim();

interface CachedCardState {
	states: Record<number, QState>;
	tab: number;
	submitted: boolean;
	hostProtocol: number | undefined;
}
const cardStateCache = new Map<string, CachedCardState>();
const stackHeights = new Map<string, { width: number; height: number }>();

function PageStack({ toolCallId, children }: { toolCallId: string; children: ReactNode }) {
	const holderRef = useRef<HTMLDivElement>(null);
	const gridRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const holder = holderRef.current;
		const grid = gridRef.current;
		if (!holder || !grid) return;
		const keep = (rawWidth: number, height: number) => {
			if (rawWidth === 0) return;
			const width = Math.round(rawWidth);
			const kept = stackHeights.get(toolCallId);
			const next = kept && kept.width === width ? Math.max(kept.height, height) : height;
			stackHeights.set(toolCallId, { width, height: next });
			holder.style.setProperty("--ask-stack-height", `${next}px`);
		};
		const rect = grid.getBoundingClientRect();
		keep(rect.width, rect.height);
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) keep(entry.contentRect.width, entry.contentRect.height);
		});
		observer.observe(grid);
		return () => observer.disconnect();
	}, [toolCallId]);

	return (
		<div ref={holderRef} className="min-h-[var(--ask-stack-height,0px)]">
			<div ref={gridRef} className="grid">
				{children}
			</div>
		</div>
	);
}

export function AskUserQuestionCard({
	toolCallId,
	args,
	result,
	status,
	streaming,
	interaction,
	interactionState = interaction?.state,
	onOpenFile,
}: ToolRenderProps) {
	const t = useT();
	const keys = useLocalKeys(CARD_SCOPE, CARD_COMMANDS);
	const localFocusScope = useRef<object>({}).current;
	const focusScope = interaction?.focusScope ?? localFocusScope;
	const placement = interaction?.placement;
	const docked = placement === "dock";
	const dock = useDockState(toolCallId);
	const collapsed = docked && dock.collapsed;
	const handledFocusRequest = useRef(dock.focusRequest);
	const cardRef = useRef<HTMLElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const primaryRef = useRef<HTMLButtonElement>(null);
	const skipRef = useRef<HTMLButtonElement>(null);
	const questions = useMemo(() => parseQuestions(args), [args]);
	const resolvedResult =
		readAskUserQuestionResult(interactionState?.response) ?? readAskUserQuestionResult(result);
	const superseded = interactionState?.superseded ?? false;
	const ended = interactionState?.ended ?? false;
	const canRespond = !!interaction && interaction.state.accepting;
	const [hostProtocol, setHostProtocol] = useState(
		() => interaction?.hostProtocol ?? cardStateCache.get(toolCallId)?.hostProtocol,
	);
	const liveProtocol = interaction?.hostProtocol;
	if (liveProtocol !== undefined && liveProtocol !== hostProtocol) setHostProtocol(liveProtocol);
	const discussAvailable = (hostProtocol ?? 0) >= ASK_DISCUSS_PROTOCOL_VERSION;
	const awaiting = !resolvedResult && !superseded && !ended && status !== "error";
	const [states, setStates] = useState<Record<number, QState>>(
		() => cardStateCache.get(toolCallId)?.states ?? {},
	);
	const [tab, setTab] = useState(() => cardStateCache.get(toolCallId)?.tab ?? 0);
	const [submitted, setSubmitted] = useState(
		() => cardStateCache.get(toolCallId)?.submitted ?? false,
	);
	const [announced, setAnnounced] = useState<Announced>(null);
	const [holdsFocus, setHoldsFocus] = useState(false);
	const mayClaimFocus = interaction?.mayClaimFocus;
	const landingChord = interaction?.landingChord ?? "";
	const [nudge, setNudge] = useState<ChoiceNudge | null>(null);
	const [nudgeSpoken, setNudgeSpoken] = useState(false);
	const nudgeSeq = useRef(0);
	const previousTab = useRef(tab);
	const reclaimFocusAfterFailedSend = useRef(false);
	const prepareGeometryChange = interaction?.prepareLayoutChange ?? noLayoutChange;
	const completeSubmitChange = useRef<() => void>(() => undefined);

	useLayoutEffect(() => {
		if (!submitted) return;
		const complete = completeSubmitChange.current;
		completeSubmitChange.current = () => undefined;
		complete();
	}, [submitted]);

	useEffect(() => {
		if (awaiting) {
			if (placement !== "stub") {
				cardStateCache.set(toolCallId, { states, tab, submitted, hostProtocol });
			}
			return;
		}
		cardStateCache.delete(toolCallId);
		stackHeights.delete(toolCallId);
		forgetDockState(toolCallId);
	}, [toolCallId, awaiting, placement, states, tab, submitted, hostProtocol]);

	useEffect(() => {
		setNudgeSpoken(false);
		if (!nudge) return;
		const frame = requestAnimationFrame(() => setNudgeSpoken(true));
		const timer = setTimeout(() => setNudge(null), 2500);
		return () => {
			cancelAnimationFrame(frame);
			clearTimeout(timer);
		};
	}, [nudge]);

	useEffect(() => {
		if (!reclaimFocusAfterFailedSend.current || submitted) return;
		reclaimFocusAfterFailedSend.current = false;
		const card = cardRef.current;
		if (card) focusQuestionAttention(card, focusAndReveal);
	});

	useEffect(() => {
		if (previousTab.current === tab) return;
		previousTab.current = tab;
		const frame = requestAnimationFrame(() => {
			const card = cardRef.current;
			if (!card) return;
			bodyRef.current?.scrollTo({ top: 0 });
			if (!activeQuestionPage(card).contains(document.activeElement))
				focusCurrentQuestionPage(card);
			revealActiveTab(card);
		});
		return () => cancelAnimationFrame(frame);
	}, [tab]);

	useEffect(() => {
		if (!awaiting || !canRespond || streaming || questions.length === 0 || submitted) return;
		if (placement === "stub" || !mayClaimFocus) return;
		const frame = requestAnimationFrame(() => {
			const card = cardRef.current;
			if (!card || !claimQuestionAttention(focusScope, toolCallId)) return;
			const active = document.activeElement;
			const kind = focusTargetKind(active, card.contains(active));
			const coarse = hasCoarsePointer();
			if (shouldClaimQuestionFocus(kind, coarse, mayClaimFocus())) focusQuestionAttention(card);
			else if (kind !== "inside" && !coarse) {
				setAnnounced("elsewhere");
				return;
			}
			setAnnounced("plain");
		});
		return () => cancelAnimationFrame(frame);
	}, [
		awaiting,
		canRespond,
		focusScope,
		mayClaimFocus,
		placement,
		questions.length,
		streaming,
		submitted,
		toolCallId,
	]);

	useEffect(() => {
		if (!docked || dock.focusRequest === handledFocusRequest.current) return;
		handledFocusRequest.current = dock.focusRequest;
		const frame = requestAnimationFrame(() => {
			const card = cardRef.current;
			if (!card) return;
			if (hasCoarsePointer()) focusCurrentQuestionPage(card, focusAndReveal);
			else focusQuestionAttention(card, focusAndReveal);
		});
		return () => cancelAnimationFrame(frame);
	}, [docked, dock.focusRequest]);

	const stateFor = (qi: number): QState => states[qi] ?? emptyQState();
	const patch = (qi: number, next: Partial<QState>) =>
		setStates((prev) => ({ ...prev, [qi]: { ...(prev[qi] ?? emptyQState()), ...next } }));

	const answers = deriveAnswers(questions, states);
	const answeredIndices = new Set(answers.map((a) => a.questionIndex));
	const discussIndices = new Set(
		answers.filter((a) => a.kind === "discuss").map((a) => a.questionIndex),
	);

	const reply = (r: AskUserQuestionResult, by: ReplyVia) => {
		if (!interaction || !canRespond) return;
		if (by === "click") interaction.focusTranscript();
		else interaction.focusComposer();
		completeSubmitChange.current = prepareGeometryChange(() => cardRef.current, "user");
		setSubmitted(true);
		interaction.respond(r).catch(() => {
			reclaimFocusAfterFailedSend.current = true;
			setSubmitted(false);
		});
	};

	if (docked && !awaiting) return null;
	if (resolvedResult) {
		return (
			<AnsweredReceipt
				toolCallId={toolCallId}
				questions={questions}
				result={resolvedResult}
				rawText={resultText(result)}
				prepareLayoutChange={interaction?.prepareLayoutChange}
			/>
		);
	}
	if (superseded) return <SupersededRecord />;
	if (ended || status === "error") {
		return <ClosedRecord error={status === "error"} rawText={resultText(result)} />;
	}
	if (streaming || questions.length === 0) return <ComposingCard count={questions.length} />;
	if (placement === "stub") {
		return <DockedStub count={questions.length} onOpen={() => requestDockFocus(toolCallId)} />;
	}
	if (submitted) {
		return (
			<WaitingCard docked={docked}>
				<span data-testid="ask-sent">{t("tools.ask.sent")}</span>
			</WaitingCard>
		);
	}

	const multipleQuestions = questions.length > 1;
	const lastPage = questions.length - 1;
	const idx = Math.min(tab, lastPage);
	const q = questions[idx];
	if (!q) return <WaitingCard docked={docked}>{t("tools.ask.preparing")}</WaitingCard>;

	const showContinue = idx < lastPage;
	const canSubmit = canRespond && answers.length > 0;
	const nudgeVisible = nudgeShowsOnPage(nudge, idx, answeredIndices.has(idx));

	const primaryEnabled = showContinue || canSubmit;
	const paneSources = hasOptionPreviews(q) ? q.options.map(previewSource) : [];

	const askForChoice = () => {
		if (!canRespond) return;
		if (collapsed) setDockCollapsed(toolCallId, false);
		nudgeSeq.current += 1;
		setNudge({ question: idx, seq: nudgeSeq.current });
	};

	const submitRound = () => {
		if (!canRespond) return;
		if (answers.length === 0) {
			askForChoice();
			return;
		}
		setNudge(null);
		reply({ answers, cancelled: false }, "key");
	};

	const focusFoot = (control: FootControl) => {
		const button = control === "skip" ? skipRef.current : primaryRef.current;
		if (!button || button.disabled) return false;
		focusAndReveal(button);
		return true;
	};

	const onFootKeyDown = (control: FootControl) => (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
		const target = footKeyAction(event.key, control, primaryEnabled);
		const card = cardRef.current;
		if (!target || !card) return;
		event.preventDefault();
		if (target === "stay") return;
		if (target === "skip" || target === "primary") {
			focusFoot(target);
			return;
		}
		const page = activeQuestionPage(card);
		const choice =
			target === "other"
				? page.querySelector<HTMLElement>("[data-ask-custom-row] textarea")
				: (page.querySelector<HTMLElement>("[data-ask-option]") ??
					page.querySelector<HTMLElement>("[data-ask-custom-row] textarea"));
		if (choice) focusAndReveal(choice);
	};

	const onCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (isImeComposing(event.nativeEvent)) return;
		if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
		if (isInsidePreview(event.target)) return;
		const command = keys.match(event.nativeEvent);
		if (command === CARD_KEYS.skip) {
			event.preventDefault();
			event.stopPropagation();
			reply({ answers: [], cancelled: true }, "key");
			return;
		}
		if (command === CARD_KEYS.submit) {
			event.preventDefault();
			event.stopPropagation();
			submitRound();
			return;
		}
		if (isPlainEscape(event) && !event.defaultPrevented && !isTextEntryTarget(event.target)) {
			event.preventDefault();
			event.stopPropagation();
			interaction?.focusComposer();
			return;
		}
		if (collapsed || event.defaultPrevented) return;
		if (
			event.target === event.currentTarget &&
			(event.key === "ArrowUp" || event.key === "ArrowDown") &&
			!event.shiftKey &&
			!event.altKey &&
			!event.ctrlKey &&
			!event.metaKey
		) {
			event.preventDefault();
			focusCurrentQuestionPage(event.currentTarget, focusAndReveal);
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey || isTextEntryTarget(event.target)) return;
		const onTab = event.target instanceof Element && event.target.closest('[role="tab"]') !== null;
		const target = pageKeyTarget(event.key, idx, lastPage, { edges: onTab, canSubmit });
		if (target === null) return;
		event.preventDefault();
		if (target.kind === "submit") focusFoot("primary");
		else if (target.kind === "needsChoice") askForChoice();
		else if (target.page !== idx) setTab(target.page);
	};

	const closeNote = () => {
		if (stateFor(idx).noteFor !== null) patch(idx, { noteFor: null });
	};

	const onCardPointerDown = (event: PointerEvent<HTMLElement>) => {
		if (isCardBackground(event.target, event.currentTarget)) closeNote();
	};

	const onCardFocus = () => setHoldsFocus(true);

	const onCardBlur = (event: FocusEvent<HTMLElement>) => {
		if (event.currentTarget.contains(event.relatedTarget)) return;
		setHoldsFocus(false);
		if (document.hasFocus()) closeNote();
	};

	const selectPage = (page: number) => {
		setTab(page);
		if (collapsed) setDockCollapsed(toolCallId, false);
	};

	const tabs = multipleQuestions ? (
		<div
			ref={revealActiveTab}
			role="tablist"
			aria-label={t("tools.ask.tabsLabel")}
			className={cn(
				"flex items-center gap-4 overflow-x-auto",
				docked ? "min-w-0" : "border-border-default border-b px-12 py-8",
			)}
		>
			{questions.map((question, i) => (
				<TabChip
					key={question.question}
					id={tabDomId(toolCallId, i)}
					controls={panelDomId(toolCallId)}
					label={question.header || t("tools.ask.questionTab", { number: i + 1 })}
					active={idx === i}
					answered={answeredIndices.has(i)}
					discuss={discussIndices.has(i)}
					onClick={() => selectPage(i)}
				/>
			))}
		</div>
	) : null;

	const pages = (
		<PageStack toolCallId={toolCallId}>
			{questions.map((question, page) => {
				const active = page === idx;
				const pageState = stateFor(page);
				return (
					<div
						key={question.question}
						data-ask-active={active}
						aria-hidden={active ? undefined : true}
						inert={!active}
						{...(active && multipleQuestions
							? {
									role: "tabpanel",
									id: panelDomId(toolCallId),
									"aria-labelledby": tabDomId(toolCallId, idx),
								}
							: {})}
						className={cn("col-start-1 row-start-1 min-w-0", !active && "invisible")}
					>
						<GhostPage value={!active}>
							<QuestionBody
								question={question}
								state={pageState}
								keys={keys}
								pageKeys={multipleQuestions}
								discussAvailable={discussAvailable && !!interaction}
								readOnly={!interaction}
								primaryEnabled={page < lastPage || canSubmit}
								claimFocus={active && canRespond && !collapsed}
								onFocusFoot={focusFoot}
								onOpenFile={onOpenFile}
								onSelect={(label, cursor) =>
									patch(page, selectOptionPatch(pageState, label, cursor))
								}
								onToggleMulti={(label, cursor) =>
									patch(page, toggleMultiPatch(pageState, label, cursor))
								}
								onCursor={(cursor) => {
									if (cursor !== pageState.cursor) patch(page, { cursor });
								}}
								onCustomText={(text) => patch(page, customTextPatch(text))}
								onToggleCustom={() => patch(page, toggleCustomPatch(pageState))}
								onReopenCustom={() => {
									if (pageState.customText.trim())
										patch(page, customTextPatch(pageState.customText));
								}}
								onOpenNote={(label, cursor) =>
									patch(page, openNotePatch(pageState, !!question.multiSelect, label, cursor))
								}
								onCloseNote={() => patch(page, { noteFor: null })}
								onNote={(label, text) =>
									patch(page, { notes: { ...pageState.notes, [label]: text } })
								}
								onToggleDiscuss={() => patch(page, { discuss: !pageState.discuss })}
								onDiscussReason={(reason) => patch(page, discussReasonPatch(pageState, reason))}
								onDiscussText={(text) => patch(page, { discussText: text })}
								onTogglePreview={() => patch(page, { previewExpanded: !pageState.previewExpanded })}
							/>
						</GhostPage>
					</div>
				);
			})}
		</PageStack>
	);

	const footer = (
		<div className="flex flex-col gap-8 sm:flex-row sm:items-center sm:justify-between">
			<ModeHint
				keys={keys}
				multiSelect={!!q.multiSelect}
				multipleQuestions={multipleQuestions}
				previewKeys={paneSources.some(scrollsWithPage)}
				discussKey={discussAvailable}
				interactKey={paneSources.some(isHtmlSource)}
				compareKey={paneSources.some((source) => source !== null)}
				escapeKey={docked}
			/>
			<div className="flex items-center justify-end gap-12">
				{nudgeVisible ? (
					<span
						aria-hidden={nudgeSpoken || undefined}
						data-testid="ask-needs-choice"
						className="shrink-0 whitespace-nowrap text-feedback-warning tr-text-metadata"
					>
						{t("tools.ask.needsChoice")}
					</span>
				) : null}
				<span role="status" aria-live="polite" className="sr-only">
					{nudgeVisible && nudgeSpoken ? t("tools.ask.needsChoiceAnnouncement") : ""}
				</span>
				<Button
					ref={skipRef}
					variant="ghost"
					size="l"
					tabIndex={0}
					data-testid="ask-skip"
					onKeyDown={onFootKeyDown("skip")}
					onClick={(event) => reply({ answers: [], cancelled: true }, via(event))}
					disabled={!canRespond}
					className="shrink-0"
				>
					{t("tools.ask.skip")}
				</Button>
				{showContinue ? (
					<Button
						ref={primaryRef}
						variant="primary"
						size="l"
						tabIndex={0}
						data-testid="ask-continue"
						onKeyDown={onFootKeyDown("primary")}
						onClick={() => setTab(idx + 1)}
						className="shrink-0"
					>
						{t("tools.ask.next")}
					</Button>
				) : (
					<Button
						ref={primaryRef}
						variant="primary"
						size="l"
						tabIndex={0}
						data-testid="ask-submit"
						onKeyDown={onFootKeyDown("primary")}
						onClick={(event) => reply({ answers, cancelled: false }, via(event))}
						disabled={!canSubmit}
						className="shrink-0"
					>
						{t("tools.ask.submit")}
					</Button>
				)}
			</div>
		</div>
	);

	const cardProps = {
		ref: cardRef,
		"data-testid": "ask-user-question",
		"data-tone": canRespond ? "active" : "idle",
		"aria-label": t("tools.ask.cardLabel"),
		"aria-keyshortcuts": [keys.aria(CARD_KEYS.submit, CARD_KEYS.skip), interaction ? "Escape" : ""]
			.filter(Boolean)
			.join(" "),
		"data-key-scope": CARD_SCOPE,
		tabIndex: -1,
		onKeyDown: onCardKeyDown,
		onPointerDown: onCardPointerDown,
		onFocus: onCardFocus,
		onBlur: onCardBlur,
	};
	const attention = (
		<AttentionLine
			announced={announced !== null}
			announcement={
				announced === "elsewhere" && landingChord
					? t("tools.ask.announceElsewhere", { chord: landingChord })
					: undefined
			}
		/>
	);

	if (docked) {
		return (
			<section
				{...cardProps}
				data-placement="dock"
				data-collapsed={collapsed}
				className="@container flex min-h-0 flex-col border-primary border-t-2 bg-container-elevated-bg focus-visible:focus-ring-inset motion-safe:animate-reveal"
			>
				<div className="flex shrink-0 items-center gap-12 border-border-default border-b px-12 py-4">
					<div className="flex shrink-0 items-center gap-8">
						{attention}
						{canRespond && announced !== null && !holdsFocus ? (
							<span
								data-testid="ask-waiting"
								className="whitespace-nowrap rounded-full border border-feedback-warning px-8 text-feedback-warning tr-text-metadata"
							>
								{landingChord
									? t("tools.ask.waitingHint", { chord: landingChord })
									: t("tools.ask.waiting")}
							</span>
						) : null}
					</div>
					<div className="flex min-w-0 flex-1 justify-end">
						{tabs ?? (
							<span className="truncate text-text-muted tr-text-metadata">
								{q.header || t("tools.ask.questionTab", { number: 1 })}
							</span>
						)}
					</div>
					<IconButton
						icon={collapsed ? ExpandGlyph : CollapseGlyph}
						label={collapsed ? t("tools.ask.expand") : t("tools.ask.collapse")}
						aria-expanded={!collapsed}
						tabIndex={0}
						data-testid="ask-collapse"
						data-focus-claim={(collapsed && canRespond) || undefined}
						onClick={() => setDockCollapsed(toolCallId, !collapsed)}
						className="shrink-0"
					/>
				</div>
				<div
					ref={bodyRef}
					data-testid="ask-dock-body"
					className={cn("min-h-0 overflow-y-auto p-12", collapsed && "hidden")}
				>
					{pages}
				</div>
				<div
					className={cn(
						"shrink-0 border-border-default border-t px-12 py-8",
						collapsed && "hidden",
					)}
				>
					{footer}
				</div>
			</section>
		);
	}

	return (
		<div className="flex flex-col gap-4 motion-safe:animate-reveal">
			{canRespond ? attention : null}
			<section
				{...cardProps}
				className={cn(
					"@container overflow-hidden rounded-lg border bg-clip-padding bg-container-elevated-bg focus-visible:focus-ring",
					canRespond ? "border-primary ring-2 ring-primary-soft" : "border-border-default",
				)}
			>
				{tabs}
				<div className="flex flex-col gap-12 p-12">
					{pages}
					{interaction ? (
						footer
					) : (
						<p data-testid="ask-read-only" className="text-text-muted tr-text-metadata">
							{t("tools.ask.readOnly")}
						</p>
					)}
				</div>
			</section>
		</div>
	);
}
