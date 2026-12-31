import { homedir } from "node:os";
import { join } from "node:path";
import type {
	SubagentDefinitionEntry,
	SubagentDefinitionFile,
	SubagentDefinitions,
	SubagentDraft,
	SubagentFileScope,
	SubagentInspection,
	SubagentProblem,
	SubagentStarters,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { admissionContextFor, previewSubagentDefinition, subagentCatalogEntry } from "../agent";
import { draftAgentDefinition } from "../assist";
import { revealInFileManager, revealItemInFileManager } from "../editors";
import { listProjects } from "../projects";
import { getConfig, updateConfig } from "../settings";
import {
	type AgentDirs,
	type AgentListing,
	agentDirs,
	agentGenerationContext,
	agentStarters,
	authorAgentDraft,
	builtinAgentDraft,
	deleteAgentFile,
	listAgents,
	personalAgentPath,
	readAgentFile,
	readAgentText,
	saveAgentFile,
} from "../subagentFiles";
import { getWorkspace } from "../workspaces";
import { resolveNewChatModel } from "./newChatModel";
import { resolveSubagentCeiling } from "./subagentPolicy";

const STRING_FIELDS = [
	"model",
	"modelTier",
	"modelVendor",
	"thinking",
	"relation",
	"access",
	"ask",
	"report",
] as const;
const NUMBER_FIELDS = ["spawnDepth", "maxTurns", "maxMinutes", "maxPerRequest"] as const;
const FLAG_FIELDS = [
	"backgroundCommands",
	"modelInvocable",
	"inheritProjectContext",
	"extensions",
] as const;
const LIST_FIELDS = ["tools", "relations", "skills", "spawnAgents"] as const;

function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function subagentDraftParam(value: unknown): SubagentDraft {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new CodedError("AGENT_INVALID", "The agent draft is missing");
	const raw = value as Record<string, unknown>;
	const { name, description, systemPrompt } = raw;
	if (
		typeof name !== "string" ||
		typeof description !== "string" ||
		typeof systemPrompt !== "string"
	)
		throw new CodedError("AGENT_INVALID", "An agent needs a name, a description and a prompt");
	const draft: Record<string, unknown> = { name, description, systemPrompt };
	const take = (key: string, valid: boolean) => {
		if (raw[key] === undefined) return;
		if (!valid) throw new CodedError("AGENT_INVALID", `The agent draft's ${key} is malformed`);
		draft[key] = raw[key];
	};
	for (const key of STRING_FIELDS) take(key, typeof raw[key] === "string");
	for (const key of NUMBER_FIELDS) take(key, typeof raw[key] === "number");
	for (const key of FLAG_FIELDS) take(key, typeof raw[key] === "boolean");
	for (const key of LIST_FIELDS)
		take(key, isStringList(raw[key]) || (key === "spawnAgents" && raw[key] === "all"));
	return draft as unknown as SubagentDraft;
}

interface Location {
	dirs: AgentDirs;
	trusted: boolean;
}

function location(workspaceId: string | undefined): Location {
	if (workspaceId === undefined) return { dirs: agentDirs(), trusted: false };
	const ws = getWorkspace(workspaceId);
	const project = listProjects().find((candidate) => candidate.id === ws.projectId);
	const admission = admissionContextFor(
		project,
		ws.skillOverrides ?? {},
		getConfig().otherAgentSkills,
	);
	return { dirs: agentDirs(ws.worktreePath), trusted: admission.piResourceTrusted };
}

function entryOf(listing: AgentListing, trusted: boolean): SubagentDefinitionEntry {
	const status: SubagentDefinitionEntry["status"] = !listing.definition
		? "invalid"
		: listing.source === "project" && !trusted
			? "untrusted"
			: listing.shadowedBy !== undefined
				? "shadowed"
				: "active";
	return {
		...(listing.definition
			? subagentCatalogEntry(listing.definition)
			: { name: listing.name, description: "", source: listing.source }),
		...(listing.filePath !== undefined ? { path: listing.filePath } : {}),
		status,
		...(listing.shadowedBy !== undefined ? { shadowedBy: listing.shadowedBy } : {}),
		problems: listing.problems,
	};
}

export function subagentDefinitions(workspaceId: string | undefined): SubagentDefinitions {
	const { dirs, trusted } = location(workspaceId);
	return {
		agents: listAgents(dirs).map((listing) => entryOf(listing, trusted)),
		personalDir: dirs.personal,
		...(dirs.project[0] !== undefined ? { projectDir: dirs.project[0] } : {}),
		projectTrusted: trusted,
	};
}

export function getSubagentDefinition(params: {
	workspaceId?: string;
	name?: string;
	path?: string;
}): SubagentDefinitionFile {
	if (params.path === undefined) {
		const draft = params.name === undefined ? undefined : builtinAgentDraft(params.name);
		if (!draft) throw new CodedError("RESOURCE_UNAVAILABLE", `No built-in agent "${params.name}"`);
		return { source: "builtin", draft, problems: [] };
	}
	const file = readAgentFile(location(params.workspaceId).dirs, params.path);
	if (file.markdown === undefined)
		return {
			source: file.scope,
			path: file.path,
			problems: file.problem ? [file.problem] : [],
		};
	return {
		source: file.scope,
		path: file.path,
		...(file.version !== undefined ? { version: file.version } : {}),
		...readAgentText(file.markdown),
	};
}

function existingText(dirs: AgentDirs, path: string | undefined): string | undefined {
	if (path === undefined) return undefined;
	try {
		return readAgentFile(dirs, path).markdown;
	} catch {
		return undefined;
	}
}

export async function inspectSubagentDraft(params: {
	workspaceId?: string;
	draft: SubagentDraft;
	path?: string;
}): Promise<SubagentInspection> {
	const { dirs } = location(params.workspaceId);
	const { definition, problems } = authorAgentDraft(params.draft, existingText(dirs, params.path));
	if (!definition) return { problems };
	const parent = (await resolveNewChatModel({})).model;
	const preview = await previewSubagentDefinition(definition, {
		...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
		...(parent ? { parent: { provider: parent.provider, id: parent.id } } : {}),
	});
	return { problems, preview };
}

export function saveSubagentDefinition(params: {
	workspaceId?: string;
	scope: SubagentFileScope;
	draft: SubagentDraft;
	path?: string;
	expectedVersion?: string;
}): { path: string; version: string; problems: SubagentProblem[] } {
	const { dirs } = location(params.workspaceId);
	const saved = saveAgentFile(dirs, {
		scope: params.scope,
		draft: params.draft,
		...(params.path !== undefined ? { path: params.path } : {}),
		...(params.expectedVersion !== undefined ? { expectedVersion: params.expectedVersion } : {}),
	});
	const from = saved.renamedFrom;
	const disabled = getConfig().disabledSubagents;
	if (from !== undefined && disabled.includes(from)) {
		const to = params.draft.name.trim();
		updateConfig({
			disabledSubagents: [...new Set(disabled.map((name) => (name === from ? to : name)))],
		});
	}
	return { path: saved.path, version: saved.version, problems: [] };
}

export function deleteSubagentDefinition(params: {
	workspaceId?: string;
	path: string;
	expectedVersion?: string;
}): { ok: true } {
	deleteAgentFile(location(params.workspaceId).dirs, params.path, params.expectedVersion);
	return { ok: true };
}

function allowanceText(workspaceId: string | undefined): string {
	const ceiling = resolveSubagentCeiling(
		getConfig(),
		workspaceId === undefined ? undefined : getWorkspace(workspaceId),
	);
	return [
		`access up to ${ceiling.access}`,
		`subagents start at most ${ceiling.maxDepth} levels down`,
		`background commands ${ceiling.backgroundCommands ? "allowed" : "off"}`,
	].join("; ");
}

export async function generateSubagentDraft(params: {
	workspaceId?: string;
	description: string;
}): Promise<{ draft?: SubagentDraft; problems: SubagentProblem[] }> {
	const { dirs } = location(params.workspaceId);
	const agents = listAgents(dirs).flatMap((listing) =>
		listing.definition ? [{ name: listing.name, description: listing.definition.description }] : [],
	);
	const text = await draftAgentDefinition({
		description: params.description,
		allowance: allowanceText(params.workspaceId),
		agents,
		...agentGenerationContext(),
	});
	if (text === null)
		throw new Error("No draft came back: no model is available, or it did not answer in time");
	const read = readAgentText(text);
	const taken = read.draft && agents.some((agent) => agent.name === read.draft?.name);
	return {
		...read,
		problems: [
			...read.problems,
			...(taken && read.draft
				? [
						{
							code: "name-taken" as const,
							key: "name",
							value: read.draft.name,
							message: `An agent is already called "${read.draft.name}".`,
						},
					]
				: []),
		],
	};
}

function claudeDir(): string {
	return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

export function subagentStarters(workspaceId: string | undefined): SubagentStarters {
	return agentStarters(location(workspaceId).dirs.cwd, claudeDir());
}

export function revealSubagent(path: string | undefined): { ok: true } {
	const target = personalAgentPath(agentDirs(), path);
	if (path === undefined) revealInFileManager(target);
	else revealItemInFileManager(target);
	return { ok: true };
}
