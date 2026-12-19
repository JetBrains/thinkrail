import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { BUILTIN_AGENTS } from "./builtins";
import { MODEL_TIERS, type ModelTier, type ModelVendorPreference } from "./modelTiers";
import {
	ACCESS_LEVELS,
	type Access,
	ASK_LEVELS,
	type Ask,
	RELATIONS,
	type Relation,
	type RelationSetting,
} from "./profile";
import { isThinkingLevel } from "./thinking";

export interface AgentDefinition {
	name: string;
	description: string;
	source: "builtin" | "personal" | "project";
	filePath?: string;
	tools?: string[];
	model?: string;
	thinking?: ThinkingLevel;
	maxTurns?: number;
	maxMinutes?: number;
	relation?: RelationSetting;
	relations?: Relation[];
	access?: Access;
	ask?: Ask;
	spawnDepth?: number;
	spawnAgents?: "all" | string[];
	backgroundCommands?: boolean;
	modelTier?: ModelTier;
	modelVendor?: ModelVendorPreference;
	maxPerRequest?: number;
	modelInvocable?: boolean;
	report?: "findings";
	inheritProjectContext?: boolean;
	skills?: string[];
	extensions?: boolean;
	systemPrompt: string;
}

function unquote(value: string): string {
	const first = value[0];
	return (first === '"' || first === "'") && value.length >= 2 && value.endsWith(first)
		? value.slice(1, -1).trim()
		: value;
}

function parseNameList(value: string): string[] {
	return value
		.replace(/^\[|\]$/g, "")
		.split(",")
		.map((name) => name.trim().replace(/^["']|["']$/g, ""))
		.filter((name) => name.length > 0);
}

export const MAX_MINUTES_LIMIT = 10_080;

function oneOf<T extends string>(levels: readonly T[], value: string, fallback: T): T {
	return levels.find((level) => level === value) ?? fallback;
}

function wholePositive(value: string | undefined): number | undefined {
	return value !== undefined &&
		/^\d+$/.test(value) &&
		Number.isSafeInteger(Number(value)) &&
		Number(value) > 0
		? Number(value)
		: undefined;
}

function relationList(value: string): Relation[] {
	const listed = parseNameList(value).map((name) => oneOf<Relation>(RELATIONS, name, "worker"));
	return listed.length > 0 ? [...new Set(listed)] : ["worker"];
}

function modelFields(fields: Map<string, string>): Partial<AgentDefinition> {
	const tier = fields.get("model_tier");
	const vendor = fields.get("model_vendor");
	const maxPerRequest = wholePositive(fields.get("max_per_request"));
	const modelTier = MODEL_TIERS.find((candidate) => candidate === tier);
	return {
		...(modelTier !== undefined ? { modelTier } : {}),
		...(vendor === "other" ? { modelVendor: "other" } : {}),
		...(maxPerRequest !== undefined ? { maxPerRequest } : {}),
		...(fields.get("model_invocable") === "false" ? { modelInvocable: false } : {}),
		...(fields.get("report") === "findings" ? { report: "findings" } : {}),
	};
}

function capabilityFields(fields: Map<string, string>): Partial<AgentDefinition> {
	const relation = fields.get("relation");
	const relations = fields.get("relations");
	const access = fields.get("access");
	const ask = fields.get("ask");
	const spawnDepth = fields.get("spawn_depth");
	const spawnAgents = fields.get("spawn_agents");
	const background = fields.get("background_commands");
	const rawMinutes = fields.get("max_minutes");
	const minutes =
		rawMinutes !== undefined && /^\d+(?:\.\d+)?$/.test(rawMinutes)
			? Number(rawMinutes)
			: Number.NaN;
	return {
		...(relation !== undefined
			? { relation: relation === "auto" ? "auto" : oneOf(RELATIONS, relation, "worker") }
			: {}),
		...(relations !== undefined ? { relations: relationList(relations) } : {}),
		...(access !== undefined ? { access: oneOf(ACCESS_LEVELS, access, "read-only") } : {}),
		...(ask !== undefined ? { ask: oneOf(ASK_LEVELS, ask, "none") } : {}),
		...(spawnDepth !== undefined
			? {
					spawnDepth:
						Number.isSafeInteger(Number(spawnDepth)) && /^\d+$/.test(spawnDepth)
							? Number(spawnDepth)
							: 0,
				}
			: {}),
		...(spawnAgents !== undefined
			? {
					spawnAgents:
						spawnAgents === "all" || spawnAgents === "*" ? "all" : parseNameList(spawnAgents),
				}
			: {}),
		...(background !== undefined ? { backgroundCommands: background === "true" } : {}),
		...(Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_MINUTES_LIMIT
			? { maxMinutes: minutes }
			: {}),
	};
}

export function parseAgentDefinition(
	markdown: string,
	source: AgentDefinition["source"],
	filePath?: string,
): AgentDefinition | undefined {
	const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!match) return undefined;
	const [, frontmatter = "", body = ""] = match;
	const fields = new Map<string, string>();
	for (const line of frontmatter.split(/\r?\n/)) {
		const separator = line.indexOf(":");
		if (separator <= 0) continue;
		const key = line.slice(0, separator).trim();
		const value = unquote(line.slice(separator + 1).trim());
		if (key && value) fields.set(key, value);
	}
	const name = fields.get("name");
	const description = fields.get("description");
	const systemPrompt = body.trim();
	if (!name || !description || !systemPrompt) return undefined;

	const thinking = fields.get("thinking");
	const rawMaxTurns = fields.get("max_turns");
	const maxTurns =
		rawMaxTurns !== undefined && /^\d+$/.test(rawMaxTurns) ? Number(rawMaxTurns) : Number.NaN;
	const tools = fields.get("tools");
	const skills = fields.get("skills");
	const model = fields.get("model");
	return {
		name,
		description,
		source,
		...(filePath !== undefined ? { filePath } : {}),
		...(tools !== undefined ? { tools: parseNameList(tools) } : {}),
		...(model !== undefined ? { model } : {}),
		...(thinking !== undefined && isThinkingLevel(thinking) ? { thinking } : {}),
		...(Number.isSafeInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
		...capabilityFields(fields),
		...modelFields(fields),
		...(fields.get("inherit_project_context") === "true" ? { inheritProjectContext: true } : {}),
		...(skills !== undefined ? { skills: parseNameList(skills) } : {}),
		...(fields.get("extensions") === "true" ? { extensions: true } : {}),
		systemPrompt,
	};
}

function readDefinitionDir(dir: string, source: AgentDefinition["source"]): AgentDefinition[] {
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		return [];
	}
	const definitions: AgentDefinition[] = [];
	for (const file of files.filter((name) => name.endsWith(".md")).sort()) {
		const filePath = join(dir, file);
		try {
			const parsed = parseAgentDefinition(readFileSync(filePath, "utf8"), source, filePath);
			if (parsed) definitions.push(parsed);
		} catch {}
	}
	return definitions;
}

export interface DiscoverOptions {
	cwd: string;
	agentDir: string;
	includeProject: boolean;
}

export function discoverAgentDefinitions(options: DiscoverOptions): AgentDefinition[] {
	const layers: AgentDefinition[][] = [
		[...BUILTIN_AGENTS],
		readDefinitionDir(join(options.agentDir, "agents"), "personal"),
		...(options.includeProject
			? [
					readDefinitionDir(join(options.cwd, CONFIG_DIR_NAME, "agents"), "project"),
					readDefinitionDir(join(options.cwd, ".agents", "agents"), "project"),
				]
			: []),
	];
	const byName = new Map<string, AgentDefinition>();
	for (const layer of layers) {
		for (const definition of layer) {
			if (!byName.has(definition.name)) byName.set(definition.name, definition);
		}
	}
	return [...byName.values()];
}
