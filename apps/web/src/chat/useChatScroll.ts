import { FRAME_INPUT_EVENT, type FrameInputDetail } from "@thinkrail/resource-renderers";
import { readingPage } from "@thinkrail/ui/reading";
import {
	type PointerEventHandler,
	type RefCallback,
	type RefObject,
	useCallback,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import type { ChatReadingAnchor } from "@/store";
import type { ChatRevealOptions } from "./ChatActions";
import type { ChatMessageOrder } from "./chatPreferences";
import type { FoldAnchorResolver, FoldChangeProvenance } from "./foldState";
import {
	createReadingBandController,
	headerHeightScrollTarget,
	initialReadingBandSnapshot,
	type ReadingBandController,
	type ReadingBandLatestEdge,
	type ReadingBandScrollBounds,
	type ReadingBandSnapshot,
} from "./readingBand";
import { alignedRowScrollTop, estimatedRowTop, revealScrollTop } from "./scrollGeometry";

interface ScrollContainerProps {
	onPointerCancel: PointerEventHandler;
	onPointerDown: PointerEventHandler;
	onPointerUp: PointerEventHandler;
}

interface RowLocation {
	id: string;
	index: number;
}

export interface ChatReadingPosition {
	restore: ChatReadingAnchor | null;
	resolveIndex: (rowId: string) => number;
	save: (anchor: ChatReadingAnchor | null) => void;
}

type RowRevealResult = "cancelled" | "found" | "missing";

export interface ChatScroll {
	followOutput: false;
	handleContentHeight: () => void;
	handleScrollerRef: (element: HTMLElement | Window | null) => void;
	headerRef: RefCallback<HTMLDivElement>;
	streamEdgeRef: RefCallback<HTMLDivElement>;
	runwayRef: RefCallback<HTMLDivElement>;
	scrollerElement: HTMLElement | null;
	showScrollButton: boolean;
	scrollButtonLabel: "Follow response" | "Latest" | null;
	scrollMoving: boolean;
	scrollToLatest: () => void;
	scrollPage: (direction: -1 | 1) => void;
	keyboardScrollBy: (delta: number) => void;
	armImmediateTurn: () => void;
	cancelImmediateTurn: (streaming: boolean) => void;
	cancelAutomaticReveal: () => void;
	leaveFollow: () => void;
	revealElement: (target: HTMLElement, options: ChatRevealOptions) => void;
	revealRow: (
		rowId: string,
		resolveIndex: () => number,
		align: "start" | "center" | "end",
		onComplete: (result: RowRevealResult) => void,
	) => () => void;
	prepareFoldChange: (
		resolveTarget: FoldAnchorResolver,
		provenance?: FoldChangeProvenance,
	) => () => void;
	runwayActive: boolean;
	followState: "following" | "detached";
	containerProps: ScrollContainerProps;
}

const NATIVE_SCROLL_INTENT_MS = 500;
const VIRTUOSO_PLACEMENT_WINDOW_MS = 1_300;
const ROW_MATERIALIZATION_FRAMES = 90;
const ROW_ALIGNMENT_STABILITY_FRAMES = 4;

const TRANSCRIPT_FOCUS_TARGETS = "[data-transcript-item], [data-transcript-feed]";
const SCRIPTLESS_FRAME = 'iframe[sandbox]:not([sandbox~="allow-scripts"])';
const HOVERED_SCRIPTLESS_FRAME = `${SCRIPTLESS_FRAME}:hover`;

const KEYBOARD_SCROLL_KEYS = new Set([
	" ",
	"ArrowDown",
	"ArrowUp",
	"End",
	"Home",
	"PageDown",
	"PageUp",
]);

function nearestHtmlElement(element: Element | null): HTMLElement | null {
	let current = element;
	while (current && !(current instanceof HTMLElement)) current = current.parentElement;
	return current;
}

function survivesInternalClipping(
	element: HTMLElement,
	scroller: HTMLElement,
	anchorOffset: number,
): boolean {
	if (!element.isConnected) return false;
	const elementRect = element.getBoundingClientRect();
	if (elementRect.height <= 0 || anchorOffset < 0 || anchorOffset > elementRect.height)
		return false;
	const anchor = elementRect.top + anchorOffset;
	let ancestor = element.parentElement;
	while (ancestor && ancestor !== scroller) {
		const { overflowY, visibility } = getComputedStyle(ancestor);
		if (visibility === "hidden") return false;
		if (["auto", "clip", "hidden", "scroll"].includes(overflowY)) {
			const rect = ancestor.getBoundingClientRect();
			if (anchor <= rect.top || anchor >= rect.bottom) return false;
		}
		ancestor = ancestor.parentElement;
	}
	return ancestor === scroller;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
	if (!(target instanceof Element)) return false;
	const control = target.closest(
		"a, button, input, textarea, select, [contenteditable=true], [tabindex]",
	);
	return control !== null && !control.matches(TRANSCRIPT_FOCUS_TARGETS);
}

function latestEdge(messageOrder: ChatMessageOrder): ReadingBandLatestEdge {
	return messageOrder === "newest-first" ? "top" : "bottom";
}

function scrollBounds(scroller: HTMLElement): ReadingBandScrollBounds {
	return {
		scrollTop: scroller.scrollTop,
		maxScrollTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
	};
}

function boundedScrollTop(scroller: HTMLElement): number {
	const bounds = scrollBounds(scroller);
	return Math.min(bounds.maxScrollTop, Math.max(0, bounds.scrollTop));
}

function reachedLatestEdge(scroller: HTMLElement, edge: ReadingBandLatestEdge): boolean {
	const bounds = scrollBounds(scroller);
	return edge === "top" ? bounds.scrollTop <= 1 : bounds.maxScrollTop - bounds.scrollTop <= 1;
}

function canScrollBy(scroller: HTMLElement, deltaY: number): boolean {
	const bounds = scrollBounds(scroller);
	if (deltaY < 0) return bounds.scrollTop > 1;
	if (deltaY > 0) return bounds.maxScrollTop - bounds.scrollTop > 1;
	return false;
}

function descendantConsumesWheel(event: WheelEvent, scroller: HTMLElement): boolean {
	let current = event.target instanceof Element ? nearestHtmlElement(event.target) : null;
	while (current && current !== scroller) {
		const { overflowY } = getComputedStyle(current);
		if (
			(overflowY === "auto" || overflowY === "scroll") &&
			current.scrollHeight > current.clientHeight + 1 &&
			canScrollBy(current, event.deltaY)
		) {
			return true;
		}
		current = current.parentElement;
	}
	return false;
}

function scriptlessFrameInput(scroller: HTMLElement): boolean {
	const active = document.activeElement;
	if (active?.matches(SCRIPTLESS_FRAME) && scroller.contains(active)) return true;
	return scroller.querySelector(HOVERED_SCRIPTLESS_FRAME) !== null;
}

function mountedChatRow(scroller: HTMLElement, rowId: string): HTMLElement | null {
	return (
		Array.from(scroller.querySelectorAll<HTMLElement>("[data-chat-row-id]")).find(
			(row) => row.dataset.chatRowId === rowId,
		) ?? null
	);
}

function topVisibleRow(scroller: HTMLElement): { id: string; top: number } | null {
	const viewportTop = scroller.getBoundingClientRect().top;
	for (const row of scroller.querySelectorAll<HTMLElement>("[data-chat-row-id]")) {
		const rect = row.getBoundingClientRect();
		if (rect.bottom > viewportTop + 1) {
			return { id: row.dataset.chatRowId ?? "", top: rect.top - viewportTop };
		}
	}
	return null;
}

function centeredVisibleRow(scroller: HTMLElement): { id: string; top: number } | null {
	const viewport = scroller.getBoundingClientRect();
	const center = viewport.top + viewport.height / 2;
	for (const row of scroller.querySelectorAll<HTMLElement>("[data-chat-row-id]")) {
		const rect = row.getBoundingClientRect();
		if (row.dataset.chatRowId && rect.height > 0 && rect.top <= center && rect.bottom >= center) {
			return { id: row.dataset.chatRowId, top: rect.top - viewport.top };
		}
	}
	return topVisibleRow(scroller);
}

interface CenterTranscriptItem {
	readonly itemId: string;
	readonly itemTop: number;
	readonly rowId?: string | undefined;
	readonly rowTop?: number | undefined;
}

function centeredTranscriptItem(scroller: HTMLElement): CenterTranscriptItem | null {
	const viewport = scroller.getBoundingClientRect();
	const center = viewport.top + viewport.height / 2;
	let best: { element: HTMLElement; depth: number } | null = null;
	for (const element of scroller.querySelectorAll<HTMLElement>("[data-transcript-item]")) {
		const id = element.dataset.transcriptItem;
		if (!id) continue;
		const rect = element.getBoundingClientRect();
		if (rect.height <= 0 || rect.top > center || rect.bottom < center) continue;
		let depth = 0;
		for (let parent = element.parentElement; parent; parent = parent.parentElement) {
			if (parent.hasAttribute("data-transcript-item")) depth += 1;
		}
		if (!best || depth > best.depth) best = { element, depth };
	}
	if (!best) return null;
	const row = best.element.closest<HTMLElement>("[data-chat-row-id]");
	return {
		itemId: best.element.dataset.transcriptItem ?? "",
		itemTop: best.element.getBoundingClientRect().top,
		rowId: row?.dataset.chatRowId,
		rowTop: row?.getBoundingClientRect().top,
	};
}

function rowAlignmentTarget(
	scroller: HTMLElement,
	row: HTMLElement,
	align: "start" | "center" | "end",
): number {
	const viewport = scroller.getBoundingClientRect();
	const target = row.getBoundingClientRect();
	if (align === "start") return scroller.scrollTop + target.top - viewport.top;
	if (align === "end") return scroller.scrollTop + target.bottom - viewport.bottom;
	return scroller.scrollTop + (target.top + target.bottom - viewport.top - viewport.bottom) / 2;
}

function useReadingBandController(
	...args: Parameters<typeof createReadingBandController>
): ReadingBandController {
	const [controller] = useState(() => createReadingBandController(...args));
	return controller;
}

export function useChatScroll(
	virtuosoRef: RefObject<VirtuosoHandle | null>,
	isStreaming: boolean,
	settlementTick: number,
	messageOrder: ChatMessageOrder,
	latestUserRow: RowLocation | null,
	latestRow: RowLocation | null,
	firstItemIndex: number,
	rowHeightEstimates: readonly number[],
	readingPosition: ChatReadingPosition,
): ChatScroll {
	const edge = latestEdge(messageOrder);
	const readingPositionRef = useRef(readingPosition);
	const readingRestorePending = useRef(readingPosition.restore !== null);
	const readingRestoreGeneration = useRef<number | null>(null);
	const firstItemIndexRef = useRef(firstItemIndex);
	const rowHeightEstimatesRef = useRef(rowHeightEstimates);
	const scrollerRef = useRef<HTMLElement | null>(null);
	const headerElementRef = useRef<HTMLDivElement | null>(null);
	const edgeRef = useRef<HTMLDivElement | null>(null);
	const runwayElementRef = useRef<HTMLDivElement | null>(null);
	const runwayHeightRef = useRef(0);
	const guardAnchor = useRef<{ id: string; top: number } | null>(null);
	const guardPausedUntil = useRef(0);
	const isStreamingRef = useRef(isStreaming);
	const recordProgrammaticScrollPositionRef = useRef<() => void>(() => undefined);
	const measuredHeaderHeight = useRef(0);
	const headerAnchorScrollTop = useRef(0);
	const lastScrollerClientWidth = useRef<number | null>(null);
	const latestEdgeRef = useRef(edge);
	const interactionStartScrollTop = useRef(0);
	const returnIntentUntil = useRef(0);
	const pointerIntentUntil = useRef(0);
	const keyboardIntentUntil = useRef(0);
	const wheelIntentUntil = useRef(0);
	const activePointerId = useRef<number | null>(null);
	const activePointerType = useRef<string | null>(null);
	const pointerMayContinueScroll = useRef(false);
	const touchPointerActive = useRef(false);
	const touchMomentum = useRef(false);
	const touchMovingTowardLatest = useRef<boolean | null>(null);
	const previousTouchScrollTop = useRef(0);
	const scrollApiShift = useRef(0);
	const scrollSinceEnd = useRef(false);
	const programmaticScrollTop = useRef<number | null>(null);
	const touchSettleTimer = useRef<number | null>(null);
	const nativeResume = useRef<(() => void) | null>(null);
	const pendingImmediateTurn = useRef(false);
	const observedLifecycle = useRef({ isStreaming, settlementTick });
	const previousUserRowId = useRef(latestUserRow?.id ?? null);
	const previousLatestRowId = useRef(latestRow?.id ?? null);
	const latestRowIdRef = useRef<string | null>(latestRow?.id ?? null);
	const releaseRowIdRef = useRef<string | null>(null);
	const latestRowFrame = useRef<number | null>(null);
	const rowRevealFrame = useRef<number | null>(null);
	const rowRevealGeneration = useRef(0);
	const rowRevealCompletion = useRef<((result: RowRevealResult) => void) | null>(null);
	const foldResizeObserver = useRef<ResizeObserver | null>(null);
	const foldSurvivorElement = useRef<HTMLElement | null>(null);
	const [scrollerElement, setScrollerElement] = useState<HTMLElement | null>(null);
	const [headerElement, setHeaderElement] = useState<HTMLDivElement | null>(null);
	const [streamEdgeElement, setStreamEdgeElement] = useState<HTMLDivElement | null>(null);
	const [snapshot, setSnapshot] = useState<ReadingBandSnapshot>(() =>
		initialReadingBandSnapshot(isStreaming),
	);
	const controller = useReadingBandController(
		{
			readGeometry: () => {
				const scroller = scrollerRef.current;
				if (!scroller) return null;
				const edgeElement = edgeRef.current;
				const viewportTop = scroller.getBoundingClientRect().top;
				return {
					...scrollBounds(scroller),
					viewportHeight: scroller.clientHeight,
					edgeBottom: edgeElement ? edgeElement.getBoundingClientRect().bottom - viewportTop : null,
				};
			},
			readScrollBounds: () => {
				const scroller = scrollerRef.current;
				return scroller ? scrollBounds(scroller) : null;
			},
			readViewportHeight: () => scrollerRef.current?.clientHeight ?? 0,
			readReferenceRow: () => {
				const scroller = scrollerRef.current;
				if (!scroller) return null;
				const row = topVisibleRow(scroller);
				return row ? { id: row.id, top: scroller.scrollTop + row.top } : null;
			},
			readRowTop: (id) => {
				const scroller = scrollerRef.current;
				if (!scroller) return null;
				const row = mountedChatRow(scroller, id);
				if (!row) return null;
				return (
					scroller.scrollTop +
					row.getBoundingClientRect().top -
					scroller.getBoundingClientRect().top
				);
			},
			writeScrollTop: (top) => {
				const scroller = scrollerRef.current;
				if (!scroller) return;
				scroller.scrollTop = top;
				recordProgrammaticScrollPositionRef.current();
				const headerHeight = headerElementRef.current?.getBoundingClientRect().height ?? 0;
				if (Math.abs(headerHeight - measuredHeaderHeight.current) <= 0.5) {
					headerAnchorScrollTop.current = boundedScrollTop(scroller);
				}
			},
			writeRunwayHeight: (height) => {
				runwayHeightRef.current = height;
				const runway = runwayElementRef.current;
				if (runway) {
					const scroller = scrollerRef.current;
					const before = scroller?.scrollTop ?? 0;
					runway.style.height = `${height}px`;
					if (scroller && Math.abs(scroller.scrollTop - before) > 0.5) {
						recordProgrammaticScrollPositionRef.current();
					}
				}
			},
			anchorTurn: (index, inset) => {
				guardPausedUntil.current = performance.now() + VIRTUOSO_PLACEMENT_WINDOW_MS;
				guardAnchor.current = null;
				virtuosoRef.current?.scrollToIndex({
					index,
					align: "start",
					offset: -inset,
					behavior: "auto",
				});
			},
			prefersReducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
			now: () => performance.now(),
			requestFrame: (callback) => requestAnimationFrame(callback),
			cancelFrame: (id) => cancelAnimationFrame(id),
			onStateChange: setSnapshot,
		},
		{ streaming: isStreaming, latestEdge: edge, mountPending: true },
	);

	const guardActive = useCallback(() => {
		const now = performance.now();
		const motionKind = controller.getMotionKind();
		return (
			latestEdgeRef.current === "bottom" &&
			controller.getSnapshot().following &&
			isStreamingRef.current &&
			!controller.isNativeInputPending() &&
			!pendingImmediateTurn.current &&
			motionKind !== "reveal" &&
			motionKind !== "anchor" &&
			motionKind !== "settlement" &&
			now >= guardPausedUntil.current &&
			activePointerId.current === null &&
			!touchPointerActive.current &&
			!touchMomentum.current &&
			pointerIntentUntil.current <= now &&
			keyboardIntentUntil.current <= now &&
			wheelIntentUntil.current <= now &&
			returnIntentUntil.current <= now
		);
	}, [controller]);

	const rebaseGuard = useCallback(() => {
		const scroller = scrollerRef.current;
		guardAnchor.current = scroller && guardActive() ? topVisibleRow(scroller) : null;
	}, [guardActive]);

	const checkGuard = useCallback(() => {
		const scroller = scrollerRef.current;
		if (!scroller || !guardActive()) {
			guardAnchor.current = null;
			return;
		}
		if (guardAnchor.current === null) {
			rebaseGuard();
			return;
		}
		const anchor = guardAnchor.current;
		const row = mountedChatRow(scroller, anchor.id);
		if (!row) {
			rebaseGuard();
			return;
		}
		const delta =
			row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.top;
		if (Math.abs(delta) <= 1) return;
		controller.restoreScrollTop(boundedScrollTop(scroller) + delta);
	}, [controller, guardActive, rebaseGuard]);

	const recordProgrammaticScrollPosition = useCallback(() => {
		const scroller = scrollerRef.current;
		if (!scroller) return;
		const actual = boundedScrollTop(scroller);
		programmaticScrollTop.current = actual;
		previousTouchScrollTop.current = actual;
		scrollApiShift.current = 0;
		headerAnchorScrollTop.current = actual;
		rebaseGuard();
	}, [rebaseGuard]);

	const materializeRow = useCallback(
		(
			generation: number,
			resolveIndex: () => number,
			align: "start" | "center" | "end",
			offset = 0,
		) => {
			const scroller = scrollerRef.current;
			if (!scroller) return;
			virtuosoRef.current?.getState(({ ranges }) => {
				if (generation !== rowRevealGeneration.current) return;
				const index = resolveIndex();
				if (index < 0) return;
				const viewport = scroller.getBoundingClientRect();
				const anchor = Array.from(
					scroller.querySelectorAll<HTMLElement>("[data-chat-row-index]"),
				).find((row) => Number.isInteger(Number(row.dataset.chatRowIndex)));
				if (!anchor) return;
				const heights = [...rowHeightEstimatesRef.current];
				const currentFirstItemIndex = firstItemIndexRef.current;
				const rangeOffset =
					currentFirstItemIndex > 0 &&
					ranges.some((range) => range.startIndex >= currentFirstItemIndex)
						? currentFirstItemIndex
						: 0;
				for (const range of ranges) {
					const start = Math.max(0, range.startIndex - rangeOffset);
					const end = Math.min(heights.length - 1, range.endIndex - rangeOffset);
					for (let measuredIndex = start; measuredIndex <= end; measuredIndex += 1) {
						heights[measuredIndex] = range.size;
					}
				}
				const anchorIndex = Number(anchor.dataset.chatRowIndex);
				const anchorTop = scroller.scrollTop + anchor.getBoundingClientRect().top - viewport.top;
				const rowTop = estimatedRowTop(heights, anchorIndex, anchorTop, index);
				const target =
					alignedRowScrollTop(rowTop, heights[index] ?? 40, scroller.clientHeight, align) - offset;
				scroller.scrollTop = Math.min(scrollBounds(scroller).maxScrollTop, Math.max(0, target));
				recordProgrammaticScrollPosition();
			});
		},
		[recordProgrammaticScrollPosition, virtuosoRef],
	);

	useInsertionEffect(() => {
		firstItemIndexRef.current = firstItemIndex;
		rowHeightEstimatesRef.current = rowHeightEstimates;
		latestEdgeRef.current = edge;
		isStreamingRef.current = isStreaming;
		latestRowIdRef.current = latestRow?.id ?? null;
		recordProgrammaticScrollPositionRef.current = recordProgrammaticScrollPosition;
		readingPositionRef.current = readingPosition;
	});

	const resumeNativeMotion = useCallback(() => {
		const resume = nativeResume.current;
		nativeResume.current = null;
		resume?.();
	}, []);

	const pauseForNativeInput = useCallback(
		(pauseState: "stationary" | "pending" = "stationary") => {
			const resume = controller.interruptForNativeInput(pauseState);
			nativeResume.current = resume;
			return resume;
		},
		[controller],
	);

	const clearIntent = useCallback(() => {
		returnIntentUntil.current = 0;
		pointerIntentUntil.current = 0;
		keyboardIntentUntil.current = 0;
		wheelIntentUntil.current = 0;
		activePointerId.current = null;
		activePointerType.current = null;
		pointerMayContinueScroll.current = false;
		touchPointerActive.current = false;
		touchMomentum.current = false;
		touchMovingTowardLatest.current = null;
		if (touchSettleTimer.current !== null) window.clearTimeout(touchSettleTimer.current);
		touchSettleTimer.current = null;
	}, []);

	const clearReturnIntent = useCallback(() => {
		resumeNativeMotion();
		clearIntent();
	}, [clearIntent, resumeNativeMotion]);

	const cancelRowReveal = useCallback((notify = true) => {
		rowRevealGeneration.current += 1;
		if (rowRevealFrame.current !== null) cancelAnimationFrame(rowRevealFrame.current);
		rowRevealFrame.current = null;
		const completion = rowRevealCompletion.current;
		rowRevealCompletion.current = null;
		if (notify) completion?.("cancelled");
	}, []);

	const clearFoldResizeObserver = useCallback(() => {
		foldResizeObserver.current?.disconnect();
		foldResizeObserver.current = null;
		foldSurvivorElement.current = null;
	}, []);

	const settleTouch = useCallback(() => {
		if (touchPointerActive.current) return;
		const scroller = scrollerRef.current;
		const returning = touchMomentum.current
			? touchMovingTowardLatest.current === true
			: returnIntentUntil.current > performance.now();
		if (returning && scroller && reachedLatestEdge(scroller, edge)) {
			controller.readerReachedEdge();
		}
		clearReturnIntent();
	}, [clearReturnIntent, controller, edge]);

	const scheduleTouchSettle = useCallback(
		(delay = 250) => {
			if (touchSettleTimer.current !== null) window.clearTimeout(touchSettleTimer.current);
			touchSettleTimer.current = window.setTimeout(settleTouch, delay);
		},
		[settleTouch],
	);

	const readerLeft = useCallback(() => {
		nativeResume.current = null;
		clearReturnIntent();
		programmaticScrollTop.current = null;
		cancelRowReveal();
		controller.readerLeft();
	}, [cancelRowReveal, clearReturnIntent, controller]);

	const prepareFoldChange = useCallback(
		(resolveTarget: FoldAnchorResolver, provenance?: FoldChangeProvenance) => {
			let afterChange = false;
			const complete = () => {
				afterChange = true;
				if (provenance === "user") controller.rebaseFollowCap();
				rebaseGuard();
			};
			const scroller = scrollerRef.current;
			const target = resolveTarget();
			if (!scroller || !target || !scroller.contains(target)) return complete;
			controller.cancelReveal();
			pointerIntentUntil.current = 0;
			keyboardIntentUntil.current = 0;
			wheelIntentUntil.current = 0;
			returnIntentUntil.current = 0;
			clearFoldResizeObserver();
			if (controller.getSnapshot().following) {
				const changedRow = target.closest<HTMLElement>("[data-chat-row-id]");
				if (!changedRow || latestEdgeRef.current !== "bottom" || !isStreamingRef.current) {
					return complete;
				}
				controller.reserveRoom(changedRow.getBoundingClientRect().height);
				return () => {
					complete();
					controller.reconcileRoom();
				};
			}
			const changedRow = target.closest<HTMLElement>("[data-chat-row-id]");
			const changedRowId = changedRow?.dataset.chatRowId;
			const changedRowHeight = changedRow?.getBoundingClientRect().height ?? 0;
			const resolveChangedRow = () =>
				changedRowId
					? (Array.from(scroller.querySelectorAll<HTMLElement>("[data-chat-row-id]")).find(
							(row) => row.dataset.chatRowId === changedRowId,
						) ?? null)
					: null;
			if (changedRow) {
				foldResizeObserver.current = new ResizeObserver(() => controller.refreshAnchor());
				foldResizeObserver.current.observe(changedRow);
			}
			const viewport = scroller.getBoundingClientRect();
			const trail = scroller
				.closest<HTMLElement>("[data-testid=chat-scroll]")
				?.querySelector<HTMLElement>("[data-testid=activity-breadcrumb-trail]");
			const unobscuredTop = Math.max(viewport.top, trail?.getBoundingClientRect().bottom ?? 0);
			const targetRect = target.getBoundingClientRect();
			const disclosure = target.closest<HTMLElement>("[data-chat-fold-root]") ?? changedRow;
			const disclosureRect = disclosure?.getBoundingClientRect() ?? targetRect;
			const targetVisible =
				provenance !== "detailDefault" &&
				targetRect.top >= unobscuredTop &&
				targetRect.bottom <= viewport.bottom;
			const disclosureAboveViewport = disclosureRect.bottom <= unobscuredTop;
			const disclosureBelowViewport = disclosureRect.top >= viewport.bottom;
			const initialScrollTop = boundedScrollTop(scroller);
			const initialScrollHeight = scroller.scrollHeight;
			if (targetVisible) {
				const top = targetRect.top;
				controller.stabilizeAnchor(() => {
					if (controller.getSnapshot().following) return null;
					const currentTarget = resolveTarget();
					const bounds = scrollBounds(scroller);
					return currentTarget
						? bounds.scrollTop + currentTarget.getBoundingClientRect().top - top
						: null;
				});
				return complete;
			}
			const centerX = viewport.left + viewport.width / 2;
			const centerY = viewport.top + viewport.height / 2;
			const survivorCandidate = target.ownerDocument.elementFromPoint(centerX, centerY);
			const survivor = scroller.contains(survivorCandidate)
				? nearestHtmlElement(survivorCandidate)
				: null;
			foldSurvivorElement.current = survivor;
			const survivorTop = survivor?.getBoundingClientRect().top ?? 0;
			const survivorOffset = centerY - survivorTop;
			const survivorInsideDisclosure = Boolean(survivor && disclosure?.contains(survivor));
			const survivorRow = survivor?.closest<HTMLElement>("[data-chat-row-id]");
			const fallbackItem =
				survivorRow || provenance !== "detailDefault" ? null : centeredTranscriptItem(scroller);
			const fallbackRow =
				survivorRow || fallbackItem || provenance !== "detailDefault"
					? null
					: centeredVisibleRow(scroller);
			const visibleRowId =
				survivorRow?.dataset.chatRowId ?? fallbackItem?.rowId ?? fallbackRow?.id ?? undefined;
			const visibleItemId = fallbackItem?.itemId;
			const visibleRowTop =
				survivorRow?.getBoundingClientRect().top ??
				fallbackItem?.rowTop ??
				(fallbackRow ? viewport.top + fallbackRow.top : 0);
			const visibleItemTop = fallbackItem?.itemTop ?? visibleRowTop;
			const resolveVisibleRow = (): { element: HTMLElement; top: number } | null => {
				if (visibleItemId) {
					const item = scroller.querySelector<HTMLElement>(
						`[data-transcript-item="${CSS.escape(visibleItemId)}"]`,
					);
					if (item) return { element: item, top: visibleItemTop };
				}
				const row = visibleRowId
					? (Array.from(scroller.querySelectorAll<HTMLElement>("[data-chat-row-id]")).find(
							(candidate) => candidate.dataset.chatRowId === visibleRowId,
						) ?? null)
					: null;
				return row ? { element: row, top: visibleRowTop } : null;
			};
			const alignToTop = targetRect.top < unobscuredTop;
			controller.stabilizeAnchor(() => {
				if (controller.getSnapshot().following) return null;
				const bounds = scrollBounds(scroller);
				const currentSurvivor = foldSurvivorElement.current;
				if (
					currentSurvivor &&
					survivesInternalClipping(currentSurvivor, scroller, survivorOffset)
				) {
					return bounds.scrollTop + currentSurvivor.getBoundingClientRect().top - survivorTop;
				}
				if (!survivorInsideDisclosure) {
					const currentVisibleRow = resolveVisibleRow();
					if (currentVisibleRow) {
						return (
							bounds.scrollTop +
							currentVisibleRow.element.getBoundingClientRect().top -
							currentVisibleRow.top
						);
					}
				}
				if (disclosureAboveViewport) {
					const currentRow = resolveChangedRow();
					const heightDelta = currentRow
						? currentRow.getBoundingClientRect().height - changedRowHeight
						: scroller.scrollHeight - initialScrollHeight;
					return initialScrollTop + heightDelta;
				}
				if (disclosureBelowViewport) return initialScrollTop;
				if (!afterChange) return initialScrollTop;
				const currentTarget = resolveTarget();
				if (!currentTarget) return null;
				const currentRect = currentTarget.getBoundingClientRect();
				const currentViewport = scroller.getBoundingClientRect();
				const currentTrail = scroller
					.closest<HTMLElement>("[data-testid=chat-scroll]")
					?.querySelector<HTMLElement>("[data-testid=activity-breadcrumb-trail]");
				const destination = alignToTop
					? Math.max(currentViewport.top, currentTrail?.getBoundingClientRect().bottom ?? 0)
					: currentViewport.bottom - currentRect.height;
				return bounds.scrollTop + currentRect.top - destination;
			});
			return complete;
		},
		[clearFoldResizeObserver, controller, rebaseGuard],
	);

	useLayoutEffect(() => {
		clearReturnIntent();
		if (latestRowFrame.current !== null) cancelAnimationFrame(latestRowFrame.current);
		latestRowFrame.current = null;
		controller.setLatestEdge(edge);
		return () => {
			if (latestRowFrame.current !== null) cancelAnimationFrame(latestRowFrame.current);
			latestRowFrame.current = null;
		};
	}, [clearReturnIntent, controller, edge]);

	useLayoutEffect(() => {
		const previous = observedLifecycle.current;
		observedLifecycle.current = { isStreaming, settlementTick };
		if (settlementTick !== previous.settlementTick) {
			pendingImmediateTurn.current = false;
			const restoring =
				readingRestorePending.current &&
				readingRestoreGeneration.current === rowRevealGeneration.current;
			if (!restoring) cancelRowReveal();
			controller.settle();
			if (isStreaming) controller.setStreaming(true);
			return;
		}
		if (isStreaming !== previous.isStreaming) controller.setStreaming(isStreaming);
	}, [cancelRowReveal, controller, isStreaming, settlementTick]);

	useEffect(() => {
		if (!snapshot.moving) clearFoldResizeObserver();
	}, [clearFoldResizeObserver, snapshot.moving]);

	useLayoutEffect(() => {
		const row = latestUserRow;
		if (!row || row.id === previousUserRowId.current) return;
		previousUserRowId.current = row.id;
		const source = pendingImmediateTurn.current ? "immediate" : "queued";
		pendingImmediateTurn.current = false;
		if (source === "queued" && !isStreaming) return;
		controller.userTurnArrived(row.index, source);
	}, [controller, isStreaming, latestUserRow]);

	useLayoutEffect(() => {
		const rowId = latestRow?.id ?? null;
		if (rowId === previousLatestRowId.current) return;
		previousLatestRowId.current = rowId;
		if (rowId !== null && releaseRowIdRef.current !== null && rowId !== releaseRowIdRef.current) {
			releaseRowIdRef.current = null;
			controller.resumeAfterReveal();
		}
		if (latestRowFrame.current !== null) cancelAnimationFrame(latestRowFrame.current);
		latestRowFrame.current = null;
		if (!isStreaming || !latestRow || edge !== "top" || rowId === latestUserRow?.id) {
			return;
		}
		latestRowFrame.current = requestAnimationFrame(() => {
			latestRowFrame.current = null;
			if (previousLatestRowId.current !== rowId) return;
			controller.latestRowArrived(latestRow.index);
		});
	}, [controller, edge, isStreaming, latestRow, latestUserRow?.id]);

	useLayoutEffect(() => {
		if (!scrollerElement || !streamEdgeElement) return;
		controller.contentChanged();
	}, [controller, isStreaming, scrollerElement, streamEdgeElement]);

	useLayoutEffect(() => {
		const anchor = readingPositionRef.current.restore;
		if (!scrollerElement || !anchor || !readingRestorePending.current) return;
		readerLeft();
		const generation = rowRevealGeneration.current;
		readingRestoreGeneration.current = generation;
		const anchorTarget = () => {
			const row = mountedChatRow(scrollerElement, anchor.rowId);
			if (!row) return null;
			const viewportTop = scrollerElement.getBoundingClientRect().top;
			return (
				scrollerElement.scrollTop + row.getBoundingClientRect().top - viewportTop - anchor.offset
			);
		};
		let attempts = 0;
		let frame: number | null = null;
		const restore = () => {
			frame = null;
			if (generation !== rowRevealGeneration.current) {
				readingRestorePending.current = false;
				return;
			}
			attempts += 1;
			const target = anchorTarget();
			if (target !== null) {
				readingRestorePending.current = false;
				controller.restoreScrollTop(target);
				controller.stabilizeAnchor(anchorTarget);
				return;
			}
			if (attempts > ROW_MATERIALIZATION_FRAMES) {
				readingRestorePending.current = false;
				controller.returnToEdge();
				return;
			}
			if (attempts === 1 || attempts % 5 === 0) {
				materializeRow(
					generation,
					() => readingPositionRef.current.resolveIndex(anchor.rowId),
					"start",
					anchor.offset,
				);
			}
			frame = requestAnimationFrame(restore);
		};
		restore();
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
		};
	}, [controller, materializeRow, readerLeft, scrollerElement]);

	useLayoutEffect(
		() => () => {
			if (readingRestorePending.current || controller.isMountPending()) return;
			const scroller = scrollerRef.current;
			const row = scroller && !controller.getSnapshot().following ? topVisibleRow(scroller) : null;
			readingPositionRef.current.save(row ? { rowId: row.id, offset: row.top } : null);
		},
		[controller],
	);

	useLayoutEffect(() => {
		if (!headerElement || edge !== "top") return;
		measuredHeaderHeight.current = headerElement.getBoundingClientRect().height;
		const scrollerAtMount = scrollerRef.current;
		if (scrollerAtMount) headerAnchorScrollTop.current = boundedScrollTop(scrollerAtMount);
		const observer = new ResizeObserver(() => {
			const nextHeight = headerElement.getBoundingClientRect().height;
			const scroller = scrollerRef.current;
			if (scroller) {
				const previousScrollTop = headerAnchorScrollTop.current;
				const target = headerHeightScrollTarget(
					previousScrollTop,
					measuredHeaderHeight.current,
					nextHeight,
					scrollBounds(scroller),
					edge,
					controller.getSnapshot().following,
				);
				scroller.scrollTop = target;
				const actual = boundedScrollTop(scroller);
				recordProgrammaticScrollPosition();
				interactionStartScrollTop.current += actual - previousScrollTop;
			}
			measuredHeaderHeight.current = nextHeight;
			controller.contentChanged();
		});
		observer.observe(headerElement);
		return () => observer.disconnect();
	}, [controller, edge, headerElement, recordProgrammaticScrollPosition]);

	useEffect(() => {
		if (!scrollerElement) return;
		lastScrollerClientWidth.current = scrollerElement.clientWidth;
		const observer = new ResizeObserver(() => {
			const nextWidth = scrollerElement.clientWidth;
			if (nextWidth !== lastScrollerClientWidth.current) {
				lastScrollerClientWidth.current = nextWidth;
				controller.rebaseFollowCap();
			}
			controller.contentChanged();
		});
		observer.observe(scrollerElement);
		return () => {
			observer.disconnect();
			lastScrollerClientWidth.current = null;
		};
	}, [controller, scrollerElement]);

	useEffect(() => {
		if (!scrollerElement) return;
		let attempts = 0;
		let frame: number | null = null;
		let observer: ResizeObserver | null = null;
		const observeItemList = () => {
			const itemList = scrollerElement.querySelector<HTMLElement>(
				'[data-testid="virtuoso-item-list"]',
			);
			if (itemList) {
				rebaseGuard();
				observer = new ResizeObserver(checkGuard);
				observer.observe(itemList);
				return;
			}
			if (attempts >= 60) return;
			attempts += 1;
			frame = requestAnimationFrame(observeItemList);
		};
		observeItemList();
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
			observer?.disconnect();
		};
	}, [checkGuard, rebaseGuard, scrollerElement]);

	useEffect(() => {
		if (!scrollerElement) return;
		const methods = ["scrollBy", "scrollTo"] as const;
		for (const method of methods) {
			const native = scrollerElement[method];
			Object.defineProperty(scrollerElement, method, {
				configurable: true,
				value: (...args: unknown[]) => {
					const before = scrollerElement.scrollTop;
					Reflect.apply(native, scrollerElement, args);
					scrollApiShift.current += scrollerElement.scrollTop - before;
				},
			});
		}
		return () => {
			for (const method of methods) Reflect.deleteProperty(scrollerElement, method);
		};
	}, [scrollerElement]);

	useEffect(() => {
		if (!scrollerElement) return;
		previousTouchScrollTop.current = boundedScrollTop(scrollerElement);
		scrollApiShift.current = 0;
		const onScroll = () => {
			const nextScrollTop = boundedScrollTop(scrollerElement);
			const headerHeight = headerElementRef.current?.getBoundingClientRect().height ?? 0;
			if (Math.abs(headerHeight - measuredHeaderHeight.current) <= 0.5) {
				headerAnchorScrollTop.current = nextScrollTop;
			}
			const delta = nextScrollTop - previousTouchScrollTop.current;
			const scrollApiDelta = scrollApiShift.current;
			const readerDelta = delta - scrollApiDelta;
			const scrollApiOnly = scrollApiDelta !== 0 && Math.abs(readerDelta) < 0.5;
			previousTouchScrollTop.current = nextScrollTop;
			scrollApiShift.current = 0;
			if (!scrollApiOnly) scrollSinceEnd.current = true;
			const expectedProgrammaticScrollTop = programmaticScrollTop.current;
			if (
				expectedProgrammaticScrollTop !== null &&
				Math.abs(nextScrollTop - expectedProgrammaticScrollTop) <= 1
			) {
				programmaticScrollTop.current = null;
				return;
			}
			programmaticScrollTop.current = null;
			if (delta === 0) return;
			controller.reconcileRoom();
			const now = performance.now();
			if (returnIntentUntil.current <= now) returnIntentUntil.current = 0;
			if (pointerIntentUntil.current <= now) pointerIntentUntil.current = 0;
			if (keyboardIntentUntil.current <= now) keyboardIntentUntil.current = 0;
			if (wheelIntentUntil.current <= now) wheelIntentUntil.current = 0;
			const pointerMoving =
				(activePointerId.current !== null && pointerMayContinueScroll.current) ||
				pointerIntentUntil.current > now;
			const keyboardMoving = keyboardIntentUntil.current > now;
			const wheelMoving = wheelIntentUntil.current > now;
			const wheelReturning = returnIntentUntil.current > now;
			const clamped = reachedLatestEdge(scrollerElement, "bottom");
			if (
				scrollApiOnly ||
				(!touchMomentum.current &&
					!pointerMoving &&
					!keyboardMoving &&
					!wheelMoving &&
					!wheelReturning &&
					(clamped || !scriptlessFrameInput(scrollerElement)))
			) {
				if (!clamped) checkGuard();
				return;
			}
			const movedTowardLatest = edge === "bottom" ? readerDelta > 0 : readerDelta < 0;
			touchMovingTowardLatest.current = movedTowardLatest;
			nativeResume.current = null;
			cancelRowReveal();
			controller.readerLeft();
			if (!movedTowardLatest) {
				returnIntentUntil.current = 0;
				guardAnchor.current = null;
				return;
			}
			if (reachedLatestEdge(scrollerElement, edge)) {
				controller.readerReachedEdge();
				returnIntentUntil.current = 0;
				if (activePointerId.current === null && !touchMomentum.current) clearReturnIntent();
				guardAnchor.current = null;
				return;
			}
			if (touchMomentum.current && !touchPointerActive.current) scheduleTouchSettle(1_000);
			guardAnchor.current = null;
		};
		const onScrollEnd = () => {
			if (!scrollSinceEnd.current) return;
			scrollSinceEnd.current = false;
			if (activePointerId.current !== null) return;
			const now = performance.now();
			if (
				nativeResume.current !== null &&
				(wheelIntentUntil.current > now || keyboardIntentUntil.current > now)
			)
				return;
			if (touchMomentum.current) {
				if (touchMovingTowardLatest.current === true || reachedLatestEdge(scrollerElement, edge)) {
					settleTouch();
				} else {
					scheduleTouchSettle(1_000);
				}
				return;
			}
			if (
				returnIntentUntil.current > performance.now() &&
				reachedLatestEdge(scrollerElement, edge)
			) {
				controller.readerReachedEdge();
			}
			clearReturnIntent();
		};
		scrollerElement.addEventListener("scroll", onScroll, { passive: true });
		scrollerElement.addEventListener("scrollend", onScrollEnd);
		return () => {
			scrollerElement.removeEventListener("scroll", onScroll);
			scrollerElement.removeEventListener("scrollend", onScrollEnd);
		};
	}, [
		cancelRowReveal,
		checkGuard,
		clearReturnIntent,
		controller,
		edge,
		scheduleTouchSettle,
		scrollerElement,
		settleTouch,
	]);

	useEffect(() => {
		const onSelectionChange = () => {
			const scroller = scrollerRef.current;
			const selection = document.getSelection();
			if (
				!scroller ||
				!selection ||
				selection.isCollapsed ||
				!selection.anchorNode ||
				!scroller.contains(selection.anchorNode)
			) {
				return;
			}
			readerLeft();
		};
		document.addEventListener("selectionchange", onSelectionChange);
		return () => document.removeEventListener("selectionchange", onSelectionChange);
	}, [readerLeft]);

	useEffect(
		() => () => {
			clearReturnIntent();
			if (latestRowFrame.current !== null) cancelAnimationFrame(latestRowFrame.current);
			latestRowFrame.current = null;
			clearFoldResizeObserver();
			cancelRowReveal(false);
			controller.dispose();
		},
		[cancelRowReveal, clearFoldResizeObserver, clearReturnIntent, controller],
	);

	const handleScrollerRef = useCallback((element: HTMLElement | Window | null) => {
		const next = element instanceof HTMLElement ? element : null;
		scrollerRef.current = next;
		if (next) headerAnchorScrollTop.current = boundedScrollTop(next);
		setScrollerElement(next);
	}, []);

	const headerRef = useCallback<RefCallback<HTMLDivElement>>((element) => {
		headerElementRef.current = element;
		measuredHeaderHeight.current = element?.getBoundingClientRect().height ?? 0;
		const scroller = scrollerRef.current;
		if (scroller) headerAnchorScrollTop.current = boundedScrollTop(scroller);
		setHeaderElement(element);
	}, []);

	const streamEdgeRef = useCallback<RefCallback<HTMLDivElement>>((element) => {
		edgeRef.current = element;
		setStreamEdgeElement(element);
	}, []);

	const runwayRef = useCallback<RefCallback<HTMLDivElement>>(
		(element) => {
			runwayElementRef.current = element;
			if (!element) return;
			element.style.height = `${runwayHeightRef.current}px`;
			recordProgrammaticScrollPosition();
			controller.contentChanged();
		},
		[controller, recordProgrammaticScrollPosition],
	);

	const armImmediateTurn = useCallback(() => {
		clearReturnIntent();
		cancelRowReveal();
		pendingImmediateTurn.current = true;
		controller.armImmediateTurn();
	}, [cancelRowReveal, clearReturnIntent, controller]);

	const cancelImmediateTurn = useCallback(
		(streaming: boolean) => {
			pendingImmediateTurn.current = false;
			controller.cancelImmediateTurn(streaming);
		},
		[controller],
	);

	const cancelAutomaticReveal = useCallback(() => controller.cancelReveal(), [controller]);

	const leaveFollow = useCallback(() => {
		if (controller.getSnapshot().following) readerLeft();
	}, [controller, readerLeft]);

	const revealElement = useCallback(
		(target: HTMLElement, options: ChatRevealOptions) => {
			const scroller = scrollerRef.current;
			if (!scroller?.contains(target)) return;
			cancelRowReveal();
			if (options.provenance === "user-navigation") readerLeft();
			else clearReturnIntent();
			if (options.runway === "release") {
				releaseRowIdRef.current = latestRowIdRef.current;
				controller.releaseRunway();
			}
			controller.revealTo(() => {
				if (!scroller.contains(target)) return null;
				const viewportRect = scroller.getBoundingClientRect();
				const targetRect = target.getBoundingClientRect();
				return revealScrollTop(
					{
						...scrollBounds(scroller),
						viewportTop: viewportRect.top,
						viewportBottom: viewportRect.bottom,
						topInset: options.topInset ?? 0,
						targetTop: targetRect.top,
						targetBottom: targetRect.bottom,
					},
					options.block,
				);
			}, options.stability === "bounded");
		},
		[cancelRowReveal, clearReturnIntent, controller, readerLeft],
	);

	const revealRow = useCallback(
		(
			rowId: string,
			resolveIndex: () => number,
			align: "start" | "center" | "end",
			onComplete: (result: RowRevealResult) => void,
		) => {
			cancelRowReveal();
			readerLeft();
			rowRevealCompletion.current = onComplete;
			controller.releaseRunway();
			const scroller = scrollerRef.current;
			if (!scroller) {
				rowRevealCompletion.current = null;
				onComplete("missing");
				return () => undefined;
			}
			const generation = rowRevealGeneration.current;
			let attempts = 0;
			let alignedFrames = 0;
			let revealStarted = false;
			const finish = (result: RowRevealResult) => {
				if (generation !== rowRevealGeneration.current) return;
				rowRevealGeneration.current += 1;
				if (rowRevealFrame.current !== null) cancelAnimationFrame(rowRevealFrame.current);
				rowRevealFrame.current = null;
				if (result !== "found") controller.cancelReveal();
				const completion = rowRevealCompletion.current;
				rowRevealCompletion.current = null;
				completion?.(result);
			};
			const startMeasuredReveal = () => {
				revealStarted = true;
				alignedFrames = 0;
				controller.revealTo(() => {
					const current = mountedChatRow(scroller, rowId);
					return current ? rowAlignmentTarget(scroller, current, align) : null;
				}, true);
			};
			const waitForAlignedRow = () => {
				if (generation !== rowRevealGeneration.current) return;
				attempts += 1;
				const row = mountedChatRow(scroller, rowId);
				if (!row) {
					revealStarted = false;
					alignedFrames = 0;
					if (attempts === 1 || attempts % 5 === 0) materializeRow(generation, resolveIndex, align);
				} else if (!revealStarted) {
					startMeasuredReveal();
				} else if (!controller.getSnapshot().moving) {
					const bounds = scrollBounds(scroller);
					const target = Math.min(
						bounds.maxScrollTop,
						Math.max(0, rowAlignmentTarget(scroller, row, align)),
					);
					if (Math.abs(target - bounds.scrollTop) > 1) startMeasuredReveal();
					else alignedFrames += 1;
					if (alignedFrames >= ROW_ALIGNMENT_STABILITY_FRAMES) {
						finish("found");
						return;
					}
				}
				if (attempts >= ROW_MATERIALIZATION_FRAMES) {
					finish("missing");
					return;
				}
				rowRevealFrame.current = requestAnimationFrame(waitForAlignedRow);
			};
			waitForAlignedRow();
			return () => {
				if (generation !== rowRevealGeneration.current) return;
				cancelRowReveal(false);
				controller.cancelReveal();
			};
		},
		[cancelRowReveal, controller, materializeRow, readerLeft],
	);

	const scrollToLatest = useCallback(() => {
		clearReturnIntent();
		cancelRowReveal();
		controller.returnToEdge();
	}, [cancelRowReveal, clearReturnIntent, controller]);
	const rearmDetachedReaderAtEdge = useCallback(() => {
		const scroller = scrollerRef.current;
		if (!scroller || controller.getSnapshot().following || !reachedLatestEdge(scroller, edge)) {
			return;
		}
		clearReturnIntent();
		cancelRowReveal();
		controller.readerReachedEdge();
	}, [cancelRowReveal, clearReturnIntent, controller, edge]);
	const handleContentHeight = useCallback(() => controller.contentChanged(), [controller]);

	const onPointerDown = useCallback<PointerEventHandler>(
		(event) => {
			const scroller = scrollerRef.current;
			const pausing =
				scroller !== null && (event.pointerType === "touch" || event.target === scroller);
			if (pausing) clearIntent();
			else clearReturnIntent();
			programmaticScrollTop.current = null;
			const scrollTop = scroller ? boundedScrollTop(scroller) : 0;
			interactionStartScrollTop.current = scrollTop;
			previousTouchScrollTop.current = scrollTop;
			scrollApiShift.current = 0;
			activePointerId.current = event.pointerId;
			activePointerType.current = event.pointerType;
			pointerMayContinueScroll.current = event.pointerType !== "touch" && event.target === scroller;
			if (pausing) pauseForNativeInput();
			touchPointerActive.current = event.pointerType === "touch";
			touchMomentum.current = event.pointerType === "touch";
			touchMovingTowardLatest.current = null;
		},
		[clearIntent, clearReturnIntent, pauseForNativeInput],
	);

	const finishPointerInteraction = useCallback(
		(pointerType: string, pointerId: number, terminal: "up" | "cancel") => {
			if (activePointerId.current !== pointerId || activePointerType.current !== pointerType) {
				return;
			}
			const mayContinueScrolling = pointerMayContinueScroll.current;
			activePointerId.current = null;
			activePointerType.current = null;
			pointerMayContinueScroll.current = false;
			resumeNativeMotion();
			const scroller = scrollerRef.current;
			const delta = (scroller ? boundedScrollTop(scroller) : 0) - interactionStartScrollTop.current;
			const totalMovedTowardLatest = edge === "bottom" ? delta > 1 : delta < -1;
			if (pointerType === "touch") {
				touchPointerActive.current = false;
				touchMomentum.current = true;
				const movedTowardLatest = touchMovingTowardLatest.current ?? totalMovedTowardLatest;
				touchMovingTowardLatest.current = movedTowardLatest;
				returnIntentUntil.current = 0;
				if (
					terminal === "up" &&
					movedTowardLatest &&
					scroller &&
					reachedLatestEdge(scroller, edge)
				) {
					controller.readerReachedEdge();
					clearReturnIntent();
					return;
				}
				scheduleTouchSettle(terminal === "cancel" ? 1_000 : 500);
				return;
			}
			const pointerMoved =
				touchMovingTowardLatest.current !== null || (mayContinueScrolling && Math.abs(delta) > 1);
			if (!pointerMoved && !mayContinueScrolling) {
				clearReturnIntent();
				return;
			}
			const movedTowardLatest = touchMovingTowardLatest.current ?? totalMovedTowardLatest;
			const intentUntil = performance.now() + NATIVE_SCROLL_INTENT_MS;
			pointerIntentUntil.current = intentUntil;
			returnIntentUntil.current = movedTowardLatest ? intentUntil : 0;
			if (movedTowardLatest && scroller && reachedLatestEdge(scroller, edge)) {
				controller.readerReachedEdge();
				clearReturnIntent();
				return;
			}
			scheduleTouchSettle(NATIVE_SCROLL_INTENT_MS);
		},
		[clearReturnIntent, controller, edge, resumeNativeMotion, scheduleTouchSettle],
	);

	const onPointerUp = useCallback<PointerEventHandler>(
		(event) => finishPointerInteraction(event.pointerType, event.pointerId, "up"),
		[finishPointerInteraction],
	);

	const onPointerCancel = useCallback<PointerEventHandler>(
		(event) => finishPointerInteraction(event.pointerType, event.pointerId, "cancel"),
		[finishPointerInteraction],
	);

	useEffect(() => {
		if (!scrollerElement) return;
		const armWheelIntent = (deltaY: number) => {
			pointerIntentUntil.current = 0;
			keyboardIntentUntil.current = 0;
			programmaticScrollTop.current = null;
			const movesTowardLatest = edge === "bottom" ? deltaY > 0 : deltaY < 0;
			const intentUntil = performance.now() + 1_000;
			wheelIntentUntil.current = intentUntil;
			returnIntentUntil.current = movesTowardLatest ? intentUntil : 0;
			pauseForNativeInput("pending");
			scheduleTouchSettle(1_000);
		};
		const onWheel = (event: WheelEvent) => {
			if (event.deltaY === 0) return;
			if (!canScrollBy(scrollerElement, event.deltaY)) {
				const towardLatest = edge === "bottom" ? event.deltaY > 0 : event.deltaY < 0;
				if (towardLatest && !descendantConsumesWheel(event, scrollerElement)) {
					rearmDetachedReaderAtEdge();
				}
				return;
			}
			armWheelIntent(event.deltaY);
		};
		const onFrameInput = (event: Event) => {
			const deltaY = (event as CustomEvent<FrameInputDetail>).detail?.deltaY;
			if (typeof deltaY === "number" && canScrollBy(scrollerElement, deltaY))
				armWheelIntent(deltaY);
		};
		scrollerElement.addEventListener("wheel", onWheel, { capture: true, passive: false });
		scrollerElement.addEventListener(FRAME_INPUT_EVENT, onFrameInput);
		return () => {
			scrollerElement.removeEventListener("wheel", onWheel, { capture: true });
			scrollerElement.removeEventListener(FRAME_INPUT_EVENT, onFrameInput);
		};
	}, [edge, pauseForNativeInput, rearmDetachedReaderAtEdge, scheduleTouchSettle, scrollerElement]);

	const keyboardScroll = useCallback(
		(key: string, shiftKey: boolean): "latest" | "native" | "none" => {
			const movesTowardTop =
				key === "ArrowUp" || key === "PageUp" || key === "Home" || (key === " " && shiftKey);
			const movesTowardBottom =
				key === "ArrowDown" || key === "PageDown" || key === "End" || (key === " " && !shiftKey);
			const movesTowardLatest = edge === "top" ? movesTowardTop : movesTowardBottom;
			const movesTowardHistory = edge === "top" ? movesTowardBottom : movesTowardTop;
			if (!movesTowardLatest && !movesTowardHistory) return "none";
			if (
				movesTowardLatest &&
				((edge === "top" && key === "Home") || (edge === "bottom" && key === "End"))
			) {
				scrollToLatest();
				return "latest";
			}
			const scroller = scrollerRef.current;
			const deltaY = movesTowardTop ? -1 : 1;
			if (!scroller) return "none";
			if (!canScrollBy(scroller, deltaY)) {
				if (movesTowardLatest) rearmDetachedReaderAtEdge();
				return "none";
			}
			pointerIntentUntil.current = 0;
			wheelIntentUntil.current = 0;
			programmaticScrollTop.current = null;
			keyboardIntentUntil.current = performance.now() + NATIVE_SCROLL_INTENT_MS;
			returnIntentUntil.current = movesTowardHistory ? 0 : keyboardIntentUntil.current;
			pauseForNativeInput("pending");
			scheduleTouchSettle(NATIVE_SCROLL_INTENT_MS);
			return "native";
		},
		[edge, pauseForNativeInput, rearmDetachedReaderAtEdge, scheduleTouchSettle, scrollToLatest],
	);

	const onKeyDown = useCallback(
		(event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			const interactive = event.target !== scrollerRef.current && isInteractiveTarget(event.target);
			if (event.key === "Tab") {
				pointerIntentUntil.current = 0;
				wheelIntentUntil.current = 0;
				returnIntentUntil.current = 0;
				keyboardIntentUntil.current = performance.now() + NATIVE_SCROLL_INTENT_MS;
				if (scrollerRef.current) pauseForNativeInput("pending");
				scheduleTouchSettle(NATIVE_SCROLL_INTENT_MS);
				return;
			}
			if (interactive || !KEYBOARD_SCROLL_KEYS.has(event.key)) return;
			if (keyboardScroll(event.key, event.shiftKey) === "latest") event.preventDefault();
		},
		[keyboardScroll, pauseForNativeInput, scheduleTouchSettle],
	);

	const keyboardScrollBy = useCallback(
		(delta: number) => {
			const scroller = scrollerRef.current;
			if (!scroller || Math.abs(delta) < 0.5) return;
			if (keyboardScroll(delta < 0 ? "ArrowUp" : "ArrowDown", false) !== "native") return;
			scroller.scrollTop = boundedScrollTop(scroller) + delta;
		},
		[keyboardScroll],
	);

	const scrollPage = useCallback(
		(direction: -1 | 1) => {
			const scroller = scrollerRef.current;
			if (scroller) keyboardScrollBy(direction * readingPage(scroller.clientHeight));
		},
		[keyboardScrollBy],
	);

	useEffect(() => {
		if (!scrollerElement) return;
		scrollerElement.addEventListener("keydown", onKeyDown);
		return () => scrollerElement.removeEventListener("keydown", onKeyDown);
	}, [onKeyDown, scrollerElement]);

	return {
		followOutput: false,
		handleContentHeight,
		handleScrollerRef,
		headerRef,
		streamEdgeRef,
		runwayRef,
		scrollerElement,
		showScrollButton: snapshot.buttonLabel !== null,
		scrollButtonLabel: snapshot.buttonLabel,
		scrollMoving: snapshot.moving,
		scrollToLatest,
		scrollPage,
		keyboardScrollBy,
		armImmediateTurn,
		cancelImmediateTurn,
		cancelAutomaticReveal,
		leaveFollow,
		revealElement,
		revealRow,
		prepareFoldChange,
		runwayActive: snapshot.runway,
		followState: snapshot.following ? "following" : "detached",
		containerProps: {
			onPointerCancel,
			onPointerDown,
			onPointerUp,
		},
	};
}
