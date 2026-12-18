export {
	attachmentFailureText,
	type PromptFileUploadOptions,
	supportsChatAttachments,
	uploadPromptFiles,
} from "./attachments";
export {
	clientErrorReport,
	installClientErrorReporting,
	reportClientError,
} from "./errorReports";
export { errorText } from "./errorText";
export { hostUrl, uploadUserFont } from "./fonts";
export {
	requestMcpList,
	requestUserMcpList,
	supportsUserMcp,
	type UserMcpListMethod,
	watchMcpChatReload,
	watchMcpWorkspace,
} from "./mcp";
export { RequestError, RequestTimeoutError, wsErrorCode } from "./requestError";
export { ensureSkillNames, useSkillAvailable } from "./skillAvailability";
export {
	createSessionWithSkillBaseline,
	getSessionMessagesWithSkillBaseline,
	prewarmWorkspaceSkillLoad,
	reloadSessionResourcesWithSkillBaseline,
} from "./skillLoad";
export { openSpeechSocket } from "./speech";
export type { ConnectionStatus, TransportOptions } from "./transport";
export {
	forgetInAppSurvey,
	getTransport,
	initTransport,
	loadInAppSurvey,
	refreshExtensionCatalog,
	rememberPullRequestFilter,
	respondToTool,
	runHostUpdate,
	supportsChangeMutations,
	supportsExtensionQuery,
	supportsExtensionSettings,
	supportsFonts,
	supportsHostUpdateRun,
	supportsKeybindings,
	supportsPiPackages,
	supportsPlanReview,
	supportsPlanSummaryGeneration,
	supportsPullRequestReview,
	supportsRichAnchors,
	supportsSpeech,
	supportsTextSearch,
	supportsToolResponses,
	supportsTurnChanges,
	supportsUserThemes,
	updateKeybindings,
} from "./wireTransport";
