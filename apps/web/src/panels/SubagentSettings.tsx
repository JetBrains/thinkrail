import { RiArrowRightSLine } from "@remixicon/react";
import {
	isSubagentAccess,
	isSubagentMaxConcurrent,
	SUBAGENT_CAPABILITIES_PROTOCOL_VERSION,
	SUBAGENT_CATALOG_PROTOCOL_VERSION,
	SUBAGENT_CONCURRENCY_PROTOCOL_VERSION,
	SUBAGENT_ISOLATED_PROTOCOL_VERSION,
	SUBAGENT_MAX_CONCURRENT,
	SUBAGENT_NESTING_PROTOCOL_VERSION,
	SUBAGENT_PRESETS_PROTOCOL_VERSION,
	SUBAGENT_SETTINGS_PROTOCOL_VERSION,
	type SubagentAccess,
	type SubagentOverride,
	type Workspace,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import { cn } from "@thinkrail/ui/utils";
import type { ReactNode } from "react";
import {
	SETTINGS_ROW_FOCUS,
	SETTINGS_ROW_INSET,
	SettingsChoice,
	SettingsGroup,
	SettingsNotice,
	SettingsNumberField,
	SettingsPage,
	type SettingsReset,
	SettingsRow,
	useSettingsRowStop,
} from "@/settingsKit";
import { workspaceName } from "../store";
import { SETTING, settingProps } from "./settingsCatalog";

type WorkspaceChoice = "global" | SubagentOverride;
type WorkspaceAccessChoice = "global" | SubagentAccess;

export const ACCESS_LABEL: Record<SubagentAccess, MessageKey> = {
	"read-only": "settings.subagents.accessReadOnly",
	verify: "settings.subagents.accessVerify",
	isolated: "settings.subagents.accessIsolated",
	edit: "settings.subagents.accessEdit",
};

const ACCESS_DESCRIPTION: Record<SubagentAccess, MessageKey> = {
	"read-only": "settings.subagents.accessReadOnlyDescription",
	verify: "settings.subagents.accessVerifyDescription",
	isolated: "settings.subagents.accessIsolatedDescription",
	edit: "settings.subagents.accessEditDescription",
};

const MANAGE_AGENTS = "subagents-manage-agents";

function ManageAgentsLink({ onOpen }: { onOpen: () => void }) {
	const t = useT();
	const stop = useSettingsRowStop(MANAGE_AGENTS);
	return (
		<button
			type="button"
			{...stop}
			data-testid={MANAGE_AGENTS}
			className={cn(
				"flex items-center justify-between gap-8 rounded-sm py-8 text-left transition-colors hover:bg-control-bg-hovered",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
			onClick={onOpen}
		>
			<span className="flex min-w-0 flex-col gap-2">
				<span className="tr-text-ui text-text-default">{t("settings.subagents.manageAgents")}</span>
				<span className="tr-text-metadata text-text-muted">
					{t("settings.subagents.manageAgentsHint")}
				</span>
			</span>
			<RiArrowRightSLine aria-hidden className="size-16 shrink-0 text-text-muted" />
		</button>
	);
}

export function SubagentSettings({
	protocolVersion,
	globalEnabled,
	globalLimit,
	globalAccess,
	workspace,
	toolOwner,
	globalEnabledReset,
	globalLimitReset,
	globalAccessReset,
	onGlobalEnabledChange,
	onWorkspaceEnabledChange,
	onGlobalLimitChange,
	onWorkspaceLimitChange,
	onGlobalAccessChange,
	onWorkspaceAccessChange,
	limitRows,
	isolatedRows,
	workspaceLimitRows,
	models,
	project,
	onManageAgents,
}: {
	protocolVersion: number | null;
	globalEnabled: boolean;
	globalLimit: number;
	globalAccess: SubagentAccess;
	workspace: Workspace | null;
	toolOwner?: string | undefined;
	globalEnabledReset?: SettingsReset | undefined;
	globalLimitReset?: SettingsReset | undefined;
	globalAccessReset?: SettingsReset | undefined;
	onGlobalEnabledChange: (enabled: boolean) => void;
	onWorkspaceEnabledChange: (override: SubagentOverride | null) => void;
	onGlobalLimitChange: (value: number) => undefined | Promise<boolean>;
	onWorkspaceLimitChange: (value: number | null) => void;
	onGlobalAccessChange: (access: SubagentAccess) => void;
	onWorkspaceAccessChange: (access: SubagentAccess | null) => void;
	/** v150 rows closing the Global group: depth, background commands, budgets, host cap. */
	limitRows?: ReactNode;
	/** v158 rows after them: isolated worktrees kept and agent apply. */
	isolatedRows?: ReactNode;
	/** v150 rows closing the workspace group: its overrides of depth, background commands and budgets. */
	workspaceLimitRows?: ReactNode;
	/** v151 group after Global: the strongest, fast and advisor models. */
	models?: ReactNode;
	/** v151 group after the workspace one: the active project's checks. */
	project?: ReactNode;
	/** v127: the row that opens Settings › Agents, where the roster and the editor live. */
	onManageAgents?: (() => void) | undefined;
}) {
	const t = useT();
	if (protocolVersion === null || protocolVersion < SUBAGENT_SETTINGS_PROTOCOL_VERSION) {
		return null;
	}
	const limitSupported = protocolVersion >= SUBAGENT_CONCURRENCY_PROTOCOL_VERSION;
	const accessSupported = protocolVersion >= SUBAGENT_CAPABILITIES_PROTOCOL_VERSION;
	const nestingSupported = protocolVersion >= SUBAGENT_NESTING_PROTOCOL_VERSION;
	const presetsSupported = protocolVersion >= SUBAGENT_PRESETS_PROTOCOL_VERSION;
	const isolatedSupported = protocolVersion >= SUBAGENT_ISOLATED_PROTOCOL_VERSION;
	const rawAccessOverride = workspace?.subagentCeilingOverride?.access;
	const accessOverride = isSubagentAccess(rawAccessOverride) ? rawAccessOverride : undefined;
	const accessOptions = (
		isolatedSupported
			? (["read-only", "verify", "isolated", "edit"] as const)
			: presetsSupported
				? (["read-only", "verify", "edit"] as const)
				: (["read-only", "edit"] as const)
	).map((id) => ({ id, label: t(ACCESS_LABEL[id]) }));
	const enabledOverride = workspace?.subagentsOverride;
	const workspaceEnabled = enabledOverride === undefined ? globalEnabled : enabledOverride === "on";
	const rawLimitOverride = workspace?.subagentMaxConcurrentOverride;
	const limitOverride = isSubagentMaxConcurrent(rawLimitOverride) ? rawLimitOverride : undefined;
	const workspaceLabel = workspace ? workspaceName(t, workspace) : "";
	const choice: WorkspaceChoice = enabledOverride ?? "global";
	const globalState = t(
		globalEnabled ? "settings.subagents.globalStateOn" : "settings.subagents.globalStateOff",
	);

	return (
		<SettingsPage
			testId="settings-subagents"
			title={t("settings.nav.subagents")}
			description={t("settings.subagents.description")}
		>
			{toolOwner && workspaceEnabled ? (
				<SettingsNotice variant="info" testId="subagents-tool-owner">
					{t("settings.subagents.toolOwner", { name: toolOwner })}
				</SettingsNotice>
			) : null}
			<SettingsGroup testId="subagents-global" title={t("settings.subagents.globalHeading")}>
				<SettingsRow
					{...settingProps(t, SETTING.subagentsAllow)}
					description={
						globalEnabled
							? t("settings.subagents.allowOnDescription")
							: t("settings.subagents.allowOffDescription")
					}
					control={
						<Switch
							checked={globalEnabled}
							label={t("settings.subagents.allowGlobally")}
							testId="subagents-global-toggle"
							tabIndex={0}
							onCheckedChange={onGlobalEnabledChange}
						/>
					}
					reset={globalEnabledReset}
				/>
				{limitSupported ? (
					<SettingsRow
						{...settingProps(t, SETTING.subagentsPerChat)}
						control={
							<SettingsNumberField
								label={t("settings.subagents.globalLimitLabel")}
								value={globalLimit}
								min={SUBAGENT_MAX_CONCURRENT.min}
								max={SUBAGENT_MAX_CONCURRENT.max}
								testId="subagent-limit-global-input"
								onCommit={onGlobalLimitChange}
							/>
						}
						reset={globalLimitReset}
					/>
				) : null}
				{accessSupported ? (
					<SettingsRow
						{...settingProps(t, SETTING.subagentsAccess)}
						description={t(ACCESS_DESCRIPTION[globalAccess])}
						control={
							<SettingsChoice<SubagentAccess>
								label={t("settings.subagents.globalAccessLabel")}
								testId="subagents-access-global"
								cost="cheap"
								value={globalAccess}
								options={accessOptions.map((option) => ({
									...option,
									testId: `subagents-access-global-${option.id}`,
								}))}
								onSelect={onGlobalAccessChange}
							/>
						}
						reset={globalAccessReset}
					/>
				) : null}
				{nestingSupported ? limitRows : null}
				{isolatedSupported ? isolatedRows : null}
				{workspace ? null : (
					<p
						data-testid="subagents-workspace-hint"
						className="pt-8 text-text-muted tr-text-metadata"
					>
						{t("settings.subagents.workspaceHint")}
					</p>
				)}
			</SettingsGroup>
			{presetsSupported ? models : null}
			{workspace ? (
				<SettingsGroup
					testId="subagents-workspace-heading"
					title={t("settings.subagents.workspaceGroup")}
					scope="workspace"
					description={
						<span className="wrap-anywhere">
							{t("settings.subagents.workspaceDescription", { name: workspaceLabel })}
						</span>
					}
				>
					<SettingsRow
						{...settingProps(t, SETTING.subagentsWorkspace)}
						testId="subagents-workspace-row"
						description={
							enabledOverride === undefined
								? t("settings.subagents.followsGlobal", { state: globalState })
								: t("settings.catalog.subagentsWorkspace.description")
						}
						control={
							<SettingsChoice<WorkspaceChoice>
								label={t("settings.subagents.allowInWorkspace", { name: workspaceLabel })}
								testId="subagents-workspace-toggle"
								cost="cheap"
								value={choice}
								options={[
									{
										id: "global",
										label: t("settings.subagents.source.useGlobal"),
										testId: "subagents-workspace-global",
									},
									{
										id: "on",
										label: t("settings.subagents.overrideOn"),
										testId: "subagents-workspace-on",
									},
									{
										id: "off",
										label: t("settings.subagents.overrideOff"),
										testId: "subagents-workspace-off",
									},
								]}
								onSelect={(next) => onWorkspaceEnabledChange(next === "global" ? null : next)}
							/>
						}
						reset={{
							changed: enabledOverride !== undefined,
							onReset: () => onWorkspaceEnabledChange(null),
						}}
					/>
					{limitSupported ? (
						<SettingsRow
							{...settingProps(t, SETTING.subagentsWorkspaceLimit)}
							testId="subagent-limit-workspace-row"
							description={
								workspaceEnabled
									? t("settings.subagents.workspaceLimitDescription", { limit: globalLimit })
									: t("settings.subagents.workspaceLimitOff")
							}
							control={
								<SettingsNumberField
									label={t("settings.subagents.workspaceLimitLabel", { name: workspaceLabel })}
									value={limitOverride ?? null}
									min={SUBAGENT_MAX_CONCURRENT.min}
									max={SUBAGENT_MAX_CONCURRENT.max}
									placeholder={String(globalLimit)}
									disabled={!workspaceEnabled}
									testId="subagent-limit-workspace-input"
									onCommit={(value) => {
										onWorkspaceLimitChange(value);
										return undefined;
									}}
									onClear={() => {
										onWorkspaceLimitChange(null);
										return undefined;
									}}
								/>
							}
							reset={{
								changed: limitOverride !== undefined,
								onReset: () => onWorkspaceLimitChange(null),
							}}
						/>
					) : null}
					{accessSupported ? (
						<SettingsRow
							{...settingProps(t, SETTING.subagentsWorkspaceAccess)}
							testId="subagents-workspace-access-row"
							description={
								!workspaceEnabled
									? t("settings.subagents.workspaceLimitOff")
									: accessOverride === undefined
										? t("settings.subagents.workspaceAccessFollows", {
												access: t(ACCESS_LABEL[globalAccess]),
											})
										: t("settings.subagents.workspaceAccessOverride")
							}
							control={
								<SettingsChoice<WorkspaceAccessChoice>
									label={t("settings.subagents.workspaceAccessLabel", { name: workspaceLabel })}
									testId="subagents-workspace-access-toggle"
									cost="cheap"
									value={accessOverride ?? "global"}
									disabled={!workspaceEnabled}
									options={[
										{
											id: "global",
											label: t("settings.subagents.source.useGlobal"),
											testId: "subagents-workspace-access-global",
										},
										...accessOptions.map((option) => ({
											...option,
											testId: `subagents-workspace-access-${option.id}`,
										})),
									]}
									onSelect={(next) => onWorkspaceAccessChange(next === "global" ? null : next)}
								/>
							}
							reset={{
								changed: accessOverride !== undefined,
								onReset: () => onWorkspaceAccessChange(null),
							}}
						/>
					) : null}
					{nestingSupported ? workspaceLimitRows : null}
				</SettingsGroup>
			) : null}
			{presetsSupported ? project : null}
			{protocolVersion >= SUBAGENT_CATALOG_PROTOCOL_VERSION && onManageAgents ? (
				<ManageAgentsLink onOpen={onManageAgents} />
			) : null}
		</SettingsPage>
	);
}
