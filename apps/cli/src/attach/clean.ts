import { replaceControlCharacters } from "@earendil-works/pi-tui";

export const cleanLine = (text: string): string => replaceControlCharacters(text);

export const cleanLines = (text: string): string[] => text.split(/\r?\n/).map(cleanLine);
