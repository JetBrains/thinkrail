import { STORAGE_PREFIX } from "../constants/branding";
import { type PanelSectionId, useAppStore } from "../store";
import { getTransport } from "../transport";

const SECTION_IDS: readonly PanelSectionId[] = ["chats", "projects"];

function storageKey(): string {
	return `${STORAGE_PREFIX}collapsed-panel-sections:${getTransport().httpBase()}`;
}

export function parseCollapsedSections(raw: string | null): PanelSectionId[] {
	try {
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((id): id is PanelSectionId =>
			SECTION_IDS.includes(id as PanelSectionId),
		);
	} catch {
		return [];
	}
}

function readPersistedSections(): PanelSectionId[] {
	try {
		return parseCollapsedSections(localStorage.getItem(storageKey()));
	} catch {
		return [];
	}
}

function persistSections(collapsed: Record<string, true>): void {
	try {
		localStorage.setItem(storageKey(), JSON.stringify(Object.keys(collapsed)));
	} catch {
		// Best-effort mirror: a storage failure must not break the toggle.
		return;
	}
}

export function initPanelSectionCollapsePersistence(): void {
	useAppStore.getState().hydrateCollapsedPanelSections(readPersistedSections());
	let previous = useAppStore.getState().collapsedPanelSections;
	useAppStore.subscribe((state) => {
		if (state.collapsedPanelSections === previous) return;
		previous = state.collapsedPanelSections;
		persistSections(previous);
	});
}