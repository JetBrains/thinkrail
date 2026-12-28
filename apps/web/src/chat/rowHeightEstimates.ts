import { readSubagentPlan } from "@thinkrail/contracts";
import { parseToolResultContent } from "@thinkrail/extension-api/web";
import { type ChatRow, LARGE_USER_MESSAGE } from "./rows";
import {
	currentToolRegistry,
	getToolChrome,
	isInteractiveTool,
	resolveProminence,
	type ToolRegistry,
} from "./toolRegistry";

const MAX_ESTIMATED_HEIGHT = 20_000;
const MIN_ESTIMATED_HEIGHT = 20;
const PROSE_COLUMNS = 72;
const PROSE_LINE_HEIGHT = 20;
const CODE_LINE_HEIGHT = 20;
const BLOCK_GAP = 8;
const ROW_PADDING = 8;
export const DEFAULT_ACTIVITY_ROW_HEIGHT = 20;
const TOOL_IMAGE_PREVIEW_HEIGHT = 248;
const RESULT_OPEN_BUTTON_HEIGHT = 20;
const PLAN_CARD_HEIGHT = 96;

export type RowHeightEstimateCache = Map<string, number>;

export function readRoleLength(
	name: string,
	fallback: number,
	root: Element | null = typeof document === "undefined" ? null : document.documentElement,
): number {
	if (!root) return fallback;
	const length = Number.parseFloat(getComputedStyle(root).getPropertyValue(name));
	return Number.isFinite(length) && length > 0 ? length : fallback;
}

export function readActivityRowHeight(root?: Element | null): number {
	return readRoleLength("--activity-row-height", DEFAULT_ACTIVITY_ROW_HEIGHT, root);
}

function clampHeight(height: number): number {
	if (!Number.isFinite(height)) return MAX_ESTIMATED_HEIGHT;
	return Math.min(MAX_ESTIMATED_HEIGHT, Math.max(MIN_ESTIMATED_HEIGHT, Math.ceil(height)));
}

function wrappedLines(text: string, columns = PROSE_COLUMNS): number {
	return Math.max(1, Math.ceil(text.length / columns));
}

function fenceStart(line: string): { marker: "`" | "~"; length: number } | null {
	const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
	const fence = match?.[1];
	if (!fence) return null;
	const marker = fence[0];
	if (marker !== "`" && marker !== "~") return null;
	return { marker, length: fence.length };
}

function fenceEnd(line: string, marker: "`" | "~", length: number): boolean {
	const expression = marker === "`" ? /^\s{0,3}(`{3,})\s*$/ : /^\s{0,3}(~{3,})\s*$/;
	return (expression.exec(line)?.[1]?.length ?? 0) >= length;
}

export function estimateMarkdownHeight(text: string): number {
	let height = 8;
	let blankRun = false;
	let fence: { marker: "`" | "~"; length: number } | null = null;
	let codeLines = 0;

	const finishCodeBlock = () => {
		height += Math.max(1, codeLines) * CODE_LINE_HEIGHT + 20;
		codeLines = 0;
	};

	for (const line of text.split(/\r?\n/)) {
		if (fence) {
			if (fenceEnd(line, fence.marker, fence.length)) {
				finishCodeBlock();
				fence = null;
			} else {
				codeLines += 1;
			}
			if (height >= MAX_ESTIMATED_HEIGHT) return MAX_ESTIMATED_HEIGHT;
			continue;
		}

		const openingFence = fenceStart(line);
		if (openingFence) {
			fence = openingFence;
			blankRun = false;
			continue;
		}

		if (line.trim().length === 0) {
			if (!blankRun) height += BLOCK_GAP;
			blankRun = true;
		} else {
			height += wrappedLines(line) * PROSE_LINE_HEIGHT;
			blankRun = false;
		}
		if (height >= MAX_ESTIMATED_HEIGHT) return MAX_ESTIMATED_HEIGHT;
	}

	if (fence) finishCodeBlock();
	return clampHeight(height);
}

function userText(row: Extract<ChatRow, { kind: "user" }>): string {
	if (typeof row.message.content === "string") return row.message.content;
	return row.message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function userAttachmentCount(row: Extract<ChatRow, { kind: "user" }>): number {
	return typeof row.message.content === "string"
		? 0
		: row.message.content.filter((block) => block.type === "image").length;
}

function collectStrings(value: unknown, result: string[], seen: Set<unknown>): void {
	if (typeof value === "string") {
		result.push(value);
		return;
	}
	if (!value || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, result, seen);
		return;
	}
	for (const key of Object.keys(value).sort()) {
		collectStrings((value as Record<string, unknown>)[key], result, seen);
	}
}

function estimateToolPayload(row: Extract<ChatRow, { kind: "tool" }>, baseHeight: number): number {
	const strings: string[] = [];
	const seen = new Set<unknown>();
	collectStrings(row.args, strings, seen);
	collectStrings(row.tool?.raw, strings, seen);
	const images =
		row.tool?.status === "running" ? 0 : parseToolResultContent(row.tool?.raw).images.length;
	let height = baseHeight + images * TOOL_IMAGE_PREVIEW_HEIGHT;
	for (const text of strings) {
		height += estimateMarkdownHeight(text);
		if (height >= MAX_ESTIMATED_HEIGHT) return MAX_ESTIMATED_HEIGHT;
	}
	return clampHeight(height);
}

function estimateToolHeight(
	row: Extract<ChatRow, { kind: "tool" }>,
	registry: ToolRegistry,
	activityRow: number,
): number {
	const header =
		getToolChrome(row.toolName, registry) === "card"
			? activityRow - DEFAULT_ACTIVITY_ROW_HEIGHT
			: 0;
	if (isInteractiveTool(row.toolName, registry)) return estimateToolPayload(row, 120 + header);
	const status = row.tool?.status ?? (row.dead ? "error" : "running");
	const expanded =
		status === "error" ||
		(status === "done" && resolveProminence(row.toolName, registry).defaultExpanded);
	return expanded ? estimateToolPayload(row, 64 + header) : 48 + header;
}

export function estimateChatRowHeight(
	row: ChatRow,
	registry: ToolRegistry = currentToolRegistry(),
	activityRow: number = DEFAULT_ACTIVITY_ROW_HEIGHT,
): number {
	switch (row.kind) {
		case "markdown":
			return estimateMarkdownHeight(row.text);
		case "user": {
			const text = userText(row);
			const attachments = userAttachmentCount(row) * 28;
			// Large messages rest collapsed; estimate that size, not full height (see chat/SPEC.md).
			if (text.length > LARGE_USER_MESSAGE) {
				return clampHeight(24 + 3 * PROSE_LINE_HEIGHT + 24 + attachments);
			}
			return clampHeight(24 + wrappedLines(text, 62) * PROSE_LINE_HEIGHT + attachments);
		}
		case "system":
			return clampHeight(20 + (wrappedLines(row.text) + (row.label ? 1 : 0)) * PROSE_LINE_HEIGHT);
		case "error":
			return clampHeight(28 + wrappedLines(row.text) * PROSE_LINE_HEIGHT);
		case "backgroundCommandCompletion":
			return Math.max(activityRow, RESULT_OPEN_BUTTON_HEIGHT) + ROW_PADDING;
		case "subagentCompletion":
			return (
				Math.max(activityRow, RESULT_OPEN_BUTTON_HEIGHT) +
				ROW_PADDING +
				(readSubagentPlan(row.details) ? PLAN_CARD_HEIGHT : 0)
			);
		case "userAgentRun":
			return clampHeight(
				64 +
					Math.min(wrappedLines(row.details.task), 6) * PROSE_LINE_HEIGHT +
					activityRow +
					(row.completion ? PLAN_CARD_HEIGHT : 0),
			);
		case "planDecision":
		case "batchResult":
			return 40;
		case "reviewFix":
			return clampHeight(
				40 +
					(row.details.note ? wrappedLines(row.details.note) * PROSE_LINE_HEIGHT : 0) +
					row.details.comments.length * 28,
			);
		case "continuationRequest":
			return 72;
		case "handoff":
			return clampHeight(56 + wrappedLines(row.details.summary) * PROSE_LINE_HEIGHT);
		case "peerTask":
			return clampHeight(56 + wrappedLines(row.details.task) * PROSE_LINE_HEIGHT);
		case "peerReport":
			return 40;
		case "tool":
			return estimateToolHeight(row, registry, activityRow);
		case "activity":
			return activityRow + ROW_PADDING;
		case "compaction":
			return 48;
		case "retry":
			return 40;
		case "divider":
			return 32;
	}
}

export function estimateChatRowHeights(
	rows: readonly ChatRow[],
	cache: RowHeightEstimateCache,
	registry: ToolRegistry = currentToolRegistry(),
	activityRow: number = DEFAULT_ACTIVITY_ROW_HEIGHT,
): number[] {
	const activeIds = new Set<string>();
	const heights = rows.map((row) => {
		activeIds.add(row.id);
		const cached = cache.get(row.id);
		if (cached !== undefined) return cached;
		const height = estimateChatRowHeight(row, registry, activityRow);
		cache.set(row.id, height);
		return height;
	});
	for (const id of cache.keys()) {
		if (!activeIds.has(id)) cache.delete(id);
	}
	return heights;
}
