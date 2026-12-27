import { useT } from "@thinkrail/locales/react";
import { useWebExtensions } from "../extensions";
import type { SettingsSearchEntry } from "../panels/settingsSearch";
import { keybindingAreas, shortcutSearchEntries } from "./keybindingAreas";
import { areaTitle, entryTitle, useKeybindingList } from "./keybindingState";

export function useShortcutSearchEntries(desktop: boolean): SettingsSearchEntry[] {
	const t = useT();
	const list = useKeybindingList(desktop);
	return shortcutSearchEntries(
		keybindingAreas(
			list,
			useWebExtensions().map(({ name }) => name),
		),
		{
			title: (entry) => entryTitle(t, entry),
			area: (area) => areaTitle(t, area),
			unbound: t("settings.keyboard.editor.unbound"),
		},
	);
}
