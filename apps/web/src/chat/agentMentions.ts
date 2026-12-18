import {
	type AssistantMessage,
	assistantToolCallsAreExecutable,
	type MentionAgent,
	type MentionSpan,
	mentionSpans,
	type RecordedSubagentMention,
	type SubagentMention,
	unquoteMentionToken,
} from "@thinkrail/contracts";
import type { PromptTintSegment } from "@/prompt";
import type { ChatTurn } from "./types";

export { type MentionSpan, mentionSpans };

export const AGENT_MENU_LIMIT = 5;

export type RecordedMention = RecordedSubagentMention;

export interface ResolvedMention extends MentionSpan {
	agent: MentionAgent;
}

/** The agent a written spelling names: its token, or a bare name two systems share, which goes to pi-subagents. */
export function resolveAgent(
	spelling: string,
	agents: readonly MentionAgent[],
): MentionAgent | undefined {
	const written = unquoteMentionToken(spelling);
	return (
		agents.find((agent) => unquoteMentionToken(agent.token) === written) ??
		agents.find((agent) => agent.name === written && agent.system === "pi")
	);
}

export function resolveMentions(text: string, agents: readonly MentionAgent[]): ResolvedMention[] {
	if (agents.length === 0) return [];
	return mentionSpans(text).flatMap((span) => {
		const agent = resolveAgent(span.spelling, agents);
		return agent ? [{ ...span, agent }] : [];
	});
}

const sameAgent = (a: { name: string; system: string }, b: { name: string; system: string }) =>
	a.name === b.name && a.system === b.system;

export function uniqueAgents(mentions: readonly ResolvedMention[]): MentionAgent[] {
	const agents: MentionAgent[] = [];
	for (const { agent } of mentions) {
		if (!agents.some((kept) => sameAgent(kept, agent))) agents.push(agent);
	}
	return agents;
}

/** Each tagged agent once, with every spelling the message used for it. */
export function mentionsToSend(text: string, agents: readonly MentionAgent[]): SubagentMention[] {
	const sent: (SubagentMention & { spellings: string[] })[] = [];
	for (const { agent, spelling } of resolveMentions(text, agents)) {
		const kept = sent.find((entry) => sameAgent(entry, agent));
		if (!kept) sent.push({ name: agent.name, system: agent.system, spellings: [spelling] });
		else if (!kept.spellings.includes(spelling)) kept.spellings.push(spelling);
	}
	return sent;
}

/** How a picked file is written so it never reads as an agent tag: `@./path` when its plain spelling names one. */
export function fileMentionSpelling(path: string, agents: readonly MentionAgent[]): string {
	return resolveAgent(path, agents) &&
		mentionSpans(`@${path}`).some((span) => span.spelling === path)
		? `./${path}`
		: path;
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

/** Spellings in a draft that were tags in this chat's history but no longer resolve. */
export function deadMentions(
	text: string,
	agents: readonly MentionAgent[],
	recorded: readonly string[],
): string[] {
	const dead: string[] = [];
	for (const { spelling } of mentionSpans(text)) {
		if (
			recorded.includes(spelling) &&
			!resolveAgent(spelling, agents) &&
			!dead.includes(spelling)
		) {
			dead.push(spelling);
		}
	}
	return dead;
}

/** Whether `spelling` is how `mention` was written: its recorded token or a spelling the message used. */
export function spellsMention(mention: RecordedMention, spelling: string): boolean {
	return mention.token === spelling || mention.spellings.includes(spelling);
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

const OPEN_FENCE = /^(`{3,}|~{3,})/;
const WORKFLOW_FENCE = /^```(?:js|javascript) workflow[ \t]*$/;
const PLAIN_JS_FENCE = /^```(?:js|javascript)[ \t]*$/;
const SCRIPT_AGENT = /\bagent\s*:\s*(["'`])([^"'`\n]+)\1/g;

/** The script a `workflow: true` call runs: the reply's ```js workflow block, or its only plain ```js block. */
function replyWorkflowScript(text: string): string | undefined {
	const tagged: string[] = [];
	const plain: string[] = [];
	let fence: { marker: string; kind?: "tagged" | "plain"; body: string[] } | undefined;
	for (const raw of text.split("\n")) {
		const line = raw.replace(/\r$/, "");
		if (!fence) {
			const open = OPEN_FENCE.exec(line);
			if (open?.[1]) {
				const kind = WORKFLOW_FENCE.test(line)
					? "tagged"
					: PLAIN_JS_FENCE.test(line)
						? "plain"
						: undefined;
				fence = { marker: open[1], body: [], ...(kind ? { kind } : {}) };
			}
			continue;
		}
		if (line.trimEnd() === fence.marker) {
			if (fence.kind === "tagged") tagged.push(fence.body.join("\n"));
			if (fence.kind === "plain") plain.push(fence.body.join("\n"));
			fence = undefined;
			continue;
		}
		fence.body.push(line);
	}
	if (tagged.length > 0) return tagged.length === 1 ? tagged[0] : undefined;
	return plain.length === 1 ? plain[0] : undefined;
}

function structuredAgents(value: unknown, into: Set<string>): void {
	if (Array.isArray(value)) {
		for (const item of value) structuredAgents(item, into);
		return;
	}
	if (!value || typeof value !== "object") return;
	for (const [key, child] of Object.entries(value)) {
		if (key === "agent" && typeof child === "string") into.add(child);
		else if (key !== "script") structuredAgents(child, into);
	}
}

interface Delegations {
	builtin: Set<string>;
	pi: Set<string>;
	/** A pi-subagents script this page cannot read (a workflow file path) ran, so any pi agent may have. */
	piUnknown: boolean;
}

function textOf(message: AssistantMessage): string {
	return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** The agents a round's executed subagent calls launched, read from their structured fields and script source. */
function roundDelegations(messages: readonly AssistantMessage[]): Delegations {
	const found: Delegations = { builtin: new Set(), pi: new Set(), piUnknown: false };
	for (const message of messages) {
		if (!assistantToolCallsAreExecutable(message.stopReason)) continue;
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			const args = (block.arguments ?? {}) as Record<string, unknown>;
			if (block.name === "Agent") {
				if (typeof args.subagent_type === "string") found.builtin.add(args.subagent_type);
				continue;
			}
			if (block.name !== "subagent") continue;
			structuredAgents(args, found.pi);
			const options = args.options as { script?: unknown } | undefined;
			const inline =
				typeof options?.script === "string" && options.script !== "null"
					? options.script
					: typeof args.script === "string"
						? args.script
						: undefined;
			const workflow = args.workflow;
			const script =
				inline ??
				(workflow === true || workflow === "true"
					? replyWorkflowScript(textOf(message))
					: undefined);
			if (script !== undefined) {
				for (const match of script.matchAll(SCRIPT_AGENT)) if (match[2]) found.pi.add(match[2]);
			} else if (typeof workflow === "string" && workflow !== "parallel" && workflow !== "true") {
				found.piUnknown = true;
			}
		}
	}
	return found;
}

/** Tags in `mentions` that none of the round's executed subagent calls ran. */
export function undelegatedMentions(
	mentions: readonly RecordedMention[],
	roundMessages: readonly AssistantMessage[],
): RecordedMention[] {
	const { builtin, pi, piUnknown } = roundDelegations(roundMessages);
	return mentions.filter((mention) =>
		mention.system === "pi" ? !piUnknown && !pi.has(mention.name) : !builtin.has(mention.name),
	);
}

/** Each tagged message's tags, keyed by the user message's timestamp the record names. */
export function mentionsByMessage(turns: readonly ChatTurn[]): Map<number, RecordedMention[]> {
	const byMessage = new Map<number, RecordedMention[]>();
	for (const turn of turns) {
		if (turn.kind !== "mentionRecord") continue;
		if (!byMessage.has(turn.details.messageTimestamp))
			byMessage.set(turn.details.messageTimestamp, turn.details.mentions);
	}
	return byMessage;
}

/** Spellings this chat's history recorded as tags, sorted for a stable shallow comparison. */
export function recordedMentionTokensOf(turns: readonly ChatTurn[]): string[] {
	const spellings = new Set<string>();
	for (const turn of turns) {
		if (turn.kind !== "mentionRecord") continue;
		for (const mention of turn.details.mentions) {
			spellings.add(mention.token);
			for (const spelling of mention.spellings) spellings.add(spelling);
		}
	}
	return [...spellings].sort();
}
