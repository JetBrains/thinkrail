import { useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { SETTINGS_ROWS, SettingsPage, SettingsRow } from "@/settingsKit";
import { useAppStore } from "@/store";
import { saveSettings } from "./saveSettings";
import { SETTING, settingProps } from "./settingsCatalog";

/** The Skills section: app-wide skill defaults. A project's own choices live in a chat's Skills dialog. */
export function SkillsSettings() {
	const t = useT();
	const otherAgentSkills = useAppStore((state) => state.otherAgentSkills);
	return (
		<SettingsPage
			testId="settings-skills"
			title={t("settings.nav.skills")}
			description={t("settings.skills.description")}
		>
			<div data-testid="settings-other-agent-skills" className={SETTINGS_ROWS}>
				<SettingsRow
					{...settingProps(t, SETTING.otherAgentSkills)}
					control={
						<Switch
							checked={otherAgentSkills}
							label={t("settings.extensions.otherAgentSkills")}
							testId="other-agent-skills-toggle"
							tabIndex={0}
							onCheckedChange={(enabled) =>
								void saveSettings(
									{ otherAgentSkills: enabled },
									t("settings.extensions.otherAgentSkillsFailed"),
								)
							}
						/>
					}
				/>
			</div>
		</SettingsPage>
	);
}
