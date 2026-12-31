import { basename } from "node:path";
import type { AgentDraft } from "./authoring";
import type { AgentProblem } from "./definitions";

export interface DroppedField {
	key: string;
	reason: string;
}

export interface ClaudeAgentImport {
	draft?: AgentDraft;
	dropped: DroppedField[];
	problems: AgentProblem[];
}

const TOOLS: Readonly<Record<string, readonly string[]>> = {
	Read: ["read"],
	Grep: ["grep"],
	Glob: ["find"],
	LS: ["ls"],
	Edit: ["edit"],
	MultiEdit: ["edit"],
	Write: ["write"],
	Bash: ["bash"],
	WebFetch: ["fetch_content"],
	WebSearch: ["web_search"],
};
const ALL_TOOLS = [...new Set(Object.values(TOOLS).flat())];
const SPAWN_TOOLS = new Set(["Task", "Agent"]);

const DROPPED_KEYS: Readonly<Record<string, string>> = {
	mcpServers: "subagents cannot use MCP servers",
	hooks: "hooks are not supported",
	memory: "persistent memory is not supported",
	background: "a chat decides per call whether an agent runs in the background",
	color: "agents have no color",
};

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function unquoted(value: string): string {
	const first = value[0];
	if (first === '"' && value.endsWith('"') && value.length >= 2)
		return value
			.slice(1, -1)
			.replace(/\\n/g, "\n")
			.replace(/\\t/g, "\t")
			.replace(/\\"/g, '"')
			.replace(/\\\\/g, "\\");
	if (first === "'" && value.endsWith("'") && value.length >= 2)
		return value.slice(1, -1).replace(/''/g, "'");
	return value;
}

type YamlValue = string | string[];

function readYaml(frontmatter: string): Map<string, YamlValue> {
	const fields = new Map<string, YamlValue>();
	const lines = frontmatter.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		const match = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
		if (!match) continue;
		const key = match[1] ?? "";
		const raw = (match[2] ?? "").trim();
		const nested: string[] = [];
		while (index + 1 < lines.length && /^(\s+\S|-\s|-$)/.test(lines[index + 1] ?? "")) {
			nested.push(lines[index + 1] ?? "");
			index++;
		}
		if (raw === "|" || raw === ">" || /^[|>][-+]?$/.test(raw)) {
			const text = nested.map((item) => item.trim());
			fields.set(key, raw.startsWith(">") ? text.join(" ") : text.join("\n"));
		} else if (raw === "" && nested.some((item) => /^\s*-\s/.test(item))) {
			fields.set(
				key,
				nested.flatMap((item) => {
					const entry = item.match(/^\s*-\s+(.*)$/)?.[1];
					return entry === undefined ? [] : [unquoted(entry.trim())];
				}),
			);
		} else if (raw.startsWith("[") && raw.endsWith("]")) {
			fields.set(
				key,
				raw
					.slice(1, -1)
					.split(",")
					.map((item) => unquoted(item.trim()))
					.filter((item) => item.length > 0),
			);
		} else if (raw !== "" || nested.length > 0) {
			fields.set(key, [unquoted(raw), ...nested.map((item) => item.trim())].join(" ").trim());
		}
	}
	return fields;
}

function names(value: YamlValue | undefined): string[] | undefined {
	if (value === undefined) return undefined;
	const items = typeof value === "string" ? value.split(",") : value;
	return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

function text(value: YamlValue | undefined): string | undefined {
	if (value === undefined) return undefined;
	return (typeof value === "string" ? value : value.join(", ")).trim() || undefined;
}

function agentName(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

function mapTools(
	listed: readonly string[],
	dropped: DroppedField[],
): { tools: string[]; spawns: boolean } {
	const tools: string[] = [];
	let spawns = false;
	for (const tool of listed) {
		const mapped = TOOLS[tool];
		if (mapped) tools.push(...mapped);
		else if (SPAWN_TOOLS.has(tool)) spawns = true;
		else if (tool.startsWith("mcp__"))
			dropped.push({ key: tool, reason: "subagents cannot call MCP tools" });
		else dropped.push({ key: tool, reason: "no equivalent tool" });
	}
	return { tools: [...new Set(tools)], spawns };
}

function modelFields(model: string | undefined, dropped: DroppedField[]): Partial<AgentDraft> {
	if (model === undefined || model === "inherit") return {};
	if (model === "haiku") return { modelTier: "fast" };
	if (model === "opus") return { modelTier: "strongest" };
	if (model === "sonnet") {
		dropped.push({ key: "model: sonnet", reason: "it runs on the chat's model" });
		return {};
	}
	return { model };
}

export function translateClaudeAgent(markdown: string, fileName?: string): ClaudeAgentImport {
	const match = markdown.match(FRONTMATTER);
	if (!match)
		return {
			dropped: [],
			problems: [
				{
					code: "no-frontmatter",
					message: "The file has no frontmatter block between two --- lines.",
				},
			],
		};
	const fields = readYaml(match[1] ?? "");
	const dropped: DroppedField[] = [];
	const stem = fileName === undefined ? "" : basename(fileName).replace(/\.md$/, "");
	const name = agentName(text(fields.get("name")) ?? stem);
	const description = text(fields.get("description"))?.replace(/\s*\n\s*/g, " ");
	const systemPrompt = (match[2] ?? "").trim();
	const listed = names(fields.get("tools"));
	const disallowed = new Set(mapTools(names(fields.get("disallowedTools")) ?? [], []).tools);
	const mapped = listed ? mapTools(listed, dropped) : undefined;
	const base = mapped?.tools ?? (disallowed.size > 0 ? ALL_TOOLS : undefined);
	const tools = base?.filter((tool) => !disallowed.has(tool));
	const permission = text(fields.get("permissionMode"));
	if (permission !== undefined && permission !== "plan" && permission !== "default")
		dropped.push({
			key: `permissionMode: ${permission}`,
			reason: "agents never ask for permission; access sets what they may do",
		});
	const isolation = text(fields.get("isolation"));
	const isolated = isolation === "worktree" && permission !== "plan";
	if (isolation !== undefined && !isolated)
		dropped.push({
			key: `isolation: ${isolation}`,
			reason:
				permission === "plan"
					? "a plan-mode agent runs read-only"
					: "only worktree isolation exists",
		});
	const maxTurns = Number(text(fields.get("maxTurns")));
	const skills = names(fields.get("skills"));
	for (const [key, value] of fields) {
		const reason = DROPPED_KEYS[key];
		if (reason !== undefined) dropped.push({ key: `${key}: ${text(value) ?? ""}`.trim(), reason });
		else if (
			![
				"name",
				"description",
				"tools",
				"disallowedTools",
				"model",
				"permissionMode",
				"isolation",
				"maxTurns",
				"skills",
			].includes(key)
		)
			dropped.push({ key, reason: "no equivalent setting" });
	}
	const problems: AgentProblem[] = [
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
	if (!name || !description || !systemPrompt) return { dropped, problems };
	return {
		draft: {
			name,
			description,
			...(tools !== undefined ? { tools } : {}),
			...modelFields(text(fields.get("model")), dropped),
			...(permission === "plan" ? { access: "read-only" as const } : {}),
			...(isolated ? { access: "isolated" as const } : {}),
			...(mapped?.spawns ? { spawnDepth: 1, spawnAgents: "all" as const } : {}),
			...(Number.isSafeInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
			...(skills !== undefined && skills.length > 0 ? { skills } : {}),
			systemPrompt,
		},
		dropped,
		problems,
	};
}
