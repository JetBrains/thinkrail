import { expect, test } from "bun:test";
import { EN } from "@thinkrail/locales";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { configResetPatch, isConfigDefault } from "./settingDefaults";
import {
	idleDescription,
	removalDescription,
	toChoice,
	WorkspacesSettingsView,
} from "./WorkspacesSettings";

const view = (
	settleIdleDays: number | null,
	changed = false,
	projectsFolder: { value: string; changed: boolean } | null = null,
	settledRemoval: { value: number | null; changed: boolean } | null = null,
) =>
	renderToStaticMarkup(
		createElement(WorkspacesSettingsView, {
			settleIdleDays,
			supported: true,
			reset: { changed, onReset: () => {} },
			onSelect: () => {},
			settledRemoval: settledRemoval && {
				value: settledRemoval.value,
				reset: { changed: settledRemoval.changed, onReset: () => {} },
				onSelect: () => {},
			},
			projectsFolder: projectsFolder && {
				value: projectsFolder.value,
				reset: { changed: projectsFolder.changed, onReset: () => {} },
				onCommit: () => Promise.resolve(true),
			},
		}),
	);

const text = (key: keyof typeof EN) => String(EN[key]).replaceAll("'", "&#x27;");

test("a valid non-preset settle window is not displayed as the default preset", () => {
	expect(toChoice(null)).toBe("never");
	expect(toChoice(3)).toBe("3");
	expect(toChoice(30)).toBe("30");
	expect(view(30)).not.toContain('aria-selected="true"');
	expect(view(30)).toContain("30 days");
});

test("the settle window is an expensive choice of option buttons, not radios", () => {
	const markup = view(7);
	expect(markup).toContain('role="listbox"');
	expect(markup).toContain('data-cost="expensive"');
	expect(markup).toContain(`aria-label="${EN["settings.workspaces.title"]}"`);
	expect(markup.match(/role="option"/g)).toHaveLength(5);
	expect(markup).toMatch(/<button[^>]*aria-selected="true"[^>]*data-testid="settle-idle-7"/);
	expect(markup).not.toContain('type="radio"');
	expect(markup).toContain('data-setting-id="settle-idle"');
});

test("the row describes the selected option, and the pending option while it waits for Enter", () => {
	expect(view(7)).toContain(text("settings.workspaces.idle.sevenDays"));
	expect(view(7)).not.toContain(text("settings.workspaces.idle.never"));
	expect(view(null)).toContain(text("settings.workspaces.idle.never"));
	expect(idleDescription(null, "7")).toBe("settings.workspaces.idle.sevenDays");
	expect(idleDescription("14", "7")).toBe("settings.workspaces.idle.fourteenDays");
	expect(idleDescription(null, "30")).toBeNull();
});

test("Reset puts back 7 days, because null means Never", () => {
	expect(configResetPatch("settleIdleDays")).toEqual({ settleIdleDays: 7 });
	expect(isConfigDefault("settleIdleDays", 7)).toBe(true);
	expect(isConfigDefault("settleIdleDays", null)).toBe(false);
	expect(view(14, true)).toContain('data-testid="settings-reset-settle-idle"');
	expect(view(7)).not.toContain("settings-reset-settle-idle");
});

test("the projects folder row shows only on a host that knows it, with its saved path and Reset", () => {
	expect(view(7)).not.toContain('data-setting-id="projects-folder"');
	const markup = view(7, false, { value: "~/code", changed: true });
	expect(markup).toContain('data-setting-id="projects-folder"');
	const input = markup.match(/<input[^>]*data-testid="projects-folder-input"[^>]*>/)?.[0] ?? "";
	expect(input).toContain('value="~/code"');
	expect(markup).toContain(text("settings.workspaces.projectsFolder.label"));
	expect(markup).toContain('data-testid="settings-reset-projects-folder"');
	expect(view(7, false, { value: "~/thinkrail", changed: false })).not.toContain(
		"settings-reset-projects-folder",
	);
	expect(configResetPatch("projectsFolder")).toEqual({ projectsFolder: "~/thinkrail" });
});

test("the removal suggestion row shows only on a host that knows it: Never by default, up to a year, with Reset", () => {
	expect(view(7)).not.toContain('data-setting-id="settled-removal"');
	const never = view(7, false, null, { value: null, changed: false });
	expect(never).toContain('data-setting-id="settled-removal"');
	expect(never).toMatch(/<button[^>]*aria-selected="true"[^>]*data-testid="settled-removal-never"/);
	expect(never).toContain(text("settings.workspaces.removal.never"));
	expect(never).toContain(text("settings.workspaces.removal.description"));
	expect(never).not.toContain("settings-reset-settled-removal");
	expect(never.match(/data-testid="settled-removal-/g)).toHaveLength(5);
	expect(never).toMatch(/<button[^>]*data-testid="settled-removal-365"/);
	expect(never).toContain("365 days");
	const month = view(7, false, null, { value: 30, changed: true });
	expect(month).toMatch(/<button[^>]*aria-selected="true"[^>]*data-testid="settled-removal-30"/);
	expect(month).toContain('data-testid="settings-reset-settled-removal"');
	expect(removalDescription(null, "30")).toBe("settings.workspaces.removal.month");
	expect(removalDescription("90", "30")).toBe("settings.workspaces.removal.quarter");
	expect(removalDescription(null, "365")).toBe("settings.workspaces.removal.year");
	expect(configResetPatch("settledRemovalDays")).toEqual({ settledRemovalDays: null });
	expect(isConfigDefault("settledRemovalDays", null)).toBe(true);
});
