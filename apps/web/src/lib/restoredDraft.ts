/** Text given back to a composer goes above the draft that is already there. */
export function withRestoredDraft(restored: string, current: string): string {
	return [restored, current].filter((part) => part.trim()).join("\n\n");
}
