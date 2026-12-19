import {
	createContext,
	createElement,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

const foldState = new Map<string, boolean>();
const foldExpanders = new Map<string, Set<() => void>>();
const noop = () => undefined;

export function foldOverride(id: string): boolean | undefined {
	return foldState.get(id);
}

/** Resolves the expansion a detail surface renders: a manual override, else the setting or its own fallback. */
export function effectiveDetailExpanded(
	id: string,
	detailDefaultExpanded: boolean,
	fallback = false,
): boolean {
	return foldOverride(id) ?? (detailDefaultExpanded || fallback);
}

/** Opens these folds, mounted or not, as a reveal does before it lands inside them. */
export function expandFolds(ids: readonly string[]): void {
	for (const id of ids) {
		foldState.set(id, true);
		for (const expand of foldExpanders.get(id) ?? []) expand();
	}
}

export type FoldAnchorResolver = () => HTMLElement | null;
export type FoldChangeProvenance = "user" | "automatic" | "detailDefault";
type FoldChangeCompletion = () => void;
type PrepareFoldChange = (
	resolveAnchor: FoldAnchorResolver,
	provenance?: FoldChangeProvenance,
) => FoldChangeCompletion;
type FoldAnchorRef = (element: HTMLElement | null) => void;
type FoldToggle = (event?: ReactMouseEvent<HTMLElement>) => void;

const FoldGeometryContext = createContext<PrepareFoldChange>(() => noop);

export function FoldGeometryProvider({
	onBeforeChange,
	children,
}: {
	onBeforeChange: PrepareFoldChange;
	children: ReactNode;
}) {
	return createElement(FoldGeometryContext.Provider, { value: onBeforeChange }, children);
}

interface StepDetails {
	readonly expanded: boolean;
}

const STEP_DETAILS_OFF: StepDetails = { expanded: false };
const StepDetailsContext = createContext<StepDetails>(STEP_DETAILS_OFF);
const anchoredDetailDefaults = new WeakSet<object>();

function claimDetailAnchor(detail: object): boolean {
	if (anchoredDetailDefaults.has(detail)) return false;
	anchoredDetailDefaults.add(detail);
	return true;
}

/** Seeds the detail folds (steps, tool output, cards) from the chat's `showStepDetails` setting. */
export function StepDetailsProvider({
	defaultExpanded,
	children,
}: {
	defaultExpanded: boolean;
	children: ReactNode;
}) {
	const value = useMemo<StepDetails>(() => ({ expanded: defaultExpanded }), [defaultExpanded]);
	return createElement(StepDetailsContext.Provider, { value }, children);
}

export function useDetailFold(id: string, fallback = false): [boolean, FoldToggle, FoldAnchorRef] {
	const detail = useContext(StepDetailsContext);
	return useFold(id, detail.expanded || fallback, detail);
}

export function useFoldGeometry(): PrepareFoldChange {
	return useContext(FoldGeometryContext);
}

export function useFoldAnchor(id: string): [FoldAnchorResolver, FoldAnchorRef] {
	const anchor = useRef<HTMLElement | null>(null);
	const chatRoot = useRef<HTMLElement | null>(null);
	const resolveAnchor = useCallback(() => {
		if (anchor.current?.isConnected) return anchor.current;
		return (
			Array.from(
				chatRoot.current?.querySelectorAll<HTMLElement>("[data-chat-fold-anchor]") ?? [],
			).find((element) => element.dataset.chatFoldAnchor === id) ?? null
		);
	}, [id]);
	const anchorRef = useCallback<FoldAnchorRef>(
		(element) => {
			anchor.current = element;
			if (!element) return;
			element.dataset.chatFoldAnchor = id;
			chatRoot.current = element.closest<HTMLElement>("[data-testid=chat-scroll]");
		},
		[id],
	);
	return [resolveAnchor, anchorRef];
}

export function useFold(
	id: string,
	fallback = false,
	detailBatch?: object,
): [boolean, FoldToggle, FoldAnchorRef] {
	const prepareChange = useFoldGeometry();
	const completeChange = useRef<FoldChangeCompletion>(noop);
	const previousDetail = useRef(detailBatch);
	const [resolveAnchor, anchorRef] = useFoldAnchor(id);
	const [override, setOverride] = useState<boolean | undefined>(() => foldState.get(id));
	const [fallbackExpanded, setFallbackExpanded] = useState(fallback);
	const expanded = override ?? fallbackExpanded;
	useLayoutEffect(() => {
		const detailChanged = detailBatch !== previousDetail.current;
		previousDetail.current = detailBatch;
		if (fallback === fallbackExpanded) return;
		if (
			override === undefined &&
			resolveAnchor() &&
			(!detailChanged || (detailBatch !== undefined && claimDetailAnchor(detailBatch)))
		) {
			completeChange.current = prepareChange(
				resolveAnchor,
				detailChanged ? "detailDefault" : undefined,
			);
		}
		setFallbackExpanded(fallback);
	}, [detailBatch, fallback, fallbackExpanded, override, prepareChange, resolveAnchor]);
	useLayoutEffect(() => {
		const complete = completeChange.current;
		completeChange.current = noop;
		complete();
	}, [expanded]);
	useEffect(() => {
		const expand = () => setOverride(true);
		const expanders = foldExpanders.get(id) ?? new Set<() => void>();
		expanders.add(expand);
		foldExpanders.set(id, expanders);
		return () => {
			expanders.delete(expand);
			if (expanders.size === 0 && foldExpanders.get(id) === expanders) foldExpanders.delete(id);
		};
	}, [id]);
	const toggle: FoldToggle = (event) => {
		if (event) completeChange.current = prepareChange(resolveAnchor, "user");
		const next = !expanded;
		foldState.set(id, next);
		setOverride(next);
	};
	return [expanded, toggle, anchorRef];
}

const selectionState = new Map<string, string | null>();

export function useSelection(
	id: string,
): [string | null, (key: string, event?: ReactMouseEvent<HTMLElement>) => void] {
	const prepareChange = useFoldGeometry();
	const completeChange = useRef<FoldChangeCompletion>(noop);
	const [selected, setSelected] = useState<string | null>(() => selectionState.get(id) ?? null);
	useLayoutEffect(() => {
		const complete = completeChange.current;
		completeChange.current = noop;
		complete();
	}, [selected]);
	const select = (key: string, event?: ReactMouseEvent<HTMLElement>) => {
		if (event) {
			const anchor = event.currentTarget;
			completeChange.current = prepareChange(() => anchor, "user");
		}
		const next = selected === key ? null : key;
		selectionState.set(id, next);
		setSelected(next);
	};
	return [selected, select];
}
