import { getStablePreferenceAdapter, type StablePreferenceAdapter } from "../clientPreferences";
import { useAppStore } from "../store";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";

const KEY = "resources-card-edge";

export function initResourcesCardEdgePersistence(
	stablePreferences: StablePreferenceAdapter | null = getStablePreferenceAdapter(),
): () => void {
	const storage = preferenceStorage(stablePreferences);
	useAppStore
		.getState()
		.setResourcesCardEdge(readPreference(storage, KEY) === "bottom" ? "bottom" : "header");
	return useAppStore.subscribe((state, previous) => {
		if (state.resourcesCardEdge !== previous.resourcesCardEdge)
			writePreference(storage, KEY, state.resourcesCardEdge);
	});
}
