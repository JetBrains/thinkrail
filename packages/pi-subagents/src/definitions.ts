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
// the value) outside any quoted scalar; words inside it are not part of the
// value, and a `#` inside quotes (e.g. `[read, "write # disabled"]`) is.
function stripYamlComment(value: string): string {
	let quote: string | undefined;
	for (let i = 0; i < value.length; i++) {
		const char = value[i] ?? "";
		if (quote === '"') {
			if (char === "\\") i++;
			else if (char === '"') quote = undefined;
		} else if (quote === "'") {
			if (char === "'" && value[i + 1] === "'") i++;
			else if (char === "'") quote = undefined;
		} else if ((char === '"' || char === "'") && (i === 0 || /[\s\[,]/.test(value[i - 1] ?? ""))) {
			quote = char;
		} else if (char === "#" && (i === 0 || /\s/.test(value[i - 1] ?? ""))) {
			return value.slice(0, i).trim();
		}
	}
	return value.trim();
}

function parseNameList(value: string): string[] {
	const inner = value.replace(/^\[|\]$/g, "");
	const names: string[] = [];
	let current = "";
	let quote: string | undefined;
	for (let i = 0; i < inner.length; i++) {
		const char = inner[i] ?? "";
		if (quote === '"') {
			current += char;
			if (char === "\\" && i + 1 < inner.length) current += inner[++i];
			else if (char === '"') quote = undefined;
		} else if (quote === "'") {
			current += char;
			if (char === "'" && inner[i + 1] === "'") current += inner[++i];
			else if (char === "'") quote = undefined;
		} else if ((char === '"' || char === "'") && current.trim() === "") {
			quote = char;
			current += char;
		} else if (char === ",") {
			names.push(current);
			current = "";
		} else {
			current += char;
		}
	}
	names.push(current);
	return names
		.map((name) => unquote(name.trim()).replace(/^[\"']|[\"']$/g, ""))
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
	const lines = frontmatter.split(/\r?\n/);
	const indentOf = (line: string) => line.length - line.trimStart().length;
	// The root mapping may be uniformly indented (`  name: reader`); its
	// indent is the first content line's. Keys deeper than that are nested
	// mapping or block-scalar text and never register fields, so an example
	// inside `description: |` or `metadata.disallowed.tools` cannot grant
	// tools, while a uniformly indented personal definition still parses
	// and keeps its precedence over a same-named project agent.
	const firstContent = lines.find((line) => line.trim() && !line.trim().startsWith("#"));
	const rootIndent = firstContent === undefined ? 0 : indentOf(firstContent);
	let listKey: string | undefined;
	let itemIndent: number | undefined;
	let pendingDashIndent: number | undefined;
	let blockScalar = false;
	const endSequence = () => {
		listKey = undefined;
		itemIndent = undefined;
		pendingDashIndent = undefined;
	};
	for (const line of lines) {
		// Blank and comment-only lines neither end a block sequence nor carry
		// a value; skipping them keeps the items after them registered.
		if (!line.trim() || line.trim().startsWith("#")) continue;
		const indent = indentOf(line);
		const trimmed = line.trim();
		// Block-scalar content is indented past its key; it is description
		// text, never fields or sequence items.
		if (blockScalar && indent > rootIndent) continue;
		blockScalar = false;
		const dash = trimmed === "-" || trimmed.startsWith("- ") ? trimmed.slice(1).trim() : undefined;
		if (dash !== undefined && listKey !== undefined && indent >= rootIndent) {
			if (itemIndent === undefined) itemIndent = indent;
			// A dash deeper than the sequence's items is nested data under
			// the previous item (or block-scalar text), never a name itself;
			// a shallower one ends the sequence.
			if (indent > itemIndent) continue;
			if (indent < itemIndent) {
				endSequence();
				continue;
			}
			pendingDashIndent = undefined;
			const name = unquote(stripYamlComment(dash));
			if (!name) {
				// `- # comment` with the name on the next, deeper line.
				pendingDashIndent = indent;
			} else if (!/^[\w-]+:(\s|$)/.test(name) && name !== "|" && name !== ">") {
				// A mapping or block-scalar item is not a name; its nested
				// lines are skipped by the depth rules above.
				listFields.get(listKey)?.push(name);
			}
			continue;
		}
		if (indent > rootIndent) {
			// Indented non-item line: a pending item's continuation name, a
			// nested mapping, or scalar text. A mapping where a sequence was
			// expected (`tools:` then `  disallowed:`) ends the sequence so
			// its nested items cannot register as names.
			if (pendingDashIndent !== undefined && indent > pendingDashIndent && listKey !== undefined) {
				const name = unquote(stripYamlComment(trimmed));
				if (name && !/^[\w-]+:(\s|$)/.test(name)) listFields.get(listKey)?.push(name);
				pendingDashIndent = undefined;
			} else if (listKey !== undefined && (itemIndent === undefined || indent <= itemIndent)) {
				endSequence();
			}
			continue;
		}
		const separator = trimmed.indexOf(":");
		if (separator <= 0) {
			endSequence();
			continue;
		}
		const key = trimmed.slice(0, separator).trim();
		const value = unquote(stripYamlComment(trimmed.slice(separator + 1).trim()));
		if (key && /^[|>][+-]?\d*$/.test(value)) {
			fields.set(key, value);
			endSequence();
			blockScalar = true;
		} else if (key && value) {
			fields.set(key, value);
			endSequence();
		} else if (key) {
			// A key with no inline value may introduce a YAML block sequence
			// (`tools:` followed by `- read` lines). Record its presence so a
			// present-but-empty limit stays distinguishable from an absent one.
			if (!listFields.has(key)) listFields.set(key, []);
			endSequence();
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
