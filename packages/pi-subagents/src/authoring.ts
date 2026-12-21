import {
	type AgentDefinition,
	type AgentProblem,
	inspectAgentDefinition,
	MAX_MINUTES_LIMIT,
} from "./definitions";
import { THINKING_LEVELS } from "./thinking";

/** A definition as the user edits it: every frontmatter key plus the prompt, without where it lives. */
export type AgentDraft = Omit<AgentDefinition, "source" | "filePath">;

export const AGENT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

type DraftField = Exclude<keyof AgentDraft, "systemPrompt">;

const KEYS: readonly (readonly [string, DraftField])[] = [
	["name", "name"],
	["description", "description"],
	["tools", "tools"],
	["model", "model"],
	["model_tier", "modelTier"],
	["model_vendor", "modelVendor"],
	["thinking", "thinking"],
	["relation", "relation"],
	["relations", "relations"],
	["access", "access"],
	["ask", "ask"],
	["spawn_depth", "spawnDepth"],
	["spawn_agents", "spawnAgents"],
	["background_commands", "backgroundCommands"],
	["max_turns", "maxTurns"],
	["max_minutes", "maxMinutes"],
	["max_per_request", "maxPerRequest"],
	["model_invocable", "modelInvocable"],
	["report", "report"],
	["inherit_project_context", "inheritProjectContext"],
	["skills", "skills"],
	["extensions", "extensions"],
];

const KNOWN_KEYS = new Set(KEYS.map(([key]) => key));

export function agentNameProblem(name: string): AgentProblem | undefined {
	return AGENT_NAME_PATTERN.test(name)
		? undefined
		: {
				code: "name-format",
				key: "name",
				value: name,
				message:
					"Use 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit.",
			};
}

export function draftOf(definition: AgentDefinition): AgentDraft {
	const { source: _source, filePath: _filePath, ...draft } = definition;
	return draft;
}

function list(values: readonly string[] | undefined): string[] | undefined {
	return values === undefined
		? undefined
		: [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}

function oneLine(value: string): string {
	return value.replace(/\s*\r?\n\s*/g, " ").trim();
}

export function normalizeDraft(draft: AgentDraft): AgentDraft {
	const model = draft.model?.trim();
	const relations = list(draft.relations) as AgentDraft["relations"];
	const spawnAgents = draft.spawnAgents === "all" ? "all" : list(draft.spawnAgents);
	const clean: AgentDraft = {
		...draft,
		name: draft.name.trim(),
		description: oneLine(draft.description),
		systemPrompt: draft.systemPrompt.trim(),
	};
	const set = <K extends keyof AgentDraft>(key: K, value: AgentDraft[K] | undefined) => {
		if (value === undefined) delete clean[key];
		else clean[key] = value;
	};
	set("model", model ? model : undefined);
	set("tools", list(draft.tools));
	set("skills", list(draft.skills));
	set("relations", relations && relations.length > 0 ? relations : undefined);
	set("spawnAgents", spawnAgents);
	set("modelInvocable", draft.modelInvocable === false ? false : undefined);
	set("inheritProjectContext", draft.inheritProjectContext === true ? true : undefined);
	set("extensions", draft.extensions === true ? true : undefined);
	return clean;
}

function scalar(value: string): string {
	const text = oneLine(value);
	const plain = !/^["'[{>|*&!%@`#]|^- /.test(text) && !/:\s|\s#|:$/.test(text) && text.length > 0;
	if (plain) return text;
	return text.includes('"') && !text.includes("'") ? `'${text}'` : `"${text}"`;
}

function listValue(values: readonly string[]): string {
	return values.length === 0 ? "[]" : values.join(", ");
}

function fieldValue(draft: AgentDraft, field: DraftField): string | undefined {
	const value = draft[field];
	if (value === undefined) return undefined;
	if (Array.isArray(value)) return listValue(value);
	if (typeof value === "string") return scalar(value);
	return String(value);
}

function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

const FRONTMATTER = /^---(\r?\n)([\s\S]*?)\r?\n---\r?\n?/;

function keyOf(line: string): string | undefined {
	const separator = line.indexOf(":");
	return separator > 0 ? line.slice(0, separator).trim() : undefined;
}

function mergeLines(existing: readonly string[], values: ReadonlyMap<string, string>): string[] {
	const lines: string[] = [];
	const written = new Set<string>();
	let dropping = false;
	for (const line of existing) {
		if (dropping && line.trim() !== "" && /^(\s|-(\s|$))/.test(line)) continue;
		dropping = false;
		const key = keyOf(line);
		if (key === undefined || !KNOWN_KEYS.has(key)) {
			lines.push(line);
			continue;
		}
		dropping = !/^\s/.test(line);
		if (written.has(key)) continue;
		written.add(key);
		const value = values.get(key);
		if (value !== undefined) lines.push(`${key}: ${value}`);
	}
	for (const [key, value] of values) if (!written.has(key)) lines.push(`${key}: ${value}`);
	return lines;
}

export function formatAgentDefinition(draft: AgentDraft, existing?: string): string {
	const values = new Map<string, string>();
	for (const [key, field] of KEYS) {
		const value = fieldValue(draft, field);
		if (value !== undefined) values.set(key, value);
	}
	const match = existing?.match(FRONTMATTER);
	const eol = match?.[1] ?? "\n";
	const lines = mergeLines(match ? (match[2] ?? "").split(/\r?\n/) : [], values);
	return ["---", ...lines, "---", "", draft.systemPrompt.trim(), ""].join(eol);
}

export interface AgentAuthoring {
	markdown: string;
	definition?: AgentDefinition;
	problems: AgentProblem[];
}

export function authorAgentDefinition(draft: AgentDraft, existing?: string): AgentAuthoring {
	const clean = normalizeDraft(draft);
	const markdown = formatAgentDefinition(clean, existing);
	const { definition, problems } = inspectAgentDefinition(markdown);
	if (!definition) return { markdown, problems };
	const reported = new Set(problems.map((problem) => problem.key));
	const drift: AgentProblem[] = KEYS.filter(
		([key, field]) => !reported.has(key) && !sameValue(clean[field], definition[field]),
	).map(([key]) => ({
		code: "round-trip",
		key,
		message: `${key} cannot be written so that it reads back the same.`,
	}));
	const prompt: AgentProblem[] =
		definition.systemPrompt === clean.systemPrompt
			? []
			: [
					{
						code: "round-trip",
						message: "The prompt cannot be written so that it reads back the same.",
					},
				];
	return { markdown, definition, problems: [...problems, ...drift, ...prompt] };
}

export function describeAgentSchema(): string {
	return `An agent definition is a Markdown file: YAML-like frontmatter between two --- lines, one "key: value" per line (lists are comma-separated on one line), then the agent's system prompt as the body.
Keys:
- name (required): 1 to 64 lowercase letters, digits and hyphens.
- description (required, one line): when the chat should use this agent and what it returns.
- tools: the tools it may use, e.g. read, grep, find, ls, bash, edit, write, web_search, fetch_content, spec_search, spec_grep, spec_get, spec_graph, write_plan, clone_repo. Absent = the default tools.
- access: read-only | verify (read-only plus the project's check commands) | isolated (edits in its own git worktree, applied after review) | edit. Absent = inferred from tools.
- relation: worker (fresh context) | fork (starts from the parent's conversation) | auto (fork from a chat, worker below). Default worker.
- relations: the relations a call may choose, e.g. worker.
- ask: none | parent | user (who it may ask when unsure). Default none.
- spawn_depth: how many levels of subagents it may start. Default 0.
- spawn_agents: the agents it may start, comma-separated, or all.
- background_commands: true | false (long-running commands such as dev servers; needs edit). Default false.
- max_turns: whole number of turns. max_minutes: minutes, up to ${MAX_MINUTES_LIMIT}. max_per_request: runs per user request.
- model: a model id to pin. model_tier: fast | strongest (absent = the parent's model). model_vendor: other (prefer another provider).
- thinking: ${THINKING_LEVELS.join(" | ")}.
- model_invocable: false = only the user starts it with @name.
- report: findings = its report is filed as review findings.
- inherit_project_context: true = it reads the project's AGENTS.md.
- skills: skill names it loads. extensions: true = it loads the host's extension tools.`;
}
