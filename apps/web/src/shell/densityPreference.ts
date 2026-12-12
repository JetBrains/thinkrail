import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { CLIENT_PREFERENCE_DEFAULTS, type Density, isDensity, useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "density";

export function parseDensity(raw: string | null): Density {
	const value = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
	return isDensity(value) ? value : CLIENT_PREFERENCE_DEFAULTS.density;
}

type DensityRoot = Pick<HTMLElement, "dataset">;

export function applyDensity(density: Density, root: DensityRoot = document.documentElement): void {
	if (density === CLIENT_PREFERENCE_DEFAULTS.density) delete root.dataset.density;
	else root.dataset.density = String(density);
}

export function initDensityPersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
	root: DensityRoot = document.documentElement,
): () => void {
	const storage = preferenceStorage(stablePreferences);
	const initial = parseDensity(readPreference(storage, KEY));
	useAppStore.getState().setDensity(initial);
	applyDensity(initial, root);
	return useAppStore.subscribe((state, previous) => {
		if (state.density === previous.density) return;
		writePreference(storage, KEY, String(state.density));
		applyDensity(state.density, root);
	});
}
