import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSection } from "@/store";
import { SkillsSettings } from "./SkillsSettings";
import { SETTING } from "./settingsCatalog";

test("the Skills page holds the Skills from other agents switch as its search landing", () => {
	const markup = renderToStaticMarkup(<SkillsSettings />);
	expect(markup).toContain('data-testid="settings-skills"');
	expect(markup).toContain("Skills dialog");
	expect(markup).toContain("Skills from other agents");
	expect(markup).toContain(`data-setting-id="${SETTING.otherAgentSkills.id}"`);
	expect(markup).toContain('data-testid="other-agent-skills-toggle"');
	expect(SETTING.otherAgentSkills.section).toBe(SettingsSection.Skills);
});
