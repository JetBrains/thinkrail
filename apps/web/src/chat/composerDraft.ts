import {
	finalizeTemplateSlotSession,
	type TemplateSlot,
	type TemplateSlotSessionState,
} from "@/prompt";
import type { ComposerChip } from "@/store";
import { withRestoredDraft } from "./attachments";
import { draftFences } from "./composerFence";

export interface ComposerDraft {
	text: string;
	chips: readonly ComposerChip[];
}

export function sameDraft(a: ComposerDraft, b: ComposerDraft): boolean {
	return (
		a.text === b.text &&
		a.chips.length === b.chips.length &&
		a.chips.every((chip, index) => {
			const other = b.chips[index];
			return chip.kind === other?.kind && chip.from === other.from && chip.to === other.to;
		})
	);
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
		chips: editChips(draft.chips, from, to, text.length, chips),
	};
}

function editChips(
	chips: readonly ComposerChip[],
	from: number,
	to: number,
	length: number,
	inserted: readonly ComposerChip[],
) {
	return [
		...chips.filter((c) => c.to <= from),
		...shift(inserted, from),
		...shift(
			chips.filter((c) => c.from >= to),
			from + length - to,
		),
	];
}

export function trackTemplateChips(chips: readonly ComposerChip[]) {
	return {
		get chips() {
			return chips;
		},
		free: (at: number) => !chips.some((chip) => chip.from <= at && at < chip.to),
		onEdit(from: number, to: number, source?: TemplateSlot) {
			if (!chips.length) return;
			const copied = source
				? shift(
						chips.filter((c) => c.from >= source.start && c.to <= source.end),
						-source.start,
					)
				: [];
			chips = editChips(chips, from, to, source ? source.end - source.start : 0, copied);
		},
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

export function submissionDraft(
	draft: ComposerDraft,
	commands: readonly { name: string }[],
): ComposerDraft {
	const text = submissionText(draft.text, draft.chips, commands);
	if (text === draft.text) return draft;
	return {
		text,
		chips: text ? shift(draft.chips, draft.text.trimStart().length - draft.text.length) : [],
	};
}

export function finalizeDraft(
	draft: ComposerDraft,
	session: TemplateSlotSessionState | null,
	commands: readonly { name: string }[],
): ComposerDraft {
	const tracked = trackTemplateChips(draft.chips);
	const text = finalizeTemplateSlotSession(draft.text, session, {
		preserveSpacing: true,
		onEdit: tracked.onEdit,
		joinable: tracked.free,
	});
	return submissionDraft({ text, chips: tracked.chips }, commands);
}

export function activeMention(
	draft: ComposerDraft,
	caret: number,
	code: { from: number; to: number } | null = null,
) {
	const { text, chips } = draft;
	const boundary = chips.findLast((c) => c.from < caret)?.to ?? 0;
	let start = Math.min(caret, text.length);
	while (start > boundary && !/\s/.test(text.charAt(start - 1))) start--;
	if (start >= caret || start < boundary || text[start] !== "@") return null;
	if (code && code.from < start && start < code.to) return null;
	if (draftFences(draft).some((fence) => fence.from <= start && start <= fence.to)) return null;
	return { start, query: text.slice(start + 1, caret) };
}
