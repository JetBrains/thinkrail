import { expect, test } from "bun:test";
import { WORKTREE_DIRECTORY_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { EN } from "@thinkrail/locales";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { configResetPatch, isConfigDefault } from "./settingDefaults";
import { SETTING } from "./settingsCatalog";
import { idleDescription, toChoice, WorkspacesSettingsView } from "./WorkspacesSettings";

const view = (
	settleIdleDays: number | null,
	changed = false,
	projectsFolder: { value: string; changed: boolean } | null = null,
	worktreeDirectory: { value: string; changed: boolean } | null = null,
) =>
	renderToStaticMarkup(
		createElement(WorkspacesSettingsView, {
			settleIdleDays,
			supported: true,
			reset: { changed, onReset: () => {} },
			onSelect: () => {},
			projectsFolder: projectsFolder && {
				value: projectsFolder.value,
				reset: { changed: projectsFolder.changed, onReset: () => {} },
				onCommit: () => Promise.resolve(true),
			},
			worktreeDirectory: worktreeDirectory && {
				value: worktreeDirectory.value,
				reset: { changed: worktreeDirectory.changed, onReset: () => {} },
				onCommit: () => Promise.resolve(true),
				onPick: () => Promise.resolve(null),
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

test("the worktree directory row shows only on a host that knows it, with its path, Browse and Reset", () => {
	expect(view(7)).not.toContain('data-setting-id="worktree-directory"');
	const markup = view(7, false, null, { value: "/srv/worktrees", changed: true });
	expect(markup).toContain('data-setting-id="worktree-directory"');
	const input = markup.match(/<input[^>]*data-testid="worktree-directory-input"[^>]*>/)?.[0] ?? "";
	expect(input).toContain('value="/srv/worktrees"');
	expect(input).toContain(
		`placeholder="${EN["settings.workspaces.worktreeDirectory.placeholder"]}"`,
	);
	expect(input).toContain("data-setting-clean");
	expect(markup).toContain(text("settings.workspaces.worktreeDirectory.label"));
	expect(markup).toMatch(/<button[^>]*tabindex="0"[^>]*data-testid="worktree-directory-browse"/);
	expect(markup).toContain(text("settings.workspaces.worktreeDirectory.browse"));
	expect(markup).toContain('data-testid="settings-reset-worktree-directory"');
	expect(markup).not.toContain(text("settings.workspaces.worktreeDirectory.invalid"));
	const unset = view(7, false, null, { value: "", changed: false });
	expect(unset).not.toContain("settings-reset-worktree-directory");
	expect(unset.match(/<input[^>]*data-testid="worktree-directory-input"[^>]*>/)?.[0]).toContain(
		'value=""',
	);
	expect(isConfigDefault("worktreeDirectory", undefined)).toBe(true);
	expect(isConfigDefault("worktreeDirectory", "/srv/worktrees")).toBe(false);
	expect(configResetPatch("worktreeDirectory")).toEqual({ worktreeDirectory: null });
});

test("the worktree directory row sits after the projects folder and is catalogued behind its protocol", () => {
	const markup = view(7, false, { value: "~/code", changed: false }, { value: "", changed: false });
	expect(markup.indexOf('data-setting-id="projects-folder"')).toBeLessThan(
		markup.indexOf('data-setting-id="worktree-directory"'),
	);
	expect(SETTING.worktreeDirectory.requiresProtocolVersion).toBe(
		WORKTREE_DIRECTORY_PROTOCOL_VERSION,
	);
});
