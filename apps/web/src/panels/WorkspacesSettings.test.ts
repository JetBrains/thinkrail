import { afterEach, expect, spyOn, test } from "bun:test";
import {
	type AppConfigUpdate,
	DEFAULT_CONFIG,
	SETTLED_REMOVAL_PROTOCOL_VERSION,
	WORKTREE_DIRECTORY_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { EN } from "@thinkrail/locales";
import { act, type ComponentProps, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsNumberField, SettingsRow } from "@/settingsKit";
import { useAppStore } from "@/store";
import * as transport from "@/transport";
import { findProps, headlessReact } from "../settingsKit/settingsFakeDom.test";
import { configResetPatch, isConfigDefault } from "./settingDefaults";
import { SETTING } from "./settingsCatalog";
import {
	idleDescription,
	type SettledRemovalField,
	SettledRemovalRow,
	toChoice,
	WorkspacesSettings,
	WorkspacesSettingsView,
} from "./WorkspacesSettings";

const react = headlessReact();
const savedClient = { ...useAppStore.getState() };
let restoreTransport = () => {};

afterEach(async () => {
	restoreTransport();
	await act(async () => useAppStore.setState(savedClient, true));
});

const view = (
	settleIdleDays: number | null,
	changed = false,
	projectsFolder: { value: string; changed: boolean } | null = null,
	worktreeDirectory: { value: string; changed: boolean } | null = null,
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
				onCommit: () => Promise.resolve(true),
				onClear: () => Promise.resolve(true),
			},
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

const removalInput = (html: string) =>
	html.match(/<input[^>]*data-testid="settled-removal-input"[^>]*>/)?.[0] ?? "";

test("the removal suggestion is a days field on a host that knows it: empty reads Never, a number shows its unit and Reset", () => {
	expect(view(7)).not.toContain('data-setting-id="settled-removal"');
	const never = view(7, false, null, null, { value: null, changed: false });
	expect(never).toContain('data-setting-id="settled-removal"');
	expect(never).toContain(text("settings.workspaces.removal.title"));
	expect(never).toContain(text("settings.workspaces.removal.description"));
	expect(never).not.toContain('data-testid="settled-removal-never"');
	const empty = removalInput(never);
	expect(empty).toContain('value=""');
	expect(empty).toContain('placeholder="Never"');
	expect(empty).toContain(`aria-label="${EN["settings.workspaces.removal.daysInput"]}"`);
	expect(never).not.toContain(">days<");
	expect(never).not.toContain("settings-reset-settled-removal");
	const month = view(7, false, null, null, { value: 30, changed: true });
	expect(removalInput(month)).toContain('value="30"');
	expect(month).toContain(">days<");
	expect(month).toContain('data-testid="settings-reset-settled-removal"');
	expect(view(7, false, null, null, { value: 1, changed: true })).toContain(">day<");
});

test("the days field spans the contract's 1–365 and clears through the row's onClear", async () => {
	const field: SettledRemovalField = {
		value: null,
		reset: { changed: false, onReset: () => {} },
		onCommit: () => Promise.resolve(true),
		onClear: () => Promise.resolve(true),
	};
	let rendered: ReactNode = null;
	function Probe() {
		rendered = SettledRemovalRow(field);
		return null;
	}
	await react.mount()(createElement(Probe));
	const control = findProps<ComponentProps<typeof SettingsRow>>(
		rendered,
		(props) => "control" in props,
	)?.control;
	if (!isValidElement<ComponentProps<typeof SettingsNumberField>>(control)) {
		throw new Error("no field");
	}
	expect(control.props).toMatchObject({ value: null, min: 1, max: 365, placeholder: "Never" });
	expect(control.props.onCommit).toBe(field.onCommit);
	expect(control.props.onClear).toBe(field.onClear);
});

test("a number saves its days, and clearing the field or Reset saves null (Never)", async () => {
	const sent: AppConfigUpdate[] = [];
	const request = (_method: string, params: { config: AppConfigUpdate }) => {
		sent.push(params.config);
		return Promise.resolve(DEFAULT_CONFIG);
	};
	const spy = spyOn(transport, "getTransport").mockReturnValue({ request } as never);
	restoreTransport = () => spy.mockRestore();
	const mount = async (patch: Partial<ReturnType<typeof useAppStore.getState>>) => {
		await act(async () => useAppStore.setState(patch));
		let rendered: ReactNode = null;
		function Probe() {
			rendered = WorkspacesSettings();
			return null;
		}
		await react.mount()(createElement(Probe));
		return findProps<ComponentProps<typeof WorkspacesSettingsView>>(
			rendered,
			(props) => "settledRemoval" in props,
		)?.settledRemoval;
	};

	expect(await mount({ protocolVersion: SETTLED_REMOVAL_PROTOCOL_VERSION - 1 })).toBeNull();
	const never = await mount({
		protocolVersion: SETTLED_REMOVAL_PROTOCOL_VERSION,
		settledRemovalDays: null,
	});
	if (!never) throw new Error("no removal row");
	expect(never.value).toBeNull();
	expect(never.reset.changed).toBe(false);
	await never.onCommit(365);
	await never.onClear();

	const year = await mount({ settledRemovalDays: 365 });
	if (!year) throw new Error("no removal row");
	expect(year.value).toBe(365);
	expect(year.reset.changed).toBe(true);
	year.reset.onReset();
	await Promise.resolve();
	expect(sent).toEqual([
		{ settledRemovalDays: 365 },
		{ settledRemovalDays: null },
		{ settledRemovalDays: null },
	]);
	expect(configResetPatch("settledRemovalDays")).toEqual({ settledRemovalDays: null });
	expect(isConfigDefault("settledRemovalDays", null)).toBe(true);
});
