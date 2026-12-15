import type { ComposerChip } from "@/store";
import { withRestoredDraft } from "./attachments";

export interface ComposerDraft {
	text: string;
	chips: readonly ComposerChip[];
}

function shift(chips: readonly ComposerChip[], offset: number) {
	return chips.map(({ kind, from, to }) => ({ kind, from: from + offset, to: to + offset }));
}

export function editDraft(
	draft: ComposerDraft,
	from: number,
	to: number,
	text: string,
	chips: readonly ComposerChip[] = [],
): ComposerDraft {
	return {
		text: draft.text.slice(0, from) + text + draft.text.slice(to),
		chips: [
			...draft.chips.filter((c) => c.to <= from),
			...shift(chips, from),
			...shift(
				draft.chips.filter((c) => c.from >= to),
				from + text.length - to,
			),
		],
	};
}

export function restoreDraft(restored: ComposerDraft, current: ComposerDraft): ComposerDraft {
	const text = withRestoredDraft(restored.text, current.text);
	if (text === restored.text) return restored;
	if (text === current.text) return current;
	return {
		text,
		chips: [...restored.chips, ...shift(current.chips, text.length - current.text.length)],
	};
}

export function submissionText(
	text: string,
	chips: readonly ComposerChip[],
	commands: readonly { name: string }[],
): string {
	const trimmed = text.trim();
	if (!trimmed) return "";
	if (!trimmed.startsWith("/") || chips.some((c) => c.kind === "paste")) return text;
	const name = trimmed.slice(1).split(/\s/, 1)[0];
	return commands.some((command) => command.name === name) ? trimmed : text;
}

export function activeMention({ text, chips }: ComposerDraft, caret: number) {
	const boundary = chips.findLast((c) => c.from < caret)?.to ?? 0;
	let start = Math.min(caret, text.length);
	while (start > boundary && !/\s/.test(text.charAt(start - 1))) start--;
	return start < caret && start >= boundary && text[start] === "@"
		? { start, query: text.slice(start + 1, caret) }
		: null;
}
