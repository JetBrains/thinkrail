export type StablePreferenceAdapter = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STABLE_PREFERENCES_GLOBAL = "__THINKRAIL_STABLE_PREFERENCES__";

export function asStablePreferenceAdapter(value: unknown): StablePreferenceAdapter | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? typeof Reflect.get(value, "getItem") === "function" &&
			typeof Reflect.get(value, "setItem") === "function" &&
			typeof Reflect.get(value, "removeItem") === "function"
			? (value as StablePreferenceAdapter)
			: null
		: null;
}

export function getStablePreferenceAdapter(): StablePreferenceAdapter | null {
	return asStablePreferenceAdapter(Reflect.get(globalThis, STABLE_PREFERENCES_GLOBAL));
}

export function firstPaintPreferenceStorage(): StablePreferenceAdapter | null {
	return (
		getStablePreferenceAdapter() ??
		asStablePreferenceAdapter(Reflect.get(globalThis, "localStorage"))
	);
}
