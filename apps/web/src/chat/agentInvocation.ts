import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import type { PromptTintSegment } from "@/prompt";

export interface AgentChoice {
	name: string;
	description: string;
}

export interface AgentMenu {
	enabled: boolean;
	agents: readonly AgentChoice[];
}

export interface AgentInvocation {
	agent: string;
	task: string;
	head: number;
}

export const AGENT_COMMAND = "agent";

const INVOCATION = new RegExp(`^(@|/${AGENT_COMMAND}\\s+)(\\S+)(?:\\s+([\\s\\S]*))?$`);

export function agentChoices(
	catalog: readonly SubagentCatalogEntry[],
	disabled: readonly string[],
): AgentChoice[] {
	return catalog
		.filter((entry) => !disabled.includes(entry.name))
		.map(({ name, description }) => ({ name, description }));
}

export function agentInvocation(draft: string, menu: AgentMenu | null): AgentInvocation | null {
	if (!menu?.enabled) return null;
	const match = INVOCATION.exec(draft);
	const [, lead = "", agent = "", rest = ""] = match ?? [];
	if (!match || !menu.agents.some((choice) => choice.name === agent)) return null;
	return { agent, task: rest.trim(), head: lead.length + agent.length };
}

export function agentMatches(query: string, menu: AgentMenu): AgentChoice[] {
	if (query.startsWith(".") || query.includes("/") || query.includes("\\")) return [];
	const lowered = query.toLowerCase();
	const matches = menu.agents.filter((choice) => choice.name.toLowerCase().startsWith(lowered));
	return [
		...matches.filter((choice) => choice.name.toLowerCase() === lowered),
		...matches.filter((choice) => choice.name.toLowerCase() !== lowered),
	];
}

export function agentInvocationTint(
	draft: string,
	invocation: AgentInvocation,
): PromptTintSegment[] {
	return [
		{ text: draft.slice(0, invocation.head), tone: "command" as const, start: 0 },
		{ text: draft.slice(invocation.head), tone: "plain" as const, start: invocation.head },
	].filter((segment) => segment.text.length > 0);
}
