import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "composer-view";

export function initComposerViewPersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore.getState().setComposerView(readPreference(storage, KEY) === "raw" ? "raw" : "rich");
	return useAppStore.subscribe((state, previous) => {
		if (state.composerView !== previous.composerView)
			writePreference(storage, KEY, state.composerView);
	});
}
