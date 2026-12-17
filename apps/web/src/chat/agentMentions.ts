import {
	isMentionRecordFor,
	type MentionAgent,
	type SubagentMention,
	type SubagentMentionDetails,
} from "@thinkrail/contracts";
import type { PromptTintSegment } from "../prompt/ArgumentCompletion";
import type { ChatTurn } from "./types";

export const AGENT_MENU_LIMIT = 5;

const MENTION_PATTERN = /(^|\s)@([\w+-]+(?:[./][\w+-]+)*)/g;

export type RecordedMention = SubagentMentionDetails["mentions"][number];

export interface MentionSpan {
	start: number;
	end: number;
	token: string;
}

export interface ResolvedMention extends MentionSpan {
	agent: MentionAgent;
}

export function mentionSpans(text: string): MentionSpan[] {
	const spans: MentionSpan[] = [];
	for (const match of text.matchAll(MENTION_PATTERN)) {
		const token = match[2] ?? "";
		const start = (match.index ?? 0) + (match[1]?.length ?? 0);
		spans.push({ start, end: start + 1 + token.length, token });
	}
	return spans;
}

/** `@token` exactly, or a bare name two systems share, which goes to pi-subagents. */
export function resolveAgent(
	token: string,
	agents: readonly MentionAgent[],
): MentionAgent | undefined {
	return (
		agents.find((agent) => agent.token === token) ??
		agents.find((agent) => agent.name === token && agent.system === "pi")
	);
}

export function resolveMentions(text: string, agents: readonly MentionAgent[]): ResolvedMention[] {
	if (agents.length === 0) return [];
	return mentionSpans(text).flatMap((span) => {
		const agent = resolveAgent(span.token, agents);
		return agent ? [{ ...span, agent }] : [];
	});
}

export function uniqueAgents(mentions: readonly ResolvedMention[]): MentionAgent[] {
	const agents: MentionAgent[] = [];
	for (const { agent } of mentions) {
		if (!agents.some((kept) => kept.name === agent.name && kept.system === agent.system)) {
			agents.push(agent);
		}
	}
	return agents;
}

export function mentionsToSend(text: string, agents: readonly MentionAgent[]): SubagentMention[] {
	return uniqueAgents(resolveMentions(text, agents)).map(({ name, system }) => ({ name, system }));
}

export function mentionTint(
	text: string,
	mentions: readonly MentionSpan[],
): PromptTintSegment[] | null {
	if (mentions.length === 0) return null;
	const segments: PromptTintSegment[] = [];
	let cursor = 0;
	for (const { start, end } of mentions) {
		if (start > cursor)
			segments.push({ text: text.slice(cursor, start), tone: "plain", start: cursor });
		segments.push({ text: text.slice(start, end), tone: "mention", start });
		cursor = end;
	}
	if (cursor < text.length)
		segments.push({ text: text.slice(cursor), tone: "plain", start: cursor });
	return segments;
}

/** `@tokens` in a draft that were tags in this chat's history but no longer resolve. */
export function deadMentions(
	text: string,
	agents: readonly MentionAgent[],
	recorded: readonly string[],
): string[] {
	const dead: string[] = [];
	for (const { token } of mentionSpans(text)) {
		if (recorded.includes(token) && !resolveAgent(token, agents) && !dead.includes(token)) {
			dead.push(token);
		}
	}
	return dead;
}

type Range = readonly [number, number];

export interface AgentHit {
	agent: MentionAgent;
	tokenRanges: Range[];
	summaryRanges: Range[];
}

function fuzzyRanges(text: string, query: string): Range[] | null {
	const haystack = text.toLowerCase();
	const contiguous = haystack.indexOf(query);
	if (contiguous >= 0) return [[contiguous, contiguous + query.length]];
	const ranges: [number, number][] = [];
	let from = 0;
	for (const char of query) {
		const at = haystack.indexOf(char, from);
		if (at < 0) return null;
		const last = ranges[ranges.length - 1];
		if (last && last[1] === at) last[1] = at + 1;
		else ranges.push([at, at + 1]);
		from = at + 1;
	}
	return ranges;
}

function wordPrefixRange(text: string, query: string): Range | null {
	const haystack = text.toLowerCase();
	let at = haystack.indexOf(query);
	while (at >= 0) {
		if (at === 0 || !/[\p{L}\p{N}]/u.test(haystack[at - 1] ?? "")) return [at, at + query.length];
		at = haystack.indexOf(query, at + 1);
	}
	return null;
}

function nameRank(token: string, ranges: Range[], query: string): number {
	if (token.toLowerCase().startsWith(query)) return 0;
	if (ranges.length === 1) return 1;
	return 2;
}

export function searchAgents(
	query: string,
	agents: readonly MentionAgent[],
	limit = AGENT_MENU_LIMIT,
): { hits: AgentHit[]; more: number } {
	const q = query.trim().toLowerCase();
	const ranked: { hit: AgentHit; rank: number }[] = [];
	for (const agent of agents) {
		if (!q) {
			ranked.push({ hit: { agent, tokenRanges: [], summaryRanges: [] }, rank: 0 });
			continue;
		}
		const tokenRanges = fuzzyRanges(agent.token, q);
		if (tokenRanges) {
			ranked.push({
				hit: { agent, tokenRanges, summaryRanges: [] },
				rank: nameRank(agent.token, tokenRanges, q),
			});
			continue;
		}
		const summary = wordPrefixRange(agent.summary, q);
		if (summary)
			ranked.push({ hit: { agent, tokenRanges: [], summaryRanges: [summary] }, rank: 3 });
	}
	ranked.sort((a, b) => a.rank - b.rank || a.hit.agent.token.localeCompare(b.hit.agent.token));
	return {
		hits: ranked.slice(0, limit).map(({ hit }) => hit),
		more: Math.max(0, ranked.length - limit),
	};
}

export interface ToolCallView {
	toolName: string;
	args: unknown;
}

function agentArgs(value: unknown, into: Set<string>): void {
	if (Array.isArray(value)) {
		for (const item of value) agentArgs(item, into);
		return;
	}
	if (!value || typeof value !== "object") return;
	for (const [key, child] of Object.entries(value)) {
		if (key === "agent" && typeof child === "string") into.add(child);
		else agentArgs(child, into);
	}
}

/** Tags in `mentions` whose agent none of the round's subagent calls ran. */
export function undelegatedMentions(
	mentions: readonly RecordedMention[],
	calls: readonly ToolCallView[],
): RecordedMention[] {
	const builtin = new Set<string>();
	const pi = new Set<string>();
	const scripts: string[] = [];
	for (const { toolName, args } of calls) {
		if (toolName === "Agent") {
			const type = (args as { subagent_type?: unknown } | null)?.subagent_type;
			if (typeof type === "string") builtin.add(type);
		} else if (toolName === "subagent") {
			agentArgs(args, pi);
			scripts.push(JSON.stringify(args ?? null));
		}
	}
	const scripted = (name: string) =>
		scripts.some((json) => json.includes(`\\"${name}\\"`) || json.includes(`'${name}'`));
	return mentions.filter((mention) =>
		mention.system === "pi"
			? !pi.has(mention.name) && !scripted(mention.name)
			: !builtin.has(mention.name),
	);
}

/** Pairs each user message with the next unused record of the same text, in order. */
export function pairMentionRecords(
	texts: readonly string[],
	records: readonly SubagentMentionDetails[],
): (RecordedMention[] | undefined)[] {
	const used = new Set<number>();
	return texts.map((text) => {
		const index = records.findIndex(
			(record, at) => !used.has(at) && isMentionRecordFor(text, record),
		);
		if (index < 0) return undefined;
		used.add(index);
		return records[index]?.mentions;
	});
}

/** Tokens this chat's history recorded as tags, sorted for a stable shallow comparison. */
export function recordedMentionTokensOf(turns: readonly ChatTurn[]): string[] {
	const tokens = new Set<string>();
	for (const turn of turns) {
		if (turn.kind !== "mentionRecord") continue;
		for (const mention of turn.details.mentions) tokens.add(mention.token);
	}
	return [...tokens].sort();
}
