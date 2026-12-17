import { afterEach, expect, test } from "bun:test";
import type { StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { applyDensity, initDensityPersistence, parseDensity } from "./densityPreference";

function memoryAdapter(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const adapter: StablePreferenceAdapter = {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
		removeItem: (key) => {
			values.delete(key);
		},
	};
	return { adapter, values };
}

function fakeRoot(density?: string) {
	const dataset: DOMStringMap = density === undefined ? {} : { density };
	return { dataset };
}

let stop: (() => void) | null = null;

afterEach(() => {
	stop?.();
	stop = null;
	useAppStore.getState().setDensity(0);
});

test("only the five stops parse; anything else reads as the default", () => {
	expect([-2, -1, 0, 1, 2].map((value) => parseDensity(String(value)))).toEqual([-2, -1, 0, 1, 2]);
	for (const raw of [null, "", " ", "3", "-3", "1.5", "compact", "NaN"]) {
		expect(parseDensity(raw)).toBe(0);
	}
});

test("the default stop leaves no attribute; any other stop names itself on the root", () => {
	const root = fakeRoot("2");
	applyDensity(0, root);
	expect(root.dataset.density).toBeUndefined();
	applyDensity(-2, root);
	expect(root.dataset.density).toBe("-2");
	applyDensity(1, root);
	expect(root.dataset.density).toBe("1");
});

test("a stored stop hydrates the store and the root before anything renders", () => {
	const { adapter } = memoryAdapter({ density: "-1" });
	const root = fakeRoot();
	stop = initDensityPersistence(adapter, root);
	expect(useAppStore.getState().density).toBe(-1);
	expect(root.dataset.density).toBe("-1");
});

test("a change is written back and applied; resetting removes the attribute", () => {
	const { adapter, values } = memoryAdapter();
	const root = fakeRoot();
	stop = initDensityPersistence(adapter, root);
	expect(root.dataset.density).toBeUndefined();
	useAppStore.getState().setDensity(2);
	expect(values.get("density")).toBe("2");
	expect(root.dataset.density).toBe("2");
	useAppStore.getState().setDensity(0);
	expect(values.get("density")).toBe("0");
	expect(root.dataset.density).toBeUndefined();
});
