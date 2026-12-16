import type { KatexOptions } from "katex";

export interface ComposerMathRenderer {
	valid(tex: string, display: boolean): boolean;
	render(tex: string, display: boolean, into: HTMLElement): void;
}

export interface ComposerMathDeps {
	renderer(): ComposerMathRenderer | null;
	load(): void;
	subscribe(listener: () => void): () => void;
}

const OPTIONS: KatexOptions = {
	output: "mathml",
	throwOnError: true,
	trust: false,
	strict: "ignore",
	maxSize: 20,
	maxExpand: 1000,
};

let renderer: ComposerMathRenderer | null = null;
let loading = false;
const listeners = new Set<() => void>();

function load(): void {
	if (loading) return;
	loading = true;
	import("katex")
		.then(({ default: katex }) => {
			renderer = {
				valid(tex, display) {
					try {
						katex.renderToString(tex, { ...OPTIONS, displayMode: display });
						return true;
					} catch {
						return false;
					}
				},
				render(tex, display, into) {
					katex.render(tex, into, { ...OPTIONS, displayMode: display });
				},
			};
			for (const listener of listeners) listener();
		})
		.catch(() => {});
}

export const composerMath: ComposerMathDeps = {
	renderer: () => renderer,
	load,
	subscribe(listener) {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
};
