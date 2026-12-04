import {
	isProjectsFolder,
	PROJECTS_FOLDER_PROTOCOL_VERSION,
	SETTLED_REMOVAL_PROTOCOL_VERSION,
	WORKSPACE_SETTLE_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import { useId, useState } from "react";
import {
	SETTINGS_INPUT,
	SETTINGS_ROWS,
	SettingsChoice,
	SettingsPage,
	type SettingsReset,
	SettingsRow,
	useSettingsDraft,
} from "@/settingsKit";
import { useAppStore } from "@/store";
import { saveSettings } from "./saveSettings";
import { useConfigReset } from "./settingDefaults";
import { SETTING, settingProps } from "./settingsCatalog";

type IdleChoice = `${number}` | "never";

interface IdleChoiceSpec {
	id: IdleChoice;
	days: number | null;
	hint?: MessageKey;
	description: MessageKey;
	testId: string;
}

const IDLE_CHOICES: readonly IdleChoiceSpec[] = [
	{ id: "1", days: 1, description: "settings.workspaces.idle.oneDay", testId: "settle-idle-1" },
	{ id: "3", days: 3, description: "settings.workspaces.idle.threeDays", testId: "settle-idle-3" },
	{
		id: "7",
		days: 7,
		hint: "settings.workspaces.idle.defaultHint",
		description: "settings.workspaces.idle.sevenDays",
		testId: "settle-idle-7",
	},
	{
		id: "14",
		days: 14,
		description: "settings.workspaces.idle.fourteenDays",
		testId: "settle-idle-14",
	},
	{
		id: "never",
		days: null,
		description: "settings.workspaces.idle.never",
		testId: "settle-idle-never",
	},
];

function daysLabel(t: Translator, days: number | null): string {
	return days === null
		? t("settings.workspaces.idle.neverLabel")
		: t("settings.workspaces.idle.days", { count: days });
}

export function toChoice(days: number | null): IdleChoice {
	return days === null ? "never" : (String(days) as IdleChoice);
}

const REMOVAL_CHOICES: readonly IdleChoiceSpec[] = [
	{
		id: "never",
		days: null,
		hint: "settings.workspaces.idle.defaultHint",
		description: "settings.workspaces.removal.never",
		testId: "settled-removal-never",
	},
	{
		id: "14",
		days: 14,
		description: "settings.workspaces.removal.twoWeeks",
		testId: "settled-removal-14",
	},
	{
		id: "30",
		days: 30,
		description: "settings.workspaces.removal.month",
		testId: "settled-removal-30",
	},
	{
		id: "90",
		days: 90,
		description: "settings.workspaces.removal.quarter",
		testId: "settled-removal-90",
	},
	{
		id: "365",
		days: 365,
		description: "settings.workspaces.removal.year",
		testId: "settled-removal-365",
	},
];

function choiceDescription(
	choices: readonly IdleChoiceSpec[],
	pending: IdleChoice | null,
	value: IdleChoice,
): MessageKey | null {
	const shown = pending ?? value;
	return choices.find((choice) => choice.id === shown)?.description ?? null;
}

export function idleDescription(pending: IdleChoice | null, value: IdleChoice): MessageKey | null {
	return choiceDescription(IDLE_CHOICES, pending, value);
}

export function removalDescription(
	pending: IdleChoice | null,
	value: IdleChoice,
): MessageKey | null {
	return choiceDescription(REMOVAL_CHOICES, pending, value);
}

export interface ProjectsFolderField {
	value: string;
	reset: SettingsReset;
	onCommit: (next: string) => Promise<boolean>;
}

export interface SettledRemovalField {
	value: number | null;
	reset: SettingsReset;
	onSelect: (choice: IdleChoice) => void;
}

export function WorkspacesSettings() {
	const t = useT();
	const settleIdleDays = useAppStore((s) => s.settleIdleDays);
	const settledRemovalDays = useAppStore((s) => s.settledRemovalDays);
	const projectsFolder = useAppStore((s) => s.projectsFolder);
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const reset = useConfigReset("settleIdleDays", "settings.workspaces.changeFailed");
	const folderReset = useConfigReset(
		"projectsFolder",
		"settings.workspaces.projectsFolder.changeFailed",
	);
	const removalReset = useConfigReset(
		"settledRemovalDays",
		"settings.workspaces.removal.changeFailed",
	);
	const removalSupported =
		protocolVersion !== null && protocolVersion >= SETTLED_REMOVAL_PROTOCOL_VERSION;
	const folderSupported =
		protocolVersion !== null && protocolVersion >= PROJECTS_FOLDER_PROTOCOL_VERSION;

	const select = (choice: IdleChoice) => {
		const next = choice === "never" ? null : Number(choice);
		if (next === settleIdleDays) return;
		void saveSettings({ settleIdleDays: next }, t("settings.workspaces.changeFailed"));
	};

	const selectRemoval = (choice: IdleChoice) => {
		const next = choice === "never" ? null : Number(choice);
		if (next === settledRemovalDays) return;
		void saveSettings({ settledRemovalDays: next }, t("settings.workspaces.removal.changeFailed"));
	};

	return (
		<WorkspacesSettingsView
			settleIdleDays={settleIdleDays}
			supported={protocolVersion !== null && protocolVersion >= WORKSPACE_SETTLE_PROTOCOL_VERSION}
			reset={reset}
			onSelect={select}
			settledRemoval={
				removalSupported
					? { value: settledRemovalDays, reset: removalReset, onSelect: selectRemoval }
					: null
			}
			projectsFolder={
				folderSupported
					? {
							value: projectsFolder,
							reset: folderReset,
							onCommit: (next) =>
								saveSettings(
									{ projectsFolder: next },
									t("settings.workspaces.projectsFolder.changeFailed"),
								),
						}
					: null
			}
		/>
	);
}

function SettledRemovalRow({ value, reset, onSelect }: SettledRemovalField) {
	const t = useT();
	const [pending, setPending] = useState<IdleChoice | null>(null);
	const chosen = toChoice(value);
	const description = removalDescription(pending, chosen);
	const label = (days: number | null) => daysLabel(t, days);
	return (
		<SettingsRow
			{...settingProps(t, SETTING.settledRemoval)}
			description={
				<>
					{description ? t(description) : label(value)}{" "}
					{t("settings.workspaces.removal.description")}
				</>
			}
			reset={reset}
			control={
				<SettingsChoice
					label={t(SETTING.settledRemoval.label)}
					cost="expensive"
					options={REMOVAL_CHOICES.map(({ id, days, hint, testId }) => ({
						id,
						label: label(days),
						...(hint ? { hint: t(hint) } : {}),
						testId,
					}))}
					value={chosen}
					onSelect={onSelect}
					onPendingChange={setPending}
				/>
			}
		/>
	);
}

function ProjectsFolderRow({ value, reset, onCommit }: ProjectsFolderField) {
	const t = useT();
	const errorId = useId();
	const { invalid, dirty, inputProps } = useSettingsDraft({
		saved: value,
		isValid: isProjectsFolder,
		normalize: (draft) => draft.trim(),
		commit: onCommit,
	});
	return (
		<SettingsRow
			{...settingProps(t, SETTING.projectsFolder)}
			reset={reset}
			control={
				<span className="flex flex-col items-end gap-2">
					<input
						type="text"
						spellCheck={false}
						autoComplete="off"
						{...inputProps}
						aria-label={t(SETTING.projectsFolder.label)}
						aria-describedby={invalid ? errorId : undefined}
						data-testid="projects-folder-input"
						data-setting-clean={dirty ? undefined : ""}
						className={cn(SETTINGS_INPUT, "w-240")}
					/>
					{invalid ? (
						<span id={errorId} className="text-feedback-error tr-text-metadata">
							{t("settings.workspaces.projectsFolder.invalid")}
						</span>
					) : null}
				</span>
			}
		/>
	);
}

export function WorkspacesSettingsView({
	settleIdleDays,
	supported,
	reset,
	onSelect,
	settledRemoval,
	projectsFolder,
}: {
	settleIdleDays: number | null;
	supported: boolean;
	reset: SettingsReset;
	onSelect: (choice: IdleChoice) => void;
	settledRemoval: SettledRemovalField | null;
	projectsFolder: ProjectsFolderField | null;
}) {
	const t = useT();
	const [pending, setPending] = useState<IdleChoice | null>(null);
	const value = toChoice(settleIdleDays);
	const description = idleDescription(pending, value);
	const label = (days: number | null) => daysLabel(t, days);

	return (
		<SettingsPage
			title={t("settings.nav.workspaces")}
			description={t("settings.workspaces.description")}
			testId="settings-workspaces"
		>
			<div className={SETTINGS_ROWS}>
				<SettingsRow
					{...settingProps(t, SETTING.settleIdle)}
					description={description ? t(description) : label(settleIdleDays)}
					reset={reset}
					control={
						<SettingsChoice
							label={t(SETTING.settleIdle.label)}
							cost="expensive"
							options={IDLE_CHOICES.map(({ id, days, hint, testId }) => ({
								id,
								label: label(days),
								...(hint ? { hint: t(hint) } : {}),
								testId,
							}))}
							value={value}
							disabled={!supported}
							onSelect={onSelect}
							onPendingChange={setPending}
						/>
					}
				/>
				{settledRemoval ? <SettledRemovalRow {...settledRemoval} /> : null}
				{projectsFolder ? <ProjectsFolderRow {...projectsFolder} /> : null}
			</div>
		</SettingsPage>
	);
}
