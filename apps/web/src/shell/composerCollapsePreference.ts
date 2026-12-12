import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "composer-collapse";

export function initComposerCollapsePersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore.getState().setComposerCollapse(readPreference(storage, KEY) !== "false");
	return useAppStore.subscribe((state, previous) => {
		if (state.composerCollapse !== previous.composerCollapse)
			writePreference(storage, KEY, String(state.composerCollapse));
	});
}
