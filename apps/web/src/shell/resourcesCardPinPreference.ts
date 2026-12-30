import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "resources-card-pinned";

export function initResourcesCardPinPersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore.getState().setResourcesCardPinned(readPreference(storage, KEY) === "true");
	return useAppStore.subscribe((state, previous) => {
		if (state.resourcesCardPinned !== previous.resourcesCardPinned)
			writePreference(storage, KEY, String(state.resourcesCardPinned));
	});
}
