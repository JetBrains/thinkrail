import { fontsLoaded, resolveFont, watchFont } from "@thinkrail/ui/fonts";
import { useLayoutEffect, useState } from "react";
import type { DiffTabView } from "../store";

const SPLIT_COLUMNS = 2 * (40 + 6);
const HYSTERESIS_COLUMNS = 4;
let lastAutomatic: DiffTabView = "split";

function codeColumnWidth(): number {
	const probe = document.createElement("span");
	probe.className = "absolute invisible whitespace-pre tr-code-editor";
	probe.setAttribute("aria-hidden", "true");
	probe.textContent = "0".repeat(SPLIT_COLUMNS);
	document.body.append(probe);
	const width = probe.getBoundingClientRect().width;
	probe.remove();
	return width / SPLIT_COLUMNS;
}

export function resolveAutomaticView(
	width: number,
	column: number,
	current: DiffTabView,
): DiffTabView {
	const columns = width / column;
	if (current === "split") return columns < SPLIT_COLUMNS - HYSTERESIS_COLUMNS ? "inline" : "split";
	return columns >= SPLIT_COLUMNS + HYSTERESIS_COLUMNS ? "split" : "inline";
}

export function useResponsiveDiffView(explicit: DiffTabView | undefined, mobile: boolean) {
	const [element, setElement] = useState<HTMLElement | null>(null);
	const [automatic, setAutomatic] = useState<DiffTabView>(lastAutomatic);
	useLayoutEffect(() => {
		if (!element || explicit || mobile) return;
		let active = true;
		let column = codeColumnWidth();
		const measure = () => {
			if (!active) return;
			const width = element.getBoundingClientRect().width;
			if (width <= 0 || column <= 0) return;
			setAutomatic((current) => {
				const next = resolveAutomaticView(width, column, current);
				lastAutomatic = next;
				return next;
			});
		};
		const updateFont = () => {
			if (!active) return;
			column = codeColumnWidth();
			measure();
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		const stopFont = watchFont("tr-code-editor", ["family", "size", "weight"], updateFont);
		void fontsLoaded(resolveFont("tr-code-editor")).then(updateFont);
		return () => {
			active = false;
			observer.disconnect();
			stopFont();
		};
	}, [element, explicit, mobile]);
	return [setElement, mobile ? "inline" : (explicit ?? automatic)] as const;
}
