import type { WsMethodName, WsParams } from "./wsProtocol";

/** What a wire method may do, lowest first; each level includes the ones before it. */
export const METHOD_ACCESS_LEVELS = ["read", "write", "execute", "admin"] as const;
export type MethodAccess = (typeof METHOD_ACCESS_LEVELS)[number];

export const ACCESS_RESOURCE_KINDS = [
	"project",
	"workspace",
	"session",
	"terminal",
	"dialog",
] as const;
export type AccessResourceKind = (typeof ACCESS_RESOURCE_KINDS)[number];

/** A params path (dot-separated) holding the id, or an array of ids, of one resource kind. */
export type AccessResourceParam<Path extends string = string> = readonly [
	kind: AccessResourceKind,
	path: Path,
];

export interface MethodPolicy<Path extends string = string> {
	readonly access: MethodAccess;
	/** The resources the call acts on; when none of these params is present the call acts on the whole host. */
	readonly on?: readonly AccessResourceParam<Path>[];
	/** Named no resource, the call needs only some live grant at `access`, not a host grant: it reveals no project, workspace or chat. */
	readonly shared?: true;
	/** A catalog: a named resource needs only to be visible (granted, inside a grant, or holding one), and the handler answers only what the grants reach. Implies `shared`. */
	readonly lists?: true;
}

type KeysOf<T> = T extends unknown ? keyof T & string : never;
type ValueAt<T, K extends string> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
/** The one- and two-segment paths into a method's params, across every member of a params union. */
type ParamPath<P> =
	| KeysOf<P>
	| { [K in KeysOf<P>]: `${K}.${KeysOf<NonNullable<ValueAt<P, K>>>}` }[KeysOf<P>];

export function accessIncludes(granted: MethodAccess, required: MethodAccess): boolean {
	return METHOD_ACCESS_LEVELS.indexOf(granted) >= METHOD_ACCESS_LEVELS.indexOf(required);
}

const host = (access: MethodAccess): MethodPolicy<never> => ({ access });
const on = <Path extends string>(
	access: MethodAccess,
	...params: AccessResourceParam<Path>[]
): MethodPolicy<Path> => ({ access, on: params });
const shared = <Path extends string>(
	access: MethodAccess,
	...params: AccessResourceParam<Path>[]
): MethodPolicy<Path> =>
	params.length > 0 ? { access, on: params, shared: true } : { access, shared: true };
const lists = <Path extends string>(
	access: MethodAccess,
	...params: AccessResourceParam<Path>[]
): MethodPolicy<Path> =>
	params.length > 0 ? { access, on: params, lists: true } : { access, lists: true };

const PROJECT_ID = ["project", "projectId"] as const;
const PROJECT_BY_ID = ["project", "id"] as const;
const WORKSPACE_ID = ["workspace", "workspaceId"] as const;
const WORKSPACE_BY_ID = ["workspace", "id"] as const;
const SESSION_ID = ["session", "sessionId"] as const;
const PARENT_SESSION = ["session", "parentSessionId"] as const;
const TERMINAL_BY_ID = ["terminal", "id"] as const;

/** Every wire method's access level and the params naming its resources (see the contracts SPEC). */
export const METHOD_POLICIES: {
	readonly [M in WsMethodName]: MethodPolicy<ParamPath<WsParams<M>>>;
} = {
	"project.open": host("execute"),
	"project.list": lists("read"),
	"project.close": on("execute", PROJECT_BY_ID),
	"project.rename": on("write", PROJECT_BY_ID),
	"project.move": on("write", PROJECT_BY_ID, ["project", "targetId"]),
	"project.inspect": host("execute"),
	"project.init": host("execute"),
	"project.create": host("execute"),
	"project.cloneDestination": host("execute"),
	"project.clone": host("execute"),
	"project.cancelClone": host("execute"),
	"project.hasSpecs": on("read", PROJECT_ID),
	"project.setTrust": on("admin", PROJECT_BY_ID),
	"project.acknowledgeSkills": on("admin", PROJECT_BY_ID),
	"project.setSkillEnabled": on("write", PROJECT_BY_ID),
	"project.aliasSkills": on("read", PROJECT_ID),
	"project.trustSummary": on("read", PROJECT_ID),
	"project.setGroupEnabled": on("write", PROJECT_BY_ID),
	"project.skills": on("read", PROJECT_ID),

	"workspace.create": on("write", PROJECT_ID),
	"workspace.startCreate": on("write", PROJECT_ID),
	"workspace.listCreations": host("read"),
	"workspace.retryCreation": host("write"),
	"workspace.dismissCreation": host("write"),
	"workspace.rename": on("write", WORKSPACE_BY_ID),
	"workspace.listExisting": on("read", PROJECT_ID),
	"workspace.openExisting": on("write", PROJECT_ID),
	"workspace.resolvePath": host("read"),
	"workspace.list": lists("read", PROJECT_ID),
	"workspace.openReview": on("read", WORKSPACE_ID),
	"workspace.branchStatus": on("read", WORKSPACE_ID),
	"workspace.push": on("execute", WORKSPACE_ID),
	"workspace.deleteRemoteBranch": on("execute", WORKSPACE_ID),
	"workspace.remove": on("execute", WORKSPACE_BY_ID),
	"workspace.diffStats": on("read", WORKSPACE_BY_ID),
	"workspace.setSkillOverride": on("write", WORKSPACE_BY_ID),
	"workspace.setSubagentsOverride": on("write", WORKSPACE_BY_ID),
	"workspace.setSubagentMaxConcurrent": on("write", WORKSPACE_BY_ID),
	"workspace.setDiffBase": on("write", WORKSPACE_BY_ID),
	"workspace.settle": on("write", WORKSPACE_BY_ID),
	"workspace.unsettle": on("write", WORKSPACE_BY_ID),
	"workspace.removalCheck": on("read", ["workspace", "ids"]),
	"workspace.removeSettled": on("execute", WORKSPACE_BY_ID),
	"workspace.markUnread": on("write", WORKSPACE_BY_ID),
	"workspace.markRead": on("write", WORKSPACE_BY_ID),
	"workspace.watchReady": on("read", WORKSPACE_ID),
	"workspace.openIn": on("execute", WORKSPACE_BY_ID),
	"workspace.reveal": on("write", WORKSPACE_BY_ID),
	"workspace.turns": on("read", WORKSPACE_ID),

	"chat.create": host("write"),
	"chat.delete": on("execute", WORKSPACE_ID),
	"chat.inspect": on("read", WORKSPACE_ID),
	"chat.continue": on("write", WORKSPACE_ID, PROJECT_ID),
	"chat.continuationStatus": host("read"),

	"editor.list": host("read"),
	"git.listBranches": on("read", PROJECT_ID),
	"git.prefetch": on("read", PROJECT_ID),
	"git.status": on("read", WORKSPACE_ID),
	"git.diffFile": on("read", WORKSPACE_ID),
	"git.listCommits": on("read", WORKSPACE_ID),
	"github.authStatus": host("read"),
	"github.refresh": host("read"),

	"pr.preview": on("read", WORKSPACE_ID, SESSION_ID),
	"pr.generate": on("write", WORKSPACE_ID, SESSION_ID),
	"pr.ready": on("execute", WORKSPACE_ID),
	"pr.merge": on("execute", WORKSPACE_ID),
	"pr.reopen": on("execute", WORKSPACE_ID),
	"pr.list": on("read", PROJECT_ID),
	"pr.get": on("read", PROJECT_ID),
	"pr.authors": on("read", PROJECT_ID),
	"pr.sizes": on("read", PROJECT_ID),
	"pr.open": on("execute", WORKSPACE_ID, SESSION_ID),

	"fs.readDir": on("read", WORKSPACE_ID),
	"fs.readFile": on("read", WORKSPACE_ID),
	"fs.copy": on(
		"write",
		["workspace", "sourceWorkspaceId"],
		["workspace", "destinationWorkspaceId"],
	),
	"fs.delete": on("write", WORKSPACE_ID),
	"fs.rename": on("write", WORKSPACE_ID),
	"fs.move": on(
		"write",
		["workspace", "sourceWorkspaceId"],
		["workspace", "destinationWorkspaceId"],
	),
	"fs.reveal": on("write", WORKSPACE_ID),
	"fs.openExternally": on("execute", WORKSPACE_ID),
	"artifacts.list": on("read", WORKSPACE_ID),
	"artifacts.restore": on("write", WORKSPACE_ID),
	"artifacts.discard": on("write", WORKSPACE_ID),
	"spec.graph": on("read", WORKSPACE_ID),
	"change.revert": on("write", WORKSPACE_ID),
	"change.undo": on("write", WORKSPACE_ID),

	"todo.list": on("read", WORKSPACE_ID, SESSION_ID),
	"todo.add": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.update": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.remove": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.review": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.requestFix": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.startReview": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.reviewAll": on("write", WORKSPACE_ID, SESSION_ID),
	"todo.generateSummary": on("write", WORKSPACE_ID, SESSION_ID),

	"terminal.reserve": on("execute", WORKSPACE_ID),
	"terminal.attach": on("execute", WORKSPACE_ID),
	"terminal.list": on("read", WORKSPACE_ID),
	"terminal.write": on("execute", TERMINAL_BY_ID),
	"terminal.resize": on("execute", TERMINAL_BY_ID),
	"terminal.close": on("execute", WORKSPACE_ID),
	"terminal.resolvePaths": on("read", TERMINAL_BY_ID),

	"dialog.selectDirectory": host("execute"),
	"skill.list": on("read", PROJECT_ID),
	"skills.state": on("read", WORKSPACE_ID),
	"extension.list": shared("read"),
	"extension.query": host("write"),

	"packages.list": on("read", WORKSPACE_ID),
	"packages.install": host("admin"),
	"packages.remove": host("admin"),
	"packages.update": host("admin"),
	"packages.checkUpdates": on("read", WORKSPACE_ID),
	"packages.setResourceEnabled": host("admin"),
	"packages.reveal": host("write"),
	"extensions.remove": host("admin"),
	"extensions.update": host("admin"),
	"extensions.checkUpdates": host("read"),
	"extensions.browse": host("read"),
	"locales.list": shared("read"),
	"locales.reveal": host("write"),
	"themes.list": shared("read"),
	"themes.reveal": host("write"),
	"fonts.list": shared("read"),
	"fonts.installed": host("read"),
	"fonts.reveal": host("write"),
	"attachments.copyLocal": on("execute", WORKSPACE_ID),
	"speech.install": host("admin"),
	"speech.cancelInstall": host("admin"),
	"speech.remove": host("admin"),

	"session.create": on("write", WORKSPACE_ID),
	"session.prompt": on("write", SESSION_ID),
	"session.steer": on("write", SESSION_ID),
	"session.followUp": on("write", SESSION_ID),
	"session.clearQueue": on("write", SESSION_ID),
	"session.removeQueued": on("write", SESSION_ID),
	"session.abort": on("write", SESSION_ID),
	"session.dispose": on("write", SESSION_ID),
	"session.delete": on("execute", WORKSPACE_ID, SESSION_ID),
	"session.rename": on("write", WORKSPACE_ID, SESSION_ID),
	"session.setModel": on("write", SESSION_ID),
	"session.disableServerFallback": on("write", SESSION_ID),
	"session.setThinkingLevel": on("write", SESSION_ID),
	"session.compact": on("write", SESSION_ID),
	"session.getStats": on("read", SESSION_ID),
	"session.getContextBreakdown": on("read", SESSION_ID),
	"session.getCommands": on("read", SESSION_ID),
	"session.reloadResources": on("execute", SESSION_ID),
	"session.extUiReply": on("write", ["dialog", "response.id"]),
	"session.respondToTool": on("write", SESSION_ID),
	"session.answerQuestion": on("write", SESSION_ID),
	"session.list": lists("read", WORKSPACE_ID),
	"session.stateList": lists("read"),
	"session.acknowledgeCompletion": on("write", SESSION_ID),
	"session.nudge": on("write", WORKSPACE_ID, SESSION_ID),
	"session.activityList": host("read"),
	"session.getMessages": on("read", WORKSPACE_ID, SESSION_ID),
	"session.resources": on("read", WORKSPACE_ID, SESSION_ID),
	"session.resourceHistory": on("read", WORKSPACE_ID, SESSION_ID),
	"backgroundCommand.output": on("read", WORKSPACE_ID, SESSION_ID),
	"backgroundCommand.stop": on("write", WORKSPACE_ID, SESSION_ID),
	"subagent.stop": on("write", WORKSPACE_ID, PARENT_SESSION),
	"subagent.stopAll": on("write", WORKSPACE_ID, PARENT_SESSION),
	"subagent.setEnabled": host("admin"),
	"subagent.list": on("read", WORKSPACE_ID),
	"subagent.getTranscript": on("read", WORKSPACE_ID, PARENT_SESSION),

	"model.list": shared("read"),
	"model.clampThinking": shared("read"),
	"model.refresh": shared("read"),
	"model.default": shared("read"),
	"model.contextSettings": host("read"),
	"model.setContextWindow": host("admin"),
	"cacheWarming.get": host("read"),
	"cacheWarming.set": host("admin"),
	"customEndpoints.list": host("admin"),
	"customEndpoints.probe": host("admin"),
	"customEndpoints.save": host("admin"),
	"customEndpoints.remove": host("admin"),
	"provider.status": host("read"),
	"provider.detect": host("read"),
	"provider.loginStart": host("admin"),
	"provider.loginReply": host("admin"),
	"provider.loginCancel": host("admin"),
	"provider.logout": host("admin"),
	"provider.disableWarning": host("admin"),
	"provider.jbcentralConnect": host("admin"),
	"provider.jbcentralDisconnect": host("admin"),
	"provider.jbcentralStartProxy": host("admin"),
	"provider.jbcentralLogin": host("admin"),
	"provider.jbcentralUpdate": host("admin"),
	"provider.jbcentralQuota": host("read"),
	"host.update": host("admin"),
	"settings.update": host("admin"),
	"environment.get": host("admin"),
	"environment.update": host("admin"),

	"feedback.respond": host("write"),
	"feedback.survey": host("read"),
	"feedback.survey.submit": host("write"),
	"client.reportError": shared("read"),
	"history.search": on(
		"read",
		["session", "scope.sessionId"],
		["workspace", "scope.workspaceId"],
		["project", "scope.projectId"],
	),
	"history.repeat": on("write", WORKSPACE_ID, PROJECT_ID, SESSION_ID),
	"repeatHint.report": host("write"),
	"authoring.targets": on("read", WORKSPACE_ID),
	"skill.create": host("admin"),
	"rule.append": host("admin"),
	"search.query": on(
		"read",
		["workspace", "context.workspaceId"],
		["project", "context.projectId"],
	),
	"search.preview": on("read", SESSION_ID),
	"search.text": on("read", ["workspace", "context.workspaceId"], ["project", "context.projectId"]),

	"review.get": on("read", WORKSPACE_ID),
	"review.commentAdd": on("write", WORKSPACE_ID),
	"review.commentUpdate": on("write", WORKSPACE_ID),
	"review.commentDelete": on("write", WORKSPACE_ID),
	"review.fileDone": on("write", WORKSPACE_ID),
	"review.sendComment": on("write", WORKSPACE_ID, SESSION_ID),
	"review.sendBatch": on("write", WORKSPACE_ID, SESSION_ID),
	"review.close": on("write", WORKSPACE_ID),

	"template.list": on("read", WORKSPACE_ID, PROJECT_ID),
	"template.get": on("read", WORKSPACE_ID, PROJECT_ID),
	"template.save": host("admin"),
	"template.delete": host("admin"),

	"mcp.list": on("read", WORKSPACE_ID),
	"mcp.add": host("admin"),
	"mcp.update": host("admin"),
	"mcp.remove": host("admin"),
	"mcp.setUserServer": host("admin"),
	"mcp.setProjectOverride": host("admin"),
	"mcp.setSessionOverride": on("write", WORKSPACE_ID, SESSION_ID),
	"mcp.approve": host("admin"),
	"mcp.revokeToolGrant": host("admin"),
	"mcp.shareWithRepo": host("admin"),
	"mcp.login": host("admin"),
	"mcp.logout": host("admin"),
	"mcp.testConnection": host("admin"),
	"mcp.reconnect": on("execute", WORKSPACE_ID, SESSION_ID),
	"mcp.readOutput": on("read", WORKSPACE_ID, SESSION_ID),
	"mcp.readLog": on("read", WORKSPACE_ID),

	"access.state": host("admin"),
	"access.invite": host("admin"),
	"access.cancelInvite": host("admin"),
	"access.approveJoin": host("admin"),
	"access.denyJoin": host("admin"),
	"access.renamePerson": host("admin"),
	"access.renameDevice": host("admin"),
	"access.setRole": host("admin"),
	"access.revokeDevice": host("admin"),
	"access.removePerson": host("admin"),
	"access.rotateOwnerToken": host("admin"),
	"access.viewToken": on("read", WORKSPACE_ID),
	"access.tailscaleStatus": host("admin"),
	"access.setTailscale": host("admin"),
	"access.relayLink": host("admin"),
	"access.relayUnlink": host("admin"),
	"access.relayUnpair": host("admin"),
	"access.revokeGrant": host("admin"),
	"presence.update": shared("read", SESSION_ID),
	"client.subscribe": shared("read"),

	"push.vapidKey": shared("read"),
	"push.subscribe": shared("read"),
	"push.unsubscribe": shared("read"),
	"push.test": shared("read"),
	"push.openChat": on("read", WORKSPACE_ID, SESSION_ID),
};
