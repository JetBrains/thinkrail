import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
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
import { isThinkingLevel, THINKING_LEVELS } from "./thinking";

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

export type AgentProblemCode =
	| "no-frontmatter"
	| "missing-name"
	| "missing-description"
	| "missing-prompt"
	| "invalid-value"
	| "reserved-value"
	| "too-large"
	| "unreadable"
	| "name-format"
	| "name-taken"
	| "round-trip";

export interface AgentProblem {
	code: AgentProblemCode;
	key?: string;
	value?: string;
	message: string;
}

export interface AgentInspection {
	definition?: AgentDefinition;
	problems: AgentProblem[];
}

export const MAX_MINUTES_LIMIT = 10_080;
export const MAX_AGENT_FILE_BYTES = 256 * 1024;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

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

function wholePositive(value: string): number | undefined {
	return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0
		? Number(value)
		: undefined;
}

export function frontmatterFields(frontmatter: string): Map<string, string> {
	const fields = new Map<string, string>();
	for (const line of frontmatter.split(/\r?\n/)) {
		const separator = line.indexOf(":");
		if (separator <= 0) continue;
		const key = line.slice(0, separator).trim();
		const value = unquote(line.slice(separator + 1).trim());
		if (key && value) fields.set(key, value);
	}
	return fields;
}

class FieldReader {
	readonly problems: AgentProblem[] = [];
	readonly #fields: Map<string, string>;

	constructor(fields: Map<string, string>) {
		this.#fields = fields;
	}

	get(key: string): string | undefined {
		return this.#fields.get(key);
	}

	invalid(key: string, value: string, outcome: string): void {
		this.problems.push({
			code: "invalid-value",
			key,
			value,
			message: `${key}: "${value}" is not a valid value; ${outcome}.`,
		});
	}

	reserved(key: string, value: string, outcome: string): void {
		this.problems.push({
			code: "reserved-value",
			key,
			value,
			message: `${key}: "${value}" is not available in this version; ${outcome}.`,
		});
	}

	oneOf<T extends string>(key: string, levels: readonly T[]): T | undefined {
		const value = this.get(key);
		if (value === undefined) return undefined;
		const match = levels.find((level) => level === value);
		if (match === undefined) this.invalid(key, value, `use ${levels.join(", ")}; it is ignored`);
		return match;
	}

	flag(key: string, ignored: string): boolean | undefined {
		const value = this.get(key);
		if (value === undefined) return undefined;
		if (value === "true") return true;
		if (value === "false") return false;
		this.invalid(key, value, `use true or false; ${ignored}`);
		return undefined;
	}

	whole(key: string, outcome = "it is ignored"): number | undefined {
		const value = this.get(key);
		if (value === undefined) return undefined;
		const number = wholePositive(value);
		if (number === undefined) this.invalid(key, value, `use a whole number above 0; ${outcome}`);
		return number;
	}
}

function relationSetting(reader: FieldReader): RelationSetting | undefined {
	const value = reader.get("relation");
	if (value === undefined) return undefined;
	if (value === "auto") return "auto";
	const match = RELATIONS.find((relation) => relation === value);
	if (match) return match;
	if (value === "peer")
		reader.reserved("relation", value, "a chat starts a peer itself; this agent runs as a worker");
	else reader.invalid("relation", value, "use worker, fork or auto; it runs as a worker");
	return "worker";
}

function relationList(reader: FieldReader): Relation[] | undefined {
	const value = reader.get("relations");
	if (value === undefined) return undefined;
	const names = parseNameList(value);
	const listed = names.map((name) => {
		const match = RELATIONS.find((relation) => relation === name);
		if (match) return match;
		if (name === "peer")
			reader.reserved("relations", name, "a chat starts a peer itself; it counts as worker");
		else reader.invalid("relations", name, "use worker or fork; it counts as worker");
		return "worker" as const;
	});
	return listed.length > 0 ? [...new Set(listed)] : ["worker"];
}

function accessLevel(reader: FieldReader): Access | undefined {
	const value = reader.get("access");
	if (value === undefined) return undefined;
	const match = ACCESS_LEVELS.find((level) => level === value);
	if (match) return match;
	if (value === "isolated") reader.reserved("access", value, "it runs read-only");
	else reader.invalid("access", value, "use read-only, verify or edit; it runs read-only");
	return "read-only";
}

function askLevel(reader: FieldReader): Ask | undefined {
	const value = reader.get("ask");
	if (value === undefined) return undefined;
	const match = ASK_LEVELS.find((level) => level === value);
	if (!match) reader.invalid("ask", value, "use none, parent or user; it never asks");
	return match ?? "none";
}

function spawnDepth(reader: FieldReader): number | undefined {
	const value = reader.get("spawn_depth");
	if (value === undefined) return undefined;
	if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
	reader.invalid("spawn_depth", value, "use a whole number; it starts no subagents");
	return 0;
}

function maxMinutes(reader: FieldReader): number | undefined {
	const value = reader.get("max_minutes");
	if (value === undefined) return undefined;
	const minutes = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
	if (Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_MINUTES_LIMIT) return minutes;
	reader.invalid(
		"max_minutes",
		value,
		`use a number from above 0 to ${MAX_MINUTES_LIMIT}; it is ignored`,
	);
	return undefined;
}

function thinkingLevel(reader: FieldReader): ThinkingLevel | undefined {
	const value = reader.get("thinking");
	if (value === undefined) return undefined;
	if (isThinkingLevel(value)) return value;
	reader.invalid("thinking", value, `use ${THINKING_LEVELS.join(", ")}; it is ignored`);
	return undefined;
}

function optional<K extends keyof AgentDefinition>(
	key: K,
	value: AgentDefinition[K] | undefined,
): Partial<AgentDefinition> {
	return value === undefined ? {} : ({ [key]: value } as Partial<AgentDefinition>);
}

function readDefinition(
	reader: FieldReader,
	name: string,
	description: string,
	systemPrompt: string,
	source: AgentDefinition["source"],
	filePath: string | undefined,
): AgentDefinition {
	const tools = reader.get("tools");
	const skills = reader.get("skills");
	const spawnAgents = reader.get("spawn_agents");
	const modelVendor = reader.get("model_vendor");
	const report = reader.get("report");
	if (modelVendor !== undefined && modelVendor !== "other")
		reader.invalid("model_vendor", modelVendor, "use other; it is ignored");
	if (report !== undefined && report !== "findings")
		reader.invalid("report", report, "use findings; the agent reports in prose");
	const modelInvocable = reader.flag("model_invocable", "the chat's agent may start it");
	const inheritProjectContext = reader.flag("inherit_project_context", "it is ignored");
	const extensions = reader.flag("extensions", "it is ignored");
	return {
		name,
		description,
		source,
		...optional("filePath", filePath),
		...optional("tools", tools === undefined ? undefined : parseNameList(tools)),
		...optional("model", reader.get("model")),
		...optional("thinking", thinkingLevel(reader)),
		...optional("maxTurns", reader.whole("max_turns")),
		...optional("relation", relationSetting(reader)),
		...optional("relations", relationList(reader)),
		...optional("access", accessLevel(reader)),
		...optional("ask", askLevel(reader)),
		...optional("spawnDepth", spawnDepth(reader)),
		...optional(
			"spawnAgents",
			spawnAgents === undefined
				? undefined
				: spawnAgents === "all" || spawnAgents === "*"
					? "all"
					: parseNameList(spawnAgents),
		),
		...optional(
			"backgroundCommands",
			reader.get("background_commands") === undefined
				? undefined
				: (reader.flag("background_commands", "they stay off") ?? false),
		),
		...optional("maxMinutes", maxMinutes(reader)),
		...optional("modelTier", reader.oneOf<ModelTier>("model_tier", MODEL_TIERS)),
		...optional("modelVendor", modelVendor === "other" ? "other" : undefined),
		...optional("maxPerRequest", reader.whole("max_per_request")),
		...optional("modelInvocable", modelInvocable === false ? false : undefined),
		...optional("report", report === "findings" ? "findings" : undefined),
		...optional("inheritProjectContext", inheritProjectContext === true ? true : undefined),
		...optional("skills", skills === undefined ? undefined : parseNameList(skills)),
		...optional("extensions", extensions === true ? true : undefined),
		systemPrompt,
	};
}

export function inspectAgentDefinition(
	markdown: string,
	source: AgentDefinition["source"] = "personal",
	filePath?: string,
): AgentInspection {
	const match = markdown.match(FRONTMATTER);
	if (!match)
		return {
			problems: [
				{
					code: "no-frontmatter",
					message: "The file has no frontmatter block between two --- lines.",
				},
			],
		};
	const [, frontmatter = "", body = ""] = match;
	const reader = new FieldReader(frontmatterFields(frontmatter));
	const name = reader.get("name");
	const description = reader.get("description");
	const systemPrompt = body.trim();
	const missing: AgentProblem[] = [
		...(name ? [] : [{ code: "missing-name" as const, key: "name", message: "name is missing." }]),
		...(description
			? []
			: [
					{
						code: "missing-description" as const,
						key: "description",
						message: "description is missing.",
					},
				]),
		...(systemPrompt
			? []
			: [
					{
						code: "missing-prompt" as const,
						message: "The prompt after the frontmatter is empty.",
					},
				]),
	];
	if (!name || !description || !systemPrompt) return { problems: missing };
	const definition = readDefinition(reader, name, description, systemPrompt, source, filePath);
	return { definition, problems: reader.problems };
}

export function parseAgentDefinition(
	markdown: string,
	source: AgentDefinition["source"],
	filePath?: string,
): AgentDefinition | undefined {
	return inspectAgentDefinition(markdown, source, filePath).definition;
}

export interface DiscoverOptions {
	cwd: string;
	agentDir: string;
	includeProject: boolean;
}

export type AgentFileSource = Exclude<AgentDefinition["source"], "builtin">;

export interface AgentDefinitionDir {
	source: AgentFileSource;
	dir: string;
}

export function agentDefinitionDirs(options: DiscoverOptions): AgentDefinitionDir[] {
	return [
		{ source: "personal", dir: join(options.agentDir, "agents") },
		...(options.includeProject
			? [
					{ source: "project" as const, dir: join(options.cwd, CONFIG_DIR_NAME, "agents") },
					{ source: "project" as const, dir: join(options.cwd, ".agents", "agents") },
				]
			: []),
	];
}

/** A definition file as read; `markdown` is absent when the file could not be read. */
export interface AgentFile {
	source: AgentFileSource;
	filePath: string;
	markdown?: string;
	problem?: AgentProblem;
}

export const TOO_LARGE_PROBLEM: AgentProblem = {
	code: "too-large",
	message: `The file is larger than ${MAX_AGENT_FILE_BYTES / 1024} KiB.`,
};

function readDefinitionDir({ source, dir }: AgentDefinitionDir): AgentFile[] {
	let files: string[];
	try {
		files = readdirSync(dir);
	} catch {
		return [];
	}
	return files
		.filter((name) => name.endsWith(".md"))
		.sort()
		.map((file) => {
			const filePath = join(dir, file);
			try {
				if (statSync(filePath).size > MAX_AGENT_FILE_BYTES)
					return { source, filePath, problem: TOO_LARGE_PROBLEM };
				return { source, filePath, markdown: readFileSync(filePath, "utf8") };
			} catch {
				return {
					source,
					filePath,
					problem: { code: "unreadable", message: "The file could not be read." },
				};
			}
		});
}

export interface AgentListing {
	name: string;
	source: AgentDefinition["source"];
	filePath?: string;
	definition?: AgentDefinition;
	problems: AgentProblem[];
	/** The source of the same-named definition that loads instead of this one. */
	shadowedBy?: AgentDefinition["source"];
}

function fileStem(filePath: string): string {
	return basename(filePath).replace(/\.md$/, "");
}

export function listAgentDefinitions(files: readonly AgentFile[]): AgentListing[] {
	const winners = new Map<string, AgentDefinition["source"]>();
	const claim = (name: string, source: AgentDefinition["source"]) => {
		const winner = winners.get(name);
		if (winner === undefined) winners.set(name, source);
		return winner;
	};
	const builtins: AgentListing[] = BUILTIN_AGENTS.map((definition) => {
		claim(definition.name, "builtin");
		return { name: definition.name, source: "builtin", definition, problems: [] };
	});
	const listed = files.map((file): AgentListing => {
		const base = { source: file.source, filePath: file.filePath };
		if (file.markdown === undefined)
			return {
				...base,
				name: fileStem(file.filePath),
				problems: file.problem ? [file.problem] : [],
			};
		const { definition, problems } = inspectAgentDefinition(
			file.markdown,
			file.source,
			file.filePath,
		);
		if (!definition) {
			const match = file.markdown.match(FRONTMATTER);
			const named = match ? frontmatterFields(match[1] ?? "").get("name") : undefined;
			return { ...base, name: named ?? fileStem(file.filePath), problems };
		}
		const shadowedBy = claim(definition.name, file.source);
		return {
			...base,
			name: definition.name,
			definition,
			problems,
			...(shadowedBy !== undefined ? { shadowedBy } : {}),
		};
	});
	return [...builtins, ...listed];
}

export function discoverAgentDefinitions(options: DiscoverOptions): AgentDefinition[] {
	return listAgentDefinitions(agentDefinitionDirs(options).flatMap(readDefinitionDir)).flatMap(
		(listing) =>
			listing.definition && listing.shadowedBy === undefined ? [listing.definition] : [],
	);
}
