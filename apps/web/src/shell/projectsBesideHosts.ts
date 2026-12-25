import { useCallback, useLayoutEffect, useState } from "react";
import { getStablePreferenceAdapter } from "../clientPreferences";
import { selectOnboardingActive, useAppStore } from "../store";
import { showProjectsSide } from "./layoutState";
import { preferenceStorage, readPreference, writePreference } from "./preferenceStorage";
import type { CollapsibleRegion } from "./useCollapsibleRegion";

/** Applies the Hosts column's coming or going once per change, remembered across pages under `preference`. */
function useHostsColumnChange(
	preference: string,
	ready: boolean,
	showProjects: (visible: boolean) => void,
): void {
	const [storage] = useState(() => preferenceStorage(getStablePreferenceAdapter()));
	const column = useAppStore((state) => state.desktopHosts?.column);
	useLayoutEffect(() => {
		if (column === undefined || !ready) return;
		if ((readPreference(storage, preference) === "true") === column) return;
		writePreference(storage, preference, String(column));
		showProjects(!column);
	}, [column, ready, showProjects, preference, storage]);
}

/** Closes Projects when the desktop's Hosts column appears beside this page and opens it when the column goes. */
export function useProjectsBesideHosts({ panelRef }: Pick<CollapsibleRegion, "panelRef">): void {
	const layoutReady = useAppStore((state) => state.layoutStateReady);
	const homeShown = useAppStore(
		(state) => state.activeWorkspaceId === null && !selectOnboardingActive(state),
	);
	const showOnHome = useCallback(
		(visible: boolean) => {
			if (visible) panelRef.current?.expand();
			else panelRef.current?.collapse();
		},
		[panelRef],
	);
	useHostsColumnChange("projects-beside-hosts", layoutReady, showProjectsSide);
	useHostsColumnChange("home-projects-beside-hosts", homeShown, showOnHome);
}
