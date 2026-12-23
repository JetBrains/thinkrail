import type { FocusEvent } from "react";

const outside = new WeakSet<Event>();

/**
 * Marks a focus event of a control beside the island, or of its portaled popover, so the composer does
 * not count it as its own. The event still bubbles: the shell's focus recovery listens on the document.
 */
export const markOutsideComposer = (event: FocusEvent) => {
	outside.add(event.nativeEvent);
};

export const isOutsideComposer = (event: FocusEvent) => outside.has(event.nativeEvent);
