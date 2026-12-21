import {
	RiAddLine,
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiDownloadLine,
	RiFileAddLine,
	RiFileCopyLine,
	RiRefreshLine,
	RiSparkling2Line,
} from "@remixicon/react";
import type {
	SubagentDefinitionEntry,
	SubagentDefinitions,
	SubagentDraft,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { Switch } from "@thinkrail/ui/switch";
import { cn } from "@thinkrail/ui/utils";
import {
	SETTINGS_LIST_PRIMARY,
	SETTINGS_LIST_STACK_ROW,
	SETTINGS_TAG,
	SettingsGroup,
	SettingsLine,
	SettingsList,
	SettingsNotice,
	SettingsPage,
	useSettingsListRow,
} from "@/settingsKit";
import { AGENT_GROUPS, type AgentGroup, agentKey, capabilityLine, groupAgents } from "./agentDraft";
import { SETTING } from "./settingsCatalog";

export type AgentDefinitionsRead = SubagentDefinitions | "loading" | "failed";

export const AGENTS_LIST = "agents";

const GROUP_TITLE: Record<AgentGroup, MessageKey> = {
	builtin: "settings.agents.group.builtin",
	personal: "settings.agents.group.personal",
	project: "settings.agents.group.project",
};

const ERROR_TAG = cn(SETTINGS_TAG, "border-feedback-error text-feedback-error");
const WARNING_TAG = cn(SETTINGS_TAG, "border-feedback-warning text-feedback-warning");
const MUTED_TAG = cn(SETTINGS_TAG, "text-text-muted");

function statusTag(t: Translator, entry: SubagentDefinitionEntry) {
	switch (entry.status) {
		case "invalid":
			return { label: t("settings.agents.status.invalid"), className: ERROR_TAG };
		case "shadowed":
			return {
				label: t("settings.agents.status.shadowed", {
					source: t(GROUP_TITLE[entry.shadowedBy ?? "builtin"]),
				}),
				className: WARNING_TAG,
			};
		case "untrusted":
			return { label: t("settings.agents.status.untrusted"), className: MUTED_TAG };
		default:
			return null;
	}
}

export function agentListRowId(entry: Pick<SubagentDefinitionEntry, "name" | "path">): string {
	return `${AGENTS_LIST}/${agentKey(entry)}`;
}

function AgentRow({
	entry,
	enabled,
	onOpen,
	onToggle,
}: {
	entry: SubagentDefinitionEntry;
	enabled: boolean;
	onOpen: () => void;
	onToggle: (enabled: boolean) => void;
}) {
	const t = useT();
	const { rowProps, primaryProps, sideProps } = useSettingsListRow(agentKey(entry));
	const tag = statusTag(t, entry);
	const capabilities = capabilityLine(t, entry);
	const switchable = entry.status === "active" || entry.status === "untrusted";
	const muted = !enabled || entry.status !== "active";
	return (
		<li
			{...rowProps}
			data-testid={`agent-row-${entry.name}`}
			data-source={entry.source}
			data-status={entry.status}
			className={SETTINGS_LIST_STACK_ROW}
		>
			<div className="flex items-center gap-8">
				<button
					type="button"
					{...primaryProps}
					data-testid={`agent-open-${entry.name}`}
					aria-label={t("settings.agents.open", { name: entry.name })}
					className={cn(SETTINGS_LIST_PRIMARY, "gap-2")}
					onClick={onOpen}
				>
					<span className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-4">
						<span
							className={cn(
								"wrap-anywhere tr-title-compact",
								muted ? "text-text-muted" : "text-text-default",
							)}
						>
							{entry.name}
						</span>
						{tag ? (
							<span data-testid={`agent-status-${entry.name}`} className={tag.className}>
								{tag.label}
							</span>
						) : null}
					</span>
					{entry.description ? (
						<span className="line-clamp-2 wrap-anywhere tr-text-metadata text-text-muted">
							{entry.description}
						</span>
					) : null}
					{entry.status === "invalid" && entry.problems[0] ? (
						<span className="wrap-anywhere tr-text-metadata text-feedback-error">
							{entry.problems[0].message}
						</span>
					) : capabilities ? (
						<span
							data-testid={`agent-capabilities-${entry.name}`}
							className="tr-text-metadata text-text-subtle"
						>
							{capabilities}
						</span>
					) : null}
				</button>
				<div className="flex shrink-0 items-center gap-8">
					{switchable ? (
						<Switch
							checked={enabled}
							label={t("settings.subagents.enableGlobally", { name: entry.name })}
							testId={`agent-toggle-${entry.name}`}
							{...sideProps}
							onCheckedChange={onToggle}
						/>
					) : null}
					<RiArrowRightSLine aria-hidden className="size-16 text-text-muted" />
				</div>
			</div>
		</li>
	);
}

export interface NewAgentMenu {
	templates: readonly SubagentDraft[];
	onBlank: () => void;
	onTemplate: (template: SubagentDraft) => void;
	onGenerate: () => void;
	onImport: () => void;
}

function NewAgentButton({ menu }: { menu: NewAgentMenu }) {
	const t = useT();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="primary"
					size="m"
					tabIndex={0}
					iconLeft={RiAddLine}
					iconRight={RiArrowDownSLine}
					data-testid="agents-new"
				>
					{t("settings.agents.new")}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" data-testid="agents-new-menu">
				<DropdownMenuItem data-testid="agents-new-blank" onSelect={menu.onBlank}>
					<RiFileAddLine />
					<span>{t("settings.agents.newBlank")}</span>
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>{t("settings.agents.newTemplate")}</DropdownMenuLabel>
				{menu.templates.map((template) => (
					<DropdownMenuItem
						key={template.name}
						data-testid={`agents-template-${template.name}`}
						onSelect={() => menu.onTemplate(template)}
					>
						<RiFileCopyLine />
						<span className="flex min-w-0 flex-col">
							<span>{template.name}</span>
							<span className="max-w-320 truncate tr-text-metadata text-text-muted">
								{template.description}
							</span>
						</span>
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				<DropdownMenuItem data-testid="agents-new-generate" onSelect={menu.onGenerate}>
					<RiSparkling2Line />
					<span>{t("settings.agents.newGenerate")}</span>
				</DropdownMenuItem>
				<DropdownMenuItem data-testid="agents-new-import" onSelect={menu.onImport}>
					<RiDownloadLine />
					<span>{t("settings.agents.newImport")}</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function AgentsList({
	read,
	disabledNames,
	hasWorkspace,
	menu,
	onOpen,
	onToggle,
	onRefresh,
}: {
	read: AgentDefinitionsRead;
	disabledNames: readonly string[];
	hasWorkspace: boolean;
	menu: NewAgentMenu;
	onOpen: (entry: SubagentDefinitionEntry) => void;
	onToggle: (name: string, enabled: boolean) => void;
	onRefresh: () => void;
}) {
	const t = useT();
	const definitions = typeof read === "object" ? read : null;
	const groups = definitions ? groupAgents(definitions.agents) : null;
	return (
		<SettingsPage
			testId="settings-agents"
			title={t("settings.nav.agents")}
			description={t("settings.agents.pageDescription")}
		>
			<SettingsLine rowId="agents-toolbar" className="flex flex-wrap items-center gap-8 py-8">
				<NewAgentButton menu={menu} />
				<Button
					variant="outline"
					size="m"
					tabIndex={0}
					iconLeft={RiRefreshLine}
					data-testid="agents-refresh"
					onClick={onRefresh}
				>
					{t("settings.subagents.refresh")}
				</Button>
			</SettingsLine>
			{read === "loading" ? (
				<LoadingRegion rows={6} label={t("settings.subagents.loading")} testId="agents-loading" />
			) : null}
			{read === "failed" ? (
				<SettingsNotice
					variant="error"
					rowId="agents-load-failed"
					testId="agents-load-failed"
					action={
						<Button
							variant="outline"
							size="s"
							tabIndex={0}
							data-testid="agents-retry"
							onClick={onRefresh}
						>
							{t("common.retry")}
						</Button>
					}
				>
					{t("settings.subagents.loadFailed")}
				</SettingsNotice>
			) : null}
			{groups
				? AGENT_GROUPS.map((group) => {
						const entries = groups[group];
						if (group === "project" && !hasWorkspace) return null;
						return (
							<SettingsGroup
								key={group}
								testId={`agents-group-${group}`}
								title={t(GROUP_TITLE[group])}
								scope={
									group === "project" ? "project" : group === "personal" ? "allProjects" : undefined
								}
								description={
									group === "builtin"
										? t("settings.agents.builtinDescription")
										: t(
												group === "personal"
													? "settings.agents.personalDescription"
													: "settings.agents.projectDescription",
												{
													dir:
														(group === "personal"
															? definitions?.personalDir
															: definitions?.projectDir) ?? "",
												},
											)
								}
							>
								{group === "project" && definitions?.projectTrusted === false ? (
									<SettingsNotice variant="info" testId="agents-project-untrusted">
										{t("settings.agents.projectUntrusted")}
									</SettingsNotice>
								) : null}
								{entries.length === 0 ? (
									<p
										data-testid={`agents-empty-${group}`}
										className="px-8 py-8 tr-text-metadata text-text-muted"
									>
										{t(
											group === "personal"
												? "settings.agents.personalEmpty"
												: "settings.agents.projectEmpty",
										)}
									</p>
								) : (
									<SettingsList
										focusList={`${AGENTS_LIST}:${group}`}
										label={t(GROUP_TITLE[group])}
										rowIds={entries.map(agentKey)}
										settingId={group === "builtin" ? SETTING.subagentRoles.id : undefined}
										testId={`agents-list-${group}`}
									>
										{entries.map((entry) => (
											<AgentRow
												key={agentKey(entry)}
												entry={entry}
												enabled={!disabledNames.includes(entry.name)}
												onOpen={() => onOpen(entry)}
												onToggle={(enabled) => onToggle(entry.name, enabled)}
											/>
										))}
									</SettingsList>
								)}
							</SettingsGroup>
						);
					})
				: null}
		</SettingsPage>
	);
}
