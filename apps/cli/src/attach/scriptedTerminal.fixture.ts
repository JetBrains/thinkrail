import { stripTerminalSequences, type Terminal } from "@earendil-works/pi-tui";

export const ENTER = "\r";
export const UP = "\x1b[A";
export const DOWN = "\x1b[B";
export const ESC = "\x1b";
export const CTRL_C = "\x03";

/** A terminal the test types into and reads the drawn text of. */
export class ScriptedTerminal implements Terminal {
	written = "";
	#input: ((data: string) => void) | undefined;

	start(onInput: (data: string) => void): void {
		this.#input = onInput;
	}
	stop(): void {}
	async drainInput(): Promise<void> {}
	write(data: string): void {
		this.written += data;
	}
	get columns(): number {
		return 100;
	}
	get rows(): number {
		return 40;
	}
	get kittyProtocolActive(): boolean {
		return false;
	}
	moveBy(): void {}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void {}
	setTitle(): void {}
	setProgress(): void {}
	setProgramStatus(): void {}

	/** The text drawn since `mark`, without escape sequences. */
	text(mark = 0): string {
		return stripTerminalSequences(this.written.slice(mark));
	}
	press(...keys: string[]): void {
		for (const key of keys) this.#input?.(key);
	}
	type(text: string): void {
		this.press(...text, "\r");
	}
}
