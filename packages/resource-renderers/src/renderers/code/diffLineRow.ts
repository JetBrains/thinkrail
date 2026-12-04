import type { AnnotationSide } from "@pierre/diffs";

export function diffLineRow(
	root: ParentNode,
	lineNumber: number,
	side: AnnotationSide,
): HTMLElement | null {
	const line = `[data-line="${lineNumber}"]`;
	if (!root.querySelector("[data-code][data-unified]")) {
		return root.querySelector<HTMLElement>(`[data-${side}] ${line}`);
	}
	return root.querySelector<HTMLElement>(
		side === "deletions"
			? `${line}[data-line-type="change-deletion"]`
			: `${line}:not([data-line-type="change-deletion"])`,
	);
}
