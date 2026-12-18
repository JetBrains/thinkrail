import {
	type ComponentProps,
	createContext,
	type KeyboardEvent,
	use,
	useCallback,
	useLayoutEffect,
	useRef,
} from "react";
import { canFocus, focusAndReveal, revealHorizontally, TABBABLE_SELECTOR } from "./focus";
import { isImeComposing } from "./keyboard";

export type ToolbarOrientation = "horizontal" | "vertical";

export const ToolbarRoving = createContext(true);

const CONTROLS = `${TABBABLE_SELECTOR},[tabindex]`;
const TOOLBAR = '[role="toolbar"]';
const TEXT_ENTRY = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const SHELTERED = '[aria-hidden="true"], [inert]';

function rovingCandidates(root: HTMLElement, selector: string): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
		(control) => control.closest(TOOLBAR) === root && !control.matches(TEXT_ENTRY),
	);
}

function eligible(control: HTMLElement, root: HTMLElement): boolean {
	if (!canFocus(control) || control.matches('[aria-disabled="true"]')) return false;
	for (let node: HTMLElement | null = control; node && node !== root; node = node.parentElement) {
		if (node.matches(SHELTERED)) return false;
	}
	return getComputedStyle(control).visibility === "visible";
}

export function toolbarStep(
	key: string,
	index: number,
	count: number,
	orientation: ToolbarOrientation,
): number | null {
	if (count < 2 || index < 0) return null;
	const [previous, next] =
		orientation === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	if (key === next) return (index + 1) % count;
	if (key === previous) return (index - 1 + count) % count;
	return null;
}

export function handleToolbarKeyDown(
	event: KeyboardEvent<HTMLElement>,
	options: { selector?: string; key?: string | undefined } = {},
): void {
	if (event.defaultPrevented || isImeComposing(event.nativeEvent)) return;
	const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
	const key = options.key ?? (modified ? undefined : event.key);
	if (key === undefined) return;
	const root = event.currentTarget;
	const target = event.target;
	if (!(target instanceof Element) || target.closest(TOOLBAR) !== root) return;
	if (target.closest(TEXT_ENTRY)) return;
	const selector = options.selector ?? CONTROLS;
	const controls = rovingCandidates(root, selector).filter((control) => eligible(control, root));
	const current = target.closest<HTMLElement>(selector);
	const vertical = root.getAttribute("aria-orientation") === "vertical";
	const next = toolbarStep(
		key,
		current ? controls.indexOf(current) : -1,
		controls.length,
		vertical ? "vertical" : "horizontal",
	);
	const control = next === null ? undefined : controls[next];
	if (!control) return;
	event.preventDefault();
	event.stopPropagation();
	if (vertical) {
		focusAndReveal(control);
		return;
	}
	control.focus({ preventScroll: true });
	revealHorizontally(control);
}

export function syncToolbarTabStop(
	root: HTMLElement,
	remembered: HTMLElement | undefined,
	picked: EventTarget | null = null,
): HTMLElement | undefined {
	if (root.closest(SHELTERED) || root.getClientRects().length === 0) return remembered;
	const candidates = rovingCandidates(root, CONTROLS);
	const controls = candidates.filter((control) => eligible(control, root));
	const pressed = picked instanceof Element ? picked.closest(CONTROLS) : null;
	const active = root.ownerDocument.activeElement;
	const stop =
		controls.find((control) => control === pressed) ??
		controls.find((control) => control === active) ??
		(remembered && controls.includes(remembered) ? remembered : controls[0]);
	for (const control of candidates) {
		const tabIndex = control === stop ? "0" : "-1";
		if (control.getAttribute("tabindex") !== tabIndex) control.setAttribute("tabindex", tabIndex);
	}
	return stop;
}

export function Toolbar({
	orientation = "horizontal",
	onKeyDown,
	ref,
	...props
}: Omit<ComponentProps<"div">, "role" | "aria-orientation"> & {
	orientation?: ToolbarOrientation;
}) {
	const roving = use(ToolbarRoving);
	const root = useRef<HTMLDivElement>(null);
	const attach = useCallback(
		(element: HTMLDivElement | null) => {
			root.current = element;
			if (typeof ref === "function") {
				const cleanup = ref(element);
				if (cleanup)
					return () => {
						root.current = null;
						cleanup();
					};
			} else if (ref) ref.current = element;
			return undefined;
		},
		[ref],
	);
	useLayoutEffect(() => {
		const element = root.current;
		if (!element || !roving) return;
		let remembered: HTMLElement | undefined;
		const sync = (picked: EventTarget | null = null) => {
			const stop = syncToolbarTabStop(element, remembered, picked);
			if (picked) remembered = stop;
		};
		const onPick = (event: Event) => sync(event.target);
		const onChange = () => sync();
		sync();
		element.addEventListener("focusin", onPick);
		element.addEventListener("pointerdown", onPick);
		const observer = new MutationObserver(onChange);
		observer.observe(element, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: [
				"disabled",
				"aria-disabled",
				"hidden",
				"inert",
				"aria-hidden",
				"class",
				"style",
				"tabindex",
			],
		});
		for (let parent = element.parentElement; parent; parent = parent.parentElement) {
			observer.observe(parent, {
				attributes: true,
				attributeFilter: ["disabled", "hidden", "inert", "aria-hidden", "class", "style"],
			});
		}
		const resize = new ResizeObserver(onChange);
		resize.observe(element);
		return () => {
			element.removeEventListener("focusin", onPick);
			element.removeEventListener("pointerdown", onPick);
			observer.disconnect();
			resize.disconnect();
		};
	}, [roving]);
	return (
		<div
			{...props}
			ref={attach}
			role="toolbar"
			aria-orientation={orientation}
			onKeyDown={(event) => {
				onKeyDown?.(event);
				if (roving) handleToolbarKeyDown(event);
			}}
		/>
	);
}
