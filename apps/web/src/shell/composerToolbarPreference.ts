import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "composer-toolbar";

export function initComposerToolbarPersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore.getState().setComposerToolbar(readPreference(storage, KEY) !== "false");
	return useAppStore.subscribe((state, previous) => {
		if (state.composerToolbar !== previous.composerToolbar)
			writePreference(storage, KEY, String(state.composerToolbar));
	});
}
