import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "composer-live-markdown";

export function initComposerLiveMarkdownPersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore.getState().setComposerLiveMarkdown(readPreference(storage, KEY) !== "false");
	return useAppStore.subscribe((state, previous) => {
		if (state.composerLiveMarkdown !== previous.composerLiveMarkdown)
			writePreference(storage, KEY, String(state.composerLiveMarkdown));
	});
}
