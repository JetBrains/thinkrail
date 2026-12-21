import { RiSearchEyeLine as Detect } from "@remixicon/react";
import { CHECK_COMMANDS, type Project } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Textarea } from "@thinkrail/ui/textarea";
import { type ReactNode, useState } from "react";
import { SettingsGroup, SettingsRow } from "@/settingsKit";
import { SETTING, settingProps } from "./settingsCatalog";

function lines(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

export function SubagentChecksGroup({
	project,
	onChange,
	children,
}: {
	project: Pick<Project, "id" | "name" | "checkCommands">;
	onChange: (commands: string[] | null) => void;
	/** v158: the project's isolated-worktree rows. */
	children?: ReactNode;
}) {
	const t = useT();
	const saved = project.checkCommands ?? [];
	const savedText = saved.join("\n");
	const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
	const text = draft && draft.base === savedText ? draft.text : savedText;
	const next = lines(text);
	const dirty = next.join("\n") !== savedText;
	const invalid =
		next.length > CHECK_COMMANDS.maxCount ||
		next.some((command) => command.length > CHECK_COMMANDS.maxLength);
	const save = () => {
		if (!dirty || invalid) return;
		onChange(next);
		setDraft(null);
	};
	return (
		<SettingsGroup
			testId="subagents-project"
			title={t("settings.subagents.projectGroup")}
			scope="project"
			description={
				<span className="wrap-anywhere">
					{t("settings.subagents.projectDescription", { name: project.name })}
				</span>
			}
		>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsChecks)}
				testId="subagents-checks-row"
				layout="stacked"
				description={
					<>
						<span className="block">{t("settings.subagents.checksDescription")}</span>
						{saved.length === 0 ? (
							<span className="mt-4 block text-text-subtle" data-testid="subagents-checks-none">
								{t("settings.subagents.checksNone")}
							</span>
						) : null}
					</>
				}
				control={
					<div className="flex w-full flex-col gap-8">
						<Textarea
							aria-label={t("settings.subagents.checksLabel", { name: project.name })}
							data-testid="subagents-checks-input"
							rows={Math.min(Math.max(next.length + 1, 3), 8)}
							placeholder={t("settings.subagents.checksPlaceholder")}
							value={text}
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
								data-testid="subagents-checks-save"
								disabled={!dirty || invalid}
								onClick={save}
							>
								{t("settings.subagents.checksSave")}
							</Button>
							<Button
								variant="ghost"
								size="s"
								iconLeft={Detect}
								tabIndex={0}
								data-testid="subagents-checks-detect"
								onClick={() => {
									setDraft(null);
									onChange(null);
								}}
							>
								{t("settings.subagents.checksDetect")}
							</Button>
						</div>
					</div>
				}
			/>
			{children}
		</SettingsGroup>
	);
}
