import { useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { useClientPreferenceReset } from "../panels/settingDefaults";
import { SETTING, settingProps } from "../panels/settingsCatalog";
import { SettingsGroup, SettingsPage, SettingsRow } from "../settingsKit";
import { useAppStore } from "../store";
import { KeybindingEditor } from "./KeybindingEditor";
import { useKeybindingLabel } from "./keybindingState";

export function KeyboardSettings() {
	const t = useT();
	const openShortcut = useKeybindingLabel("search.open");
	const doubleShift = useAppStore((state) => state.doubleShiftSearch);
	const doubleShiftReset = useClientPreferenceReset("doubleShiftSearch");
	return (
		<SettingsPage
			testId="settings-keyboard"
			title={t("settings.nav.keyboard")}
			description={
				openShortcut
					? t("settings.keyboard.intro", { shortcut: openShortcut })
					: t("settings.keyboard.introUnbound")
			}
		>
			<SettingsGroup key="search" title={t("settings.keyboard.search")} scope="device">
				<SettingsRow
					{...settingProps(t, SETTING.doubleShift)}
					control={
						<Switch
							checked={doubleShift}
							label={t("settings.keyboard.doubleShift")}
							testId="settings-double-shift"
							tabIndex={0}
							onCheckedChange={(checked) => useAppStore.getState().setDoubleShiftSearch(checked)}
						/>
					}
					reset={doubleShiftReset}
				/>
			</SettingsGroup>
			<SettingsGroup
				key="shortcuts"
				title={t("settings.keyboard.shortcuts")}
				description={t("settings.keyboard.editor.intro")}
			>
				<KeybindingEditor />
			</SettingsGroup>
		</SettingsPage>
	);
}
