import { homedir } from "node:os";
import { getCurrentSystemMessage, type JsonObject, type TextContent } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	estimateTokens,
	formatSkillsForPrompt,
} from "@earendil-works/pi-coding-agent";
import type {
	AgentMessage,
	ContextBreakdown,
	ContextBreakdownCategory,
	ContextBreakdownItem,
	ContextCategoryId,
	ContextUsage,
} from "@thinkrail/contracts";
import { SKILL_CARRYOVER_CUSTOM_TYPE } from "./skillCarryover";
import { budgetedSkillsSection, catalogBudgetChars, SKILL_SEARCH_TOOL } from "./skillCatalog";
import { isWithheldSubagentTool } from "./subagentOwner";

const CHARS_PER_TOKEN = 4;
const TOOL_RESULT_ITEMS = 10;
const LABEL_LENGTH = 80;
const TOOL_ARGUMENT_KEYS = [
	"path",
	"file_path",
	"filePath",
	"command",
	"pattern",
	"query",
	"url",
	"description",
	"task",
	"prompt",
] as const;

const CATEGORY_ORDER: readonly ContextCategoryId[] = [
	"system",
	"tools",
	"skills",
	"projectContext",
	"user",
	"assistant",
	"toolResults",
	"summary",
];

export interface ContextToolDeclaration {
	name: string;
	description?: string;
	parameters?: unknown;
}

export interface ContextBaseline {
	systemPrompt: string;
	tools: readonly ContextToolDeclaration[];
	skillsListing: string;
	skillsSection: string;
	contextFiles: readonly { path: string; content: string }[];
}

export interface ContextBreakdownInput {
	sessionId: string;
	cwd: string;
	messages: readonly AgentMessage[];
	usage: ContextUsage | undefined;
	model: { provider: string; id: string; name: string } | null;
	compaction: { enabled: boolean; reserveTokens: number };
	baseline: () => ContextBaseline;
}

interface Tally {
	raw: number;
	count: number;
	items: Map<string, number>;
}

function displayPath(path: string, cwd: string): string {
	const root = cwd.replace(/[\\/]+$/, "");
	if (root && (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)))
		return path.slice(root.length + 1);
	const home = homedir();
	if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
	return path;
}

function tokensOf(chars: number): number {
	return Math.ceil(chars / CHARS_PER_TOKEN);
}

function tally(): Tally {
	return { raw: 0, count: 0, items: new Map() };
}

function emptyTallies(): Record<ContextCategoryId, Tally> {
	return {
		system: tally(),
		tools: tally(),
		skills: tally(),
		projectContext: tally(),
		user: tally(),
		assistant: tally(),
		toolResults: tally(),
		summary: tally(),
	};
}

function add(tally: Tally, tokens: number, item?: string): void {
	tally.raw += tokens;
	if (item === undefined) return;
	tally.items.set(item, (tally.items.get(item) ?? 0) + tokens);
}

function unescapeXml(text: string): string {
	return text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

function tallyBlocks(
	tally: Tally,
	section: string,
	block: RegExp,
	label: (match: RegExpMatchArray) => string,
): void {
	let itemized = 0;
	for (const match of section.matchAll(block)) {
		const chars = match[0].length;
		itemized += chars;
		add(tally, tokensOf(chars), label(match));
		tally.count += 1;
	}
	add(tally, tokensOf(Math.max(0, section.length - itemized)));
}

function tallySkillsSection(tally: Tally, section: string): void {
	tallyBlocks(tally, section, /<skill>\s*<name>([\s\S]*?)<\/name>[\s\S]*?<\/skill>/g, (match) =>
		unescapeXml(match[1] ?? ""),
	);
}

function tallyProjectSection(tally: Tally, section: string, cwd: string): void {
	tallyBlocks(
		tally,
		section,
		/<project_instructions path="([^"]*)">[\s\S]*?<\/project_instructions>/g,
		(match) => displayPath(match[1] ?? "", cwd),
	);
}

function tallyToolsSection(tally: Tally, section: string, names: ReadonlySet<string>): void {
	let itemized = 0;
	for (const line of section.split("\n")) {
		const name = /^- ([^:]+):/.exec(line)?.[1];
		if (!name || !names.has(name)) continue;
		itemized += line.length + 1;
		add(tally, tokensOf(line.length + 1), name);
	}
	add(tally, tokensOf(Math.max(0, section.length - itemized)));
}

function tallyToolDeclarations(tally: Tally, tools: readonly ContextToolDeclaration[]): void {
	for (const tool of tools) {
		add(tally, tokensOf(JSON.stringify(tool).length), tool.name);
	}
	tally.count = tools.length;
}

function textOf(content: string | TextContent[]): string {
	return typeof content === "string" ? content : content.map((block) => block.text).join("");
}

function tallySystemFromTranscript(
	tallies: Record<ContextCategoryId, Tally>,
	messages: readonly AgentMessage[],
	cwd: string,
): boolean {
	const system = getCurrentSystemMessage(messages);
	if (!system) return false;
	const tools = (system.toolsAdded ?? []).map((tool) => ({
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters,
	}));
	tallyToolDeclarations(tallies.tools, tools);
	add(tallies.system, tokensOf(textOf(system.content).length));
	const names = new Set(tools.map((tool) => tool.name));
	for (const [name, section] of Object.entries(system.sections ?? {})) {
		if (!section) continue;
		if (name === "tools") tallyToolsSection(tallies.tools, section, names);
		else if (name === "skills") tallySkillsSection(tallies.skills, section);
		else if (name === "project_context") tallyProjectSection(tallies.projectContext, section, cwd);
		else add(tallies.system, tokensOf(section.length));
	}
	return true;
}

function tallyBaseline(
	tallies: Record<ContextCategoryId, Tally>,
	baseline: ContextBaseline,
	cwd: string,
): void {
	tallyToolDeclarations(tallies.tools, baseline.tools);
	tallySkillsSection(tallies.skills, baseline.skillsSection);
	let carved = baseline.skillsListing.length;
	for (const file of baseline.contextFiles) {
		const chars = file.path.length + file.content.length;
		carved += chars;
		add(tallies.projectContext, tokensOf(chars), displayPath(file.path, cwd));
		tallies.projectContext.count += 1;
	}
	add(tallies.system, tokensOf(Math.max(0, baseline.systemPrompt.length - carved)));
}

function argumentLabel(args: JsonObject, cwd: string): string | null {
	for (const key of TOOL_ARGUMENT_KEYS) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return displayPath(value.trim(), cwd);
	}
	return null;
}

function oneLine(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > LABEL_LENGTH ? `${flat.slice(0, LABEL_LENGTH - 1)}…` : flat;
}

interface ToolResultEntry {
	label: string;
	tokens: number;
}

function tallyMessages(
	tallies: Record<ContextCategoryId, Tally>,
	messages: readonly AgentMessage[],
	cwd: string,
): ToolResultEntry[] {
	const callLabels = new Map<string, string>();
	const results: ToolResultEntry[] = [];
	for (const message of messages) {
		switch (message.role) {
			case "system":
				break;
			case "assistant": {
				for (const block of message.content) {
					if (block.type !== "toolCall") continue;
					const argument = argumentLabel(block.arguments, cwd);
					callLabels.set(block.id, oneLine(argument ? `${block.name} ${argument}` : block.name));
				}
				add(tallies.assistant, estimateTokens(message));
				tallies.assistant.count += 1;
				break;
			}
			case "toolResult": {
				const tokens = estimateTokens(message);
				add(tallies.toolResults, tokens);
				tallies.toolResults.count += 1;
				results.push({ label: callLabels.get(message.toolCallId) ?? message.toolName, tokens });
				break;
			}
			case "compactionSummary":
			case "branchSummary":
				add(tallies.summary, estimateTokens(message));
				tallies.summary.count += 1;
				break;
			case "bashExecution":
				if (message.excludeFromContext) break;
				add(tallies.user, estimateTokens(message));
				tallies.user.count += 1;
				break;
			case "custom":
				if (message.customType === SKILL_CARRYOVER_CUSTOM_TYPE) {
					add(tallies.skills, estimateTokens(message));
					break;
				}
				add(tallies.user, estimateTokens(message));
				tallies.user.count += 1;
				break;
			default:
				add(tallies.user, estimateTokens(message));
				tallies.user.count += 1;
		}
	}
	return results;
}

function apportion(raws: readonly number[], total: number): number[] {
	const sum = raws.reduce((acc, value) => acc + value, 0);
	if (sum === 0) return raws.map(() => 0);
	const exact = raws.map((value) => (value / sum) * total);
	const floors = exact.map(Math.floor);
	let left = total - floors.reduce((acc, value) => acc + value, 0);
	const order = exact
		.map((value, index) => ({ index, remainder: value - Math.floor(value) }))
		.sort((a, b) => b.remainder - a.remainder);
	for (const { index } of order) {
		if (left <= 0) break;
		floors[index] = (floors[index] ?? 0) + 1;
		left -= 1;
	}
	return floors;
}

function scaledItems(
	items: readonly { label: string; tokens: number }[],
	factor: number,
): ContextBreakdownItem[] {
	return items
		.map((item) => ({ label: item.label, tokens: Math.round(item.tokens * factor) }))
		.sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
}

export function buildContextBreakdown(input: ContextBreakdownInput): ContextBreakdown {
	const tallies = emptyTallies();
	const sent = tallySystemFromTranscript(tallies, input.messages, input.cwd);
	if (!sent) tallyBaseline(tallies, input.baseline(), input.cwd);
	const toolResults = tallyMessages(tallies, input.messages, input.cwd);

	const raws = CATEGORY_ORDER.map((id) => tallies[id].raw);
	const estimated = raws.reduce((acc, value) => acc + value, 0);
	const reported = input.usage?.tokens ?? null;
	const exact = sent && reported !== null && estimated > 0;
	const usedTokens = exact ? reported : estimated;
	const scaled = exact ? apportion(raws, usedTokens) : raws;

	const categories: ContextBreakdownCategory[] = CATEGORY_ORDER.map((id, index) => {
		const tally = tallies[id];
		const tokens = scaled[index] ?? 0;
		const factor = tally.raw > 0 ? tokens / tally.raw : 0;
		const items =
			id === "toolResults"
				? scaledItems(toolResults, factor).slice(0, TOOL_RESULT_ITEMS)
				: scaledItems(
						[...tally.items].map(([label, value]) => ({ label, tokens: value })),
						factor,
					);
		return { id, tokens, count: tally.count, items };
	});

	const contextWindow = input.usage?.contextWindow ?? null;
	const reserve = input.compaction.enabled ? Math.max(0, input.compaction.reserveTokens) : null;
	const autoCompact =
		contextWindow !== null && reserve !== null
			? { reserveTokens: reserve, thresholdTokens: Math.max(0, contextWindow - reserve) }
			: null;
	const room = contextWindow === null ? null : Math.max(0, contextWindow - usedTokens);
	const bufferTokens = room === null ? null : Math.min(room, autoCompact?.reserveTokens ?? 0);
	const freeTokens = room === null || bufferTokens === null ? null : room - bufferTokens;

	return {
		sessionId: input.sessionId,
		model: input.model,
		contextWindow,
		usedTokens,
		exact,
		autoCompact,
		freeTokens,
		bufferTokens,
		categories,
	};
}

export function contextBreakdownOf(
	sessionId: string,
	session: AgentSession,
	options?: { hideModel?: boolean },
): ContextBreakdown {
	const hideModel = options?.hideModel === true;
	const selected = hideModel ? undefined : session.model;
	const model = hideModel ? undefined : (session.routedModel?.model ?? selected);
	const { enabled, reserveTokens } = session.settingsManager.getCompactionSettings(selected);
	return buildContextBreakdown({
		sessionId,
		cwd: session.sessionManager.getCwd(),
		messages: session.sessionManager.buildSessionProjection().messages,
		usage: hideModel ? undefined : session.getContextUsage(),
		model: model ? { provider: model.provider, id: model.id, name: model.name } : null,
		compaction: { enabled, reserveTokens },
		baseline: () => {
			const active = new Set(session.getActiveToolNames());
			const skills = session.resourceLoader.getSkills().skills;
			const skillsListing = formatSkillsForPrompt([...skills]);
			const budgeted =
				active.has("read") && active.has(SKILL_SEARCH_TOOL)
					? budgetedSkillsSection(skills, catalogBudgetChars(selected))
					: undefined;
			return {
				systemPrompt: session.systemPrompt,
				tools: session
					.getAllTools()
					.filter(
						({ name, sourceInfo }) =>
							active.has(name) && !isWithheldSubagentTool(session, name, sourceInfo),
					)
					.map(({ name, description, parameters }) => ({ name, description, parameters })),
				skillsListing,
				skillsSection: budgeted?.text ?? skillsListing,
				contextFiles: session.resourceLoader.getAgentsFiles().agentsFiles,
			};
		},
	});
}
