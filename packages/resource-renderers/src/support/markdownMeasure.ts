import { cn } from "@thinkrail/ui/utils";

export const MARKDOWN_MEASURE_PROPERTY = "--markdown-measure";

export function markdownMeasure(width: number): string {
	return `${width}ch`;
}

export function markdownArticleClassName(bounded: boolean): string {
	return cn(
		"mx-auto px-24 py-16",
		bounded ? "w-full max-w-[var(--markdown-measure)]" : "w-[var(--markdown-measure)] max-w-none",
	);
}
