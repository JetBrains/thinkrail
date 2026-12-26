import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { BUILTIN_AGENTS } from "./builtins";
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

// A YAML comment starts at a `#` preceded by whitespace (or at the start of
// the value) in an unquoted scalar; words inside it are not part of the value.
function stripYamlComment(value: string): string {
	const quote = value[0];
	if (quote === '"' || quote === "'") {
		// A comment may follow the closing quote (`- "read" # inspect`);
		// a `#` inside the quotes is part of the value.
		for (let i = 1; i < value.length; i++) {
			if (quote === '"' && value[i] === "\\") i++;
			else if (value[i] === quote && quote === "'" && value[i + 1] === "'") i++;
			else if (value[i] === quote) {
				const rest = value.slice(i + 1).trim();
				return rest === "" || rest.startsWith("#") ? value.slice(0, i + 1) : value;
			}
		}
		return value;
	}
	const hash = value.search(/(^|\s)#/);
	return (hash === -1 ? value : value.slice(0, hash)).trim();
}

function parseNameList(value: string): string[] {
	return value
		.replace(/^\[|\]$/g, "")
		.split(",")
		.map((name) => name.trim().replace(/^["']|["']$/g, ""))
		.filter((name) => name.length > 0);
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
	const listFields = new Map<string, string[]>();
	let listKey: string | undefined;
	for (const line of frontmatter.split(/\r?\n/)) {
		// Blank and comment-only lines neither end a block sequence nor carry
		// a value; skipping them keeps the items after them registered.
		if (!line.trim() || line.trim().startsWith("#")) continue;
		// Only root-level keys register fields. An indented key is nested
		// mapping or block-scalar text (e.g. an example inside
		// `description: |`, or `metadata.disallowed.tools`), and its items
		// must never grant tools or skills; it also ends any open sequence.
		if (/^\s/.test(line) && !/^\s*-\s+/.test(line)) {
			listKey = undefined;
			continue;
		}
		const item = listKey !== undefined ? line.match(/^\s*-\s+(.+?)\s*$/) : null;
		if (item && listKey !== undefined) {
			const name = unquote(stripYamlComment(item[1] ?? ""));
			if (name) listFields.get(listKey)?.push(name);
			continue;
		}
		const separator = line.indexOf(":");
		if (separator <= 0) {
			listKey = undefined;
			continue;
		}
		const key = line.slice(0, separator).trim();
		const value = unquote(stripYamlComment(line.slice(separator + 1).trim()));
		if (key && value) {
			fields.set(key, value);
			listKey = undefined;
		} else if (key) {
			// A key with no inline value may introduce a YAML block sequence
			// (`tools:` followed by `- read` lines). Record its presence so a
			// present-but-empty limit stays distinguishable from an absent one.
			if (!listFields.has(key)) listFields.set(key, []);
			listKey = key;
		}
	}
	const name = fields.get("name");
	const description = fields.get("description");
	const systemPrompt = body.trim();
	if (!name || !description || !systemPrompt) return undefined;

	const thinking = fields.get("thinking");
	const rawMaxTurns = fields.get("max_turns");
	const maxTurns =
		rawMaxTurns !== undefined && /^\d+$/.test(rawMaxTurns) ? Number(rawMaxTurns) : Number.NaN;
	// Block-sequence items are already one name each: keep them as-is instead
	// of joining and re-splitting on commas, which would turn words from a
	// trailing comment (or a comma inside one item) into extra names. Comma
	// splitting is reserved for the inline forms.
	const toolsField = fields.get("tools");
	const tools = toolsField !== undefined ? parseNameList(toolsField) : listFields.get("tools");
	const skillsField = fields.get("skills");
	const skills =
		skillsField !== undefined ? parseNameList(skillsField) : listFields.get("skills");
	const model = fields.get("model");
	return {
		name,
		description,
		source,
		...(filePath !== undefined ? { filePath } : {}),
		...(tools !== undefined ? { tools } : {}),
		...(model !== undefined ? { model } : {}),
		...(thinking !== undefined && isThinkingLevel(thinking) ? { thinking } : {}),
		...(Number.isSafeInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
		...(fields.get("inherit_project_context") === "true" ? { inheritProjectContext: true } : {}),
		...(skills !== undefined ? { skills } : {}),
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
