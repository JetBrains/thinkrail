export function withRestoredDraft(restored: string, current: string): string {
	return [restored, current].filter((part) => part.trim()).join("\n\n");
}

export interface ReturnedText {
	text: string;
	sentAt: number;
}

/** The returned messages a changed draft still holds, each as a paragraph of its own; none once it was sent or cleared. */
export function stillReturned(
	draft: string,
	returned: readonly ReturnedText[],
): readonly ReturnedText[] {
	if (returned.length === 0) return returned;
	const framed = `\n\n${draft}\n\n`;
	return returned.filter(({ text }) => framed.includes(`\n\n${text}\n\n`));
}

/** Puts a message that came back among those already back in the draft, by when each was sent, else on top. */
export function withReturnedText(
	draft: string,
	returned: readonly ReturnedText[],
	added: ReturnedText,
): { draft: string; returned: ReturnedText[] } {
	const framed = `\n\n${draft}\n\n`;
	const older: ReturnedText[] = [];
	const newer: ReturnedText[] = [];
	let searchFrom = 0;
	let splitAt = 0;
	for (const part of returned) {
		const start = framed.indexOf(`\n\n${part.text}\n\n`, searchFrom);
		if (start < 0) continue;
		searchFrom = start + part.text.length;
		if (part.sentAt <= added.sentAt) {
			older.push(part);
			splitAt = searchFrom;
		} else {
			if (newer.length === 0 && older.length === 0) splitAt = start;
			newer.push(part);
		}
	}
	const above = draft.slice(0, splitAt).replace(/\n\n$/, "");
	const below = splitAt === 0 ? draft : draft.slice(splitAt).replace(/^\n\n/, "");
	return {
		draft: [above, added.text, below].filter((part) => part.trim()).join("\n\n"),
		returned: [...older, added, ...newer],
	};
}

export function withoutSentDraft(current: string, sent: string): string {
	if (current === sent) return "";
	const suffix = `\n\n${sent}`;
	return sent.trim() !== "" && current.endsWith(suffix)
		? current.slice(0, current.length - suffix.length)
		: current;
}
