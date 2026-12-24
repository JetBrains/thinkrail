import type { ServerExtension } from "@thinkrail/extension-api/server";

export type {
	ArtifactCheck,
	ArtifactTool,
	ExtensionArtifactsDir,
	ExtensionBooleanSetting,
	ExtensionHistory,
	ExtensionHistoryScope,
	ExtensionHostProject,
	ExtensionHostServices,
	ExtensionHostWorkspace,
	ExtensionLog,
	ExtensionMessageAnchor,
	ExtensionQuery,
	ExtensionSessionCompletion,
	ExtensionSessionPlacement,
	ExtensionSessionServices,
	ExtensionSessionStatus,
	ExtensionSessionView,
	ExtensionSetting,
	ExtensionTreeFile,
	ExtensionTurnReceipt,
	ExtensionTurnTree,
	ExtensionWorkspaceState,
	InteractiveTool,
	ServerExtension,
	ToolResponse,
	WorkspaceFiles,
} from "@thinkrail/extension-api/server";

export function defineServerExtension<T extends ServerExtension>(extension: T): T {
	return extension;
}
