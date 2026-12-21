import { RiDownloadLine, RiSparkling2Line } from "@remixicon/react";
import type { SubagentImportCandidate, SubagentStarters } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { Textarea } from "@thinkrail/ui/textarea";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import {
	SETTINGS_LIST_STACK_ROW,
	SETTINGS_TAG,
	SettingsGroup,
	SettingsList,
	SettingsNotice,
	SettingsPage,
	SettingsRow,
	useSettingsListRow,
} from "@/settingsKit";
import { problemText } from "./agentDraft";

type Back = { label: string; onBack: () => void; returnTo?: string | undefined };

export function AgentGeneratePage({
	back,
	busy,
	error,
	onGenerate,
}: {
	back: Back;
	busy: boolean;
	error: string | null;
	onGenerate: (description: string) => void;
}) {
	const t = useT();
	const [description, setDescription] = useState("");
	const ready = description.trim().length > 0 && !busy;
	return (
		<SettingsPage
			testId="settings-agent-generate"
			title={t("settings.agents.generateTitle")}
			description={t("settings.agents.generateDescription")}
			back={back}
		>
			<SettingsRow
				rowId="agent-generate-description"
				layout="stacked"
				label={t("settings.agents.generateLabel")}
				description={t("settings.agents.generateHint")}
				control={
					<div className="flex w-full flex-col gap-8">
						<Textarea
							rows={6}
							aria-label={t("settings.agents.generateLabel")}
							data-testid="agent-generate-input"
							tabIndex={0}
							placeholder={t("settings.agents.generatePlaceholder")}
							value={description}
							onChange={(event) => setDescription(event.target.value)}
						/>
						<div>
							<Button
								variant="primary"
								size="m"
								tabIndex={0}
								iconLeft={RiSparkling2Line}
								data-testid="agent-generate"
								loading={busy}
								disabled={!ready}
								onClick={() => onGenerate(description.trim())}
							>
								{t(busy ? "settings.agents.generating" : "settings.agents.generate")}
							</Button>
						</div>
					</div>
				}
			/>
			{error ? (
				<SettingsNotice variant="error" testId="agent-generate-error">
					<span className="break-words">{error}</span>
				</SettingsNotice>
			) : null}
		</SettingsPage>
	);
}

function ImportRow({
	candidate,
	onImport,
}: {
	candidate: SubagentImportCandidate;
	onImport: () => void;
}) {
	const t = useT();
	const { rowProps, primaryProps } = useSettingsListRow(candidate.path);
	const name = candidate.draft?.name ?? candidate.path.split("/").pop() ?? candidate.path;
	return (
		<li
			{...rowProps}
			data-testid={`agent-import-${name}`}
			data-origin={candidate.origin}
			className={SETTINGS_LIST_STACK_ROW}
		>
			<div className="flex items-start gap-8">
				<span className="flex min-w-0 flex-1 flex-col gap-2 py-4">
					<span className="flex flex-wrap items-center gap-x-8 gap-y-4">
						<span className="wrap-anywhere tr-title-compact text-text-default">{name}</span>
						<span className={cn(SETTINGS_TAG, "text-text-muted")}>
							{t(
								candidate.origin === "project"
									? "settings.agents.importFromProject"
									: "settings.agents.importFromHome",
							)}
						</span>
					</span>
					{candidate.draft ? (
						<span className="line-clamp-2 wrap-anywhere tr-text-metadata text-text-muted">
							{candidate.draft.description}
						</span>
					) : null}
					<code className="wrap-anywhere tr-code-text-small text-text-subtle">
						{candidate.path}
					</code>
					{candidate.dropped.length > 0 ? (
						<span
							data-testid={`agent-import-dropped-${name}`}
							className="wrap-anywhere tr-text-metadata text-text-muted"
						>
							{t("settings.agents.importDroppedLine", {
								keys: candidate.dropped.map((field) => field.key).join(", "),
							})}
						</span>
					) : (
						<span className="tr-text-metadata text-text-muted">
							{t("settings.agents.importComplete")}
						</span>
					)}
					{candidate.problems.map((problem) => (
						<span
							key={`${problem.code}:${problem.key ?? ""}`}
							className="tr-text-metadata text-feedback-error"
						>
							{problemText(t, problem)}
						</span>
					))}
				</span>
				<Button
					variant="outline"
					size="s"
					{...primaryProps}
					iconLeft={RiDownloadLine}
					disabled={!candidate.draft}
					data-testid={`agent-import-open-${name}`}
					onClick={onImport}
				>
					{t("settings.agents.importOne")}
				</Button>
			</div>
		</li>
	);
}

export function AgentImportPage({
	back,
	starters,
	onImport,
}: {
	back: Back;
	starters: SubagentStarters | "loading" | "failed";
	onImport: (candidate: SubagentImportCandidate) => void;
}) {
	const t = useT();
	return (
		<SettingsPage
			testId="settings-agent-import"
			title={t("settings.agents.importTitle")}
			description={t("settings.agents.importDescription")}
			back={back}
		>
			{starters === "loading" ? <LoadingRegion rows={3} /> : null}
			{starters === "failed" ? (
				<SettingsNotice variant="error" testId="agent-import-failed">
					{t("settings.agents.importFailed")}
				</SettingsNotice>
			) : null}
			{typeof starters === "object" ? (
				<SettingsGroup testId="agent-import-group" title={t("settings.agents.importFound")}>
					{starters.imports.length === 0 ? (
						<p
							data-testid="agent-import-empty"
							className="px-8 py-8 tr-text-metadata text-text-muted"
						>
							{t("settings.agents.importEmpty")}
						</p>
					) : (
						<SettingsList
							focusList="agent-imports"
							label={t("settings.agents.importFound")}
							rowIds={starters.imports.map((candidate) => candidate.path)}
							testId="agent-import-list"
						>
							{starters.imports.map((candidate) => (
								<ImportRow
									key={candidate.path}
									candidate={candidate}
									onImport={() => onImport(candidate)}
								/>
							))}
						</SettingsList>
					)}
				</SettingsGroup>
			) : null}
		</SettingsPage>
	);
}
