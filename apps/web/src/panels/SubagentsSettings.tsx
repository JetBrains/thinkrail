import {
	SUBAGENT_ISOLATED_PROTOCOL_VERSION,
	SUBAGENT_PRESETS_PROTOCOL_VERSION,
	type SubagentAccess,
	type SubagentCeilingPatch,
	type SubagentOverride,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useShallow } from "zustand/react/shallow";
import { useModelCatalog } from "@/chat/useModelCatalog";
import { useSettingsDialogContainer } from "@/settingsKit";
import {
	SettingsSection,
	selectActiveRepoProject,
	selectActiveSubagentOwner,
	selectActiveWorkspace,
	selectPickerModels,
	toast,
	useAppStore,
	workspaceName,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import { SubagentChecksGroup } from "./SubagentChecksSettings";
import { SubagentIsolatedProjectRows, SubagentIsolatedRows } from "./SubagentIsolatedSettings";
import { SubagentLimitRows, SubagentWorkspaceLimitRows } from "./SubagentLimitSettings";
import { SubagentModelGroup } from "./SubagentModelSettings";
import { SubagentSettings } from "./SubagentSettings";
import { saveSettings } from "./saveSettings";
import { useConfigReset } from "./settingDefaults";

export function SubagentsSettings() {
	const t = useT();
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const subagentsEnabled = useAppStore((state) => state.subagentsEnabled);
	const subagentMaxConcurrent = useAppStore((state) => state.subagentMaxConcurrent);
	const subagentAccess = useAppStore((state) => state.subagentAccess);
	const isolatedMax = useAppStore((state) => state.subagentIsolatedMax);
	const isolatedAgentApply = useAppStore((state) => state.subagentIsolatedAgentApply);
	const isolatedResets = {
		max: useConfigReset("subagentIsolatedMax", "settings.subagents.limitsFailed"),
		agentApply: useConfigReset("subagentIsolatedAgentApply", "settings.subagents.limitsFailed"),
	};
	const activeWorkspace = useAppStore(selectActiveWorkspace);
	const activeProject = useAppStore(selectActiveRepoProject);
	const container = useSettingsDialogContainer();
	const presets = (protocolVersion ?? 0) >= SUBAGENT_PRESETS_PROTOCOL_VERSION;
	const { models: allModels } = useModelCatalog(presets);
	const hiddenModels = useAppStore((state) => state.hiddenModels);
	const modelValues = useAppStore(
		useShallow((state) => ({
			subagentStrongestModel: state.subagentStrongestModel,
			subagentFastModel: state.subagentFastModel,
			subagentAdvisorModel: state.subagentAdvisorModel,
		})),
	);
	const pickerModels = selectPickerModels(
		allModels,
		hiddenModels,
		Object.values(modelValues).filter((value) => typeof value === "object"),
	);
	const modelResets = {
		subagentStrongestModel: useConfigReset(
			"subagentStrongestModel",
			"settings.subagents.modelsFailed",
		),
		subagentFastModel: useConfigReset("subagentFastModel", "settings.subagents.modelsFailed"),
		subagentAdvisorModel: useConfigReset("subagentAdvisorModel", "settings.subagents.modelsFailed"),
	};
	const toolOwner = useAppStore(selectActiveSubagentOwner);
	const enabledReset = useConfigReset("subagentsEnabled", "settings.chat.globalSubagentsFailed");
	const limitReset = useConfigReset("subagentMaxConcurrent", "settings.chat.subagentLimitFailed");
	const accessReset = useConfigReset("subagentAccess", "settings.subagents.accessFailed");
	const limits = useAppStore(
		useShallow((state) => ({
			subagentMaxDepth: state.subagentMaxDepth,
			subagentBackgroundCommands: state.subagentBackgroundCommands,
			subagentPeers: state.subagentPeers,
			subagentTreeTurns: state.subagentTreeTurns,
			subagentTreeTurnsMax: state.subagentTreeTurnsMax,
			subagentTreeCostUsd: state.subagentTreeCostUsd,
			subagentHostMaxConcurrent: state.subagentHostMaxConcurrent,
		})),
	);
	const limitResets = {
		subagentMaxDepth: useConfigReset("subagentMaxDepth", "settings.subagents.limitsFailed"),
		subagentBackgroundCommands: useConfigReset(
			"subagentBackgroundCommands",
			"settings.subagents.limitsFailed",
		),
		subagentPeers: useConfigReset("subagentPeers", "settings.subagents.limitsFailed"),
		subagentTreeTurns: useConfigReset("subagentTreeTurns", "settings.subagents.limitsFailed"),
		subagentTreeTurnsMax: useConfigReset("subagentTreeTurnsMax", "settings.subagents.limitsFailed"),
		subagentTreeCostUsd: useConfigReset("subagentTreeCostUsd", "settings.subagents.limitsFailed"),
		subagentHostMaxConcurrent: useConfigReset(
			"subagentHostMaxConcurrent",
			"settings.subagents.limitsFailed",
		),
	};

	const setWorkspaceSubagents = (override: SubagentOverride | null) => {
		if (!activeWorkspace) return;
		getTransport()
			.request("workspace.setSubagentsOverride", { id: activeWorkspace.id, override })
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.chat.workspaceSubagentsFailed")),
			);
	};

	const setWorkspaceSubagentLimit = (value: number | null) => {
		if (!activeWorkspace) return;
		getTransport()
			.request("workspace.setSubagentMaxConcurrent", { id: activeWorkspace.id, value })
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.chat.workspaceSubagentLimitFailed")),
			);
	};

	const setWorkspaceSubagentAccess = (access: SubagentAccess | null) => {
		if (!activeWorkspace) return;
		getTransport()
			.request("workspace.setSubagentCeiling", {
				id: activeWorkspace.id,
				patch: { access },
			})
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.subagents.workspaceAccessFailed")),
			);
	};

	const setWorkspaceCeiling = (patch: SubagentCeilingPatch) => {
		if (!activeWorkspace) return;
		getTransport()
			.request("workspace.setSubagentCeiling", { id: activeWorkspace.id, patch })
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.subagents.workspaceCeilingFailed")),
			);
	};

	const setCheckCommands = (commands: string[] | null) => {
		if (!activeProject) return;
		getTransport()
			.request("project.setCheckCommands", { id: activeProject.id, commands })
			.catch((err: unknown) => toast.error(errorText(err), t("settings.subagents.checksFailed")));
	};

	const setCopyPaths = (paths: string[] | null) => {
		if (!activeProject) return;
		getTransport()
			.request("project.setIsolatedCopyPaths", { id: activeProject.id, paths })
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.subagents.copyPathsFailed")),
			);
	};

	const setSetupCommand = (command: string | null) => {
		if (!activeProject) return;
		getTransport()
			.request("project.setSetupCommand", { id: activeProject.id, command })
			.catch((err: unknown) =>
				toast.error(errorText(err), t("settings.subagents.setupCommandFailed")),
			);
	};

	const isolated = (protocolVersion ?? 0) >= SUBAGENT_ISOLATED_PROTOCOL_VERSION;
	const enabledOverride = activeWorkspace?.subagentsOverride;
	const workspaceEnabled =
		enabledOverride === undefined ? subagentsEnabled : enabledOverride === "on";

	return (
		<SubagentSettings
			protocolVersion={protocolVersion}
			globalEnabled={subagentsEnabled}
			globalLimit={subagentMaxConcurrent}
			globalAccess={subagentAccess}
			workspace={activeWorkspace}
			toolOwner={toolOwner}
			globalEnabledReset={enabledReset}
			globalLimitReset={limitReset}
			globalAccessReset={accessReset}
			onGlobalEnabledChange={(enabled) =>
				void saveSettings({ subagentsEnabled: enabled }, t("settings.chat.globalSubagentsFailed"))
			}
			onWorkspaceEnabledChange={setWorkspaceSubagents}
			onGlobalLimitChange={(value) =>
				saveSettings({ subagentMaxConcurrent: value }, t("settings.chat.subagentLimitFailed"))
			}
			onWorkspaceLimitChange={setWorkspaceSubagentLimit}
			onGlobalAccessChange={(access) =>
				void saveSettings({ subagentAccess: access }, t("settings.subagents.accessFailed"))
			}
			onWorkspaceAccessChange={setWorkspaceSubagentAccess}
			limitRows={
				<SubagentLimitRows
					limits={limits}
					resets={limitResets}
					onChange={(patch) => saveSettings(patch, t("settings.subagents.limitsFailed"))}
				/>
			}
			isolatedRows={
				<SubagentIsolatedRows
					max={isolatedMax}
					agentApply={isolatedAgentApply}
					resets={isolatedResets}
					onChange={(patch) => saveSettings(patch, t("settings.subagents.limitsFailed"))}
				/>
			}
			workspaceLimitRows={
				activeWorkspace ? (
					<SubagentWorkspaceLimitRows
						limits={limits}
						override={activeWorkspace.subagentCeilingOverride}
						workspaceName={workspaceName(t, activeWorkspace)}
						enabled={workspaceEnabled}
						onChange={setWorkspaceCeiling}
					/>
				) : null
			}
			models={
				<SubagentModelGroup
					models={pickerModels}
					values={modelValues}
					resets={modelResets}
					container={container}
					onChange={(patch) => void saveSettings(patch, t("settings.subagents.modelsFailed"))}
				/>
			}
			project={
				activeProject ? (
					<SubagentChecksGroup project={activeProject} onChange={setCheckCommands}>
						{isolated ? (
							<SubagentIsolatedProjectRows
								project={activeProject}
								onCopyPathsChange={setCopyPaths}
								onSetupCommandChange={setSetupCommand}
							/>
						) : null}
					</SubagentChecksGroup>
				) : null
			}
			onManageAgents={() => useAppStore.getState().openSettings(SettingsSection.Agents)}
		/>
	);
}
