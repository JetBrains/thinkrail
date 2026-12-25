export function withRestoredDraft(restored: string, current: string): string {
	return [restored, current].filter((part) => part.trim()).join("\n\n");
}

export function withoutSentDraft(current: string, sent: string): string {
	if (current === sent) return "";
	const suffix = `\n\n${sent}`;
	return sent.trim() !== "" && current.endsWith(suffix)
		? current.slice(0, current.length - suffix.length)
		: current;
}
