import { expect, mock, test } from "bun:test";
import { withGlobals } from "./fakeGlobals";
import { fontsLoaded, fontsRevision, onFontsChange, watchFont } from "./fonts";

test("onFontsChange observes only the published fonts revision and returns cleanup", () => {
	const root = { dataset: { fonts: "abc" } };
	const observe = mock((_target: unknown, _options: MutationObserverInit) => {});
	const disconnect = mock(() => {});
	const onChange = mock(() => {});
	let notify: (() => void) | undefined;
	class Observer {
		constructor(callback: () => void) {
			notify = callback;
		}
		observe = observe;
		disconnect = disconnect;
	}

	withGlobals({ document: { documentElement: root }, MutationObserver: Observer }, () => {
		const stop = onFontsChange(onChange);
		expect(observe).toHaveBeenCalledWith(root, {
			attributes: true,
			attributeFilter: ["data-fonts"],
		});
		notify?.();
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(fontsRevision()).toBe("abc");
		stop();
		expect(disconnect).toHaveBeenCalledTimes(1);
	});
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

interface FakeFontState {
	fonts: string;
	fontFaces: string;
	family: string;
	size: number;
}

function withFakeFonts(
	run: (state: FakeFontState, change: () => void, loads: (() => void)[]) => Promise<void>,
) {
	const state: FakeFontState = { fonts: "1", fontFaces: "0", family: '"Fira Code"', size: 13 };
	const loads: (() => void)[] = [];
	let notify: (() => void) | undefined;
	const fakeDocument = {
		documentElement: {
			dataset: {
				get fonts() {
					return state.fonts;
				},
				get fontFaces() {
					return state.fontFaces;
				},
			},
		},
		body: { append: () => {} },
		createElement: () => ({
			setAttribute: () => {},
			style: { setProperty: () => {} },
			remove: () => {},
		}),
		fonts: { load: () => new Promise<void>((resolve) => loads.push(resolve)) },
	};
	class Observer {
		constructor(callback: () => void) {
			notify = callback;
		}
		observe() {}
		disconnect() {}
	}
	const getComputedStyle = () => ({
		fontFamily: state.family,
		fontSize: `${state.size}px`,
		fontWeight: "400",
		fontVariantLigatures: "none",
	});
	return withGlobals({ document: fakeDocument, MutationObserver: Observer, getComputedStyle }, () =>
		run(state, () => notify?.(), loads),
	);
}

test("watchFont applies only the latest change, once its faces have loaded", () =>
	withFakeFonts(async (state, change, loads) => {
		const applied: number[] = [];
		const stop = watchFont("tr-code-block", ["family", "size"], (font) => applied.push(font.size));
		state.size = 14;
		change();
		state.size = 15;
		change();
		loads[1]?.();
		loads[0]?.();
		await settle();
		expect(applied).toEqual([15]);
		stop();
	}));

test("watchFont re-applies an unchanged family when the face set changes, and skips a no-op", () =>
	withFakeFonts(async (state, change, loads) => {
		const applied: string[] = [];
		const stop = watchFont("tr-code-block", ["family"], (font) => applied.push(font.family));
		state.fonts = "2";
		change();
		loads[0]?.();
		await settle();
		expect(applied).toEqual([]);
		state.fontFaces = "1";
		change();
		loads[1]?.();
		await settle();
		expect(applied).toEqual(['"Fira Code"']);
		stop();
	}));

test("fontsLoaded waits for the face of the resolved weight, not just the regular one", () => {
	const load = mock((_font: string) => Promise.resolve([]));
	return withGlobals({ document: { fonts: { load } } }, async () => {
		await fontsLoaded({
			family: '"Ubuntu Mono", monospace',
			size: 18,
			weight: 530,
			ligatures: false,
		});
		expect(load).toHaveBeenCalledWith('530 18px "Ubuntu Mono", monospace');
	});
});
