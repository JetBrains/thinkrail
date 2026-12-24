import { replaceControlCharacters } from "@earendil-works/pi-tui";

/** Host text is untrusted: every piece of it goes through here before the terminal, so no control character does. */
export const cleanLine = (text: string): string => replaceControlCharacters(text);

/** `cleanLine` for text whose line breaks stay. */
export const cleanLines = (text: string): string[] => text.split(/\r?\n/).map(cleanLine);
