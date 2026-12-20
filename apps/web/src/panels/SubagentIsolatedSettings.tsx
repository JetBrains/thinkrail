import { RiSearchEyeLine as Detect } from "@remixicon/react";
import {
	ISOLATED_COPY_PATHS,
	normalizeIsolatedCopyPaths,
	type Project,
	SETUP_COMMAND_MAX_LENGTH,
	SUBAGENT_ISOLATED_MAX,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Input } from "@thinkrail/ui/input";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { Switch } from "@thinkrail/ui/switch";
import { Textarea } from "@thinkrail/ui/textarea";
import { useState } from "react";
import { SettingsNumberField, type SettingsReset, SettingsRow } from "@/settingsKit";
import { SETTING, settingProps } from "./settingsCatalog";

type Commit = undefined | Promise<boolean>;

export function SubagentIsolatedRows({
	max,
	agentApply,
	resets = {},
	onChange,
}: {
	max: number;
	agentApply: boolean;
	resets?: { max?: SettingsReset | undefined; agentApply?: SettingsReset | undefined };
	onChange: (
		patch: Partial<{ subagentIsolatedMax: number; subagentIsolatedAgentApply: boolean }>,
	) => Commit;
}) {
	const t = useT();
	return (
		<>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsIsolatedMax)}
				reset={resets.max}
				control={
					<SettingsNumberField
						label={t("settings.subagents.isolatedMaxLabel")}
						value={max}
						min={SUBAGENT_ISOLATED_MAX.min}
						max={SUBAGENT_ISOLATED_MAX.max}
						testId="subagents-isolated-max-input"
						onCommit={(subagentIsolatedMax) => onChange({ subagentIsolatedMax })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsAgentApply)}
				reset={resets.agentApply}
				control={
					<Switch
						checked={agentApply}
						label={t("settings.subagents.agentApplyLabel")}
						testId="subagents-agent-apply-toggle"
						tabIndex={0}
						onCheckedChange={(subagentIsolatedAgentApply) => {
							void onChange({ subagentIsolatedAgentApply });
						}}
					/>
				}
			/>
		</>
	);
}

function lines(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

export function SubagentIsolatedProjectRows({
	project,
	onCopyPathsChange,
	onSetupCommandChange,
}: {
	project: Pick<Project, "id" | "name" | "isolatedCopyPaths" | "setupCommand">;
	onCopyPathsChange: (paths: string[] | null) => void;
	onSetupCommandChange: (command: string | null) => void;
}) {
	const t = useT();
	const saved = project.isolatedCopyPaths ?? [];
	const savedText = saved.join("\n");
	const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
	const text = draft && draft.base === savedText ? draft.text : savedText;
	const next = lines(text);
	const dirty = next.join("\n") !== savedText;
	const invalid = normalizeIsolatedCopyPaths(next) === null;
	const save = () => {
		if (!dirty || invalid) return;
		onCopyPathsChange(next);
		setDraft(null);
	};
	const savedCommand = project.setupCommand ?? "";
	const [command, setCommand] = useState<{ base: string; text: string } | null>(null);
	const commandText = command && command.base === savedCommand ? command.text : savedCommand;
	const commitCommand = () => {
		const trimmed = commandText.trim();
		if (trimmed === savedCommand || trimmed.length > SETUP_COMMAND_MAX_LENGTH) return;
		onSetupCommandChange(trimmed);
		setCommand(null);
	};
	return (
		<>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsCopyPaths)}
				testId="subagents-copy-paths-row"
				layout="stacked"
				description={
					<>
						<span className="block">{t("settings.subagents.copyPathsDescription")}</span>
						{project.isolatedCopyPaths === undefined ? (
							<span className="mt-4 block text-text-subtle" data-testid="subagents-copy-paths-none">
								{t("settings.subagents.copyPathsNone")}
							</span>
						) : null}
					</>
				}
				control={
					<div className="flex w-full flex-col gap-8">
						<Textarea
							aria-label={t("settings.subagents.copyPathsLabel", { name: project.name })}
							data-testid="subagents-copy-paths-input"
							rows={Math.min(Math.max(next.length + 1, 3), 8)}
							placeholder={t("settings.subagents.copyPathsPlaceholder")}
							value={text}
							maxLength={ISOLATED_COPY_PATHS.maxCount * (ISOLATED_COPY_PATHS.maxLength + 1)}
							aria-invalid={invalid || undefined}
							className="tr-code-text-small"
							onChange={(event) => setDraft({ base: savedText, text: event.target.value })}
							onBlur={save}
						/>
						<div className="flex flex-wrap items-center gap-8">
							<Button
								variant="outline"
								size="s"
								tabIndex={0}
								data-testid="subagents-copy-paths-save"
								disabled={!dirty || invalid}
								onClick={save}
							>
								{t("settings.subagents.copyPathsSave")}
							</Button>
							<Button
								variant="ghost"
								size="s"
								iconLeft={Detect}
								tabIndex={0}
								data-testid="subagents-copy-paths-detect"
								onClick={() => {
									setDraft(null);
									onCopyPathsChange(null);
								}}
							>
								{t("settings.subagents.copyPathsDetect")}
							</Button>
						</div>
					</div>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsSetupCommand)}
				testId="subagents-setup-command-row"
				control={
					<Input
						aria-label={t("settings.subagents.setupCommandLabel", { name: project.name })}
						data-testid="subagents-setup-command-input"
						placeholder={t("settings.subagents.setupCommandPlaceholder")}
						value={commandText}
						maxLength={SETUP_COMMAND_MAX_LENGTH}
						className="tr-code-text-small"
						onChange={(event) => setCommand({ base: savedCommand, text: event.target.value })}
						onBlur={commitCommand}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) commitCommand();
						}}
					/>
				}
			/>
		</>
	);
}
