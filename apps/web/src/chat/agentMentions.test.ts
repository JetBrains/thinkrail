import { describe, expect, test } from "bun:test";
import type { AssistantMessage, MentionAgent } from "@thinkrail/contracts";
import {
	deadMentions,
	fileMentionSpelling,
	mentionsToSend,
	mentionTint,
	type RecordedMention,
	recordedMentionTokensOf,
	resolveMentions,
	searchAgents,
	undelegatedMentions,
} from "./agentMentions";
import { deriveRows } from "./rows";
import type { ChatTurn } from "./types";

const agent = (
	name: string,
	summary: string,
	system: MentionAgent["system"] = "pi",
	token = name,
): MentionAgent => ({ name, system, token, summary, description: summary });

const AGENTS = [
	agent("senior-ui-ux-designer", "Designs layouts, flows and visual polish."),
	agent("security-analyst", "Finds secrets and injection risks."),
	agent("reviewer", "Package reviewer.", "pi", "pi/reviewer"),
	agent("reviewer", "Built-in reviewer.", "thinkrail", "thinkrail/reviewer"),
	agent("c++-windows-adept", "Native Windows work."),
	agent("hexagonal-architect", "Ports and adapters when designing services."),
	agent("worker", "Implements.", "thinkrail"),
	agent("scout", "Fast recon.", "thinkrail"),
	agent("scout dev", "Recon for the dev stack.", "pi", '"scout dev"'),
];

describe("resolveMentions", () => {
	test("finds exact spellings, sends a bare shared name to pi, and ignores files and e-mail", () => {
		const text =
			"@senior-ui-ux-designer and @reviewer, also @thinkrail/reviewer; see @src/app.ts or a@b.c @c++-windows-adept.";
		expect(
			resolveMentions(text, AGENTS).map(({ spelling, agent }) => [spelling, agent.system]),
		).toEqual([
			["senior-ui-ux-designer", "pi"],
			["reviewer", "pi"],
			["thinkrail/reviewer", "thinkrail"],
			["c++-windows-adept", "pi"],
		]);
		expect(resolveMentions(text, [])).toEqual([]);
	});

	test("a path or a longer name never resolves to the agent it starts with", () => {
		const text = '@worker/.env @worker\\notes @scout.md @./scout @"scout dev" go';
		expect(resolveMentions(text, AGENTS).map(({ agent }) => agent.name)).toEqual(["scout dev"]);
	});

	test("sends each tagged agent once with every spelling the message used", () => {
		expect(mentionsToSend("@reviewer @pi/reviewer @security-analyst @reviewer", AGENTS)).toEqual([
			{ name: "reviewer", system: "pi", spellings: ["reviewer", "pi/reviewer"] },
			{ name: "security-analyst", system: "pi", spellings: ["security-analyst"] },
		]);
	});

	test("a picked file whose plain spelling names an agent is written so it stays a file", () => {
		expect(fileMentionSpelling("scout", AGENTS)).toBe("./scout");
		expect(fileMentionSpelling("worker/.env", AGENTS)).toBe("worker/.env");
		expect(fileMentionSpelling("README.md", AGENTS)).toBe("README.md");
		expect(resolveMentions(`@${fileMentionSpelling("scout", AGENTS)} `, AGENTS)).toEqual([]);
	});

	test("tints only resolved tags", () => {
		const text = "go @security-analyst now";
		expect(mentionTint(text, resolveMentions(text, AGENTS))).toEqual([
			{ text: "go ", tone: "plain", start: 0 },
			{ text: "@security-analyst", tone: "mention", start: 3 },
			{ text: " now", tone: "plain", start: 20 },
		]);
		expect(mentionTint("no tags", [])).toBeNull();
	});

	test("flags a recalled tag only when history recorded it and it no longer resolves", () => {
		expect(
			deadMentions("@ui-designer @typo @reviewer", AGENTS, ["ui-designer", "reviewer"]),
		).toEqual(["ui-designer"]);
	});
});

describe("searchAgents", () => {
	test("name matches rank before description word matches, capped with a remainder", () => {
		const all = searchAgents("des", AGENTS);
		expect(all.hits.map((hit) => hit.agent.token)).toEqual([
			"senior-ui-ux-designer",
			"hexagonal-architect",
		]);
		expect(all.hits[0]?.tokenRanges).toEqual([[13, 16]]);
		expect(all.hits[1]?.summaryRanges).toEqual([[24, 27]]);
		const capped = searchAgents("des", AGENTS, 1);
		expect(capped.hits).toHaveLength(1);
		expect(capped.more).toBe(1);
	});

	test("descriptions match on word starts only", () => {
		const hits = searchAgents("polish", AGENTS).hits;
		expect(hits.map((hit) => hit.agent.token)).toEqual(["senior-ui-ux-designer"]);
		expect(hits[0]?.summaryRanges).toEqual([[34, 40]]);
		expect(searchAgents("olish", AGENTS).hits).toEqual([]);
	});

	test("an empty query lists agents alphabetically", () => {
		expect(searchAgents("", AGENTS, 3).hits.map((hit) => hit.agent.token)).toEqual([
			'"scout dev"',
			"c++-windows-adept",
			"hexagonal-architect",
		]);
	});
});

const tag = (
	name: string,
	system: "pi" | "thinkrail",
	spellings: string[] = [name],
): RecordedMention => ({
	name,
	system,
	token: name,
	spellings,
});

type Call = { name: string; arguments: Record<string, unknown> };

const reply = (calls: Call[], text = "", stopReason: AssistantMessage["stopReason"] = "toolUse") =>
	({
		role: "assistant",
		content: [
			...(text ? [{ type: "text", text }] : []),
			...calls.map((call, index) => ({ type: "toolCall", id: `c${index}`, ...call })),
		],
		stopReason,
		timestamp: 0,
	}) as unknown as AssistantMessage;

describe("undelegatedMentions", () => {
	const mentions = [tag("scout", "thinkrail"), tag("designer", "pi"), tag("analyst", "pi")];
	const missed = (messages: AssistantMessage[]) =>
		undelegatedMentions(mentions, messages).map((mention) => mention.name);

	test("an Agent call, a parallel task or an inline script's agent field each count as delegating", () => {
		expect(
			missed([
				reply([
					{ name: "Agent", arguments: { subagent_type: "scout", task: "x" } },
					{
						name: "subagent",
						arguments: { workflow: "parallel", args: { tasks: [{ agent: "designer" }] } },
					},
					{
						name: "subagent",
						arguments: { options: { script: "await runs.run({ agent: 'analyst', task: 'y' })" } },
					},
				]),
			]),
		).toEqual([]);
	});

	test("a workflow: true call runs the script fenced in its own reply", () => {
		const script = '```js workflow\nawait runs.run({ agent: "designer", task: "a" });\n```';
		expect(missed([reply([{ name: "subagent", arguments: { workflow: true } }], script)])).toEqual([
			"scout",
			"analyst",
		]);
	});

	test("prose that merely quotes a name launches nothing, and a dead call never ran", () => {
		expect(
			missed([
				reply([{ name: "subagent", arguments: { agent: "worker", task: "ask 'designer' later" } }]),
				reply([{ name: "Agent", arguments: { subagent_type: "scout" } }], "", "length"),
			]),
		).toEqual(["scout", "designer", "analyst"]);
	});

	test("a script path this page cannot read never claims a pi agent was missed", () => {
		expect(missed([reply([{ name: "subagent", arguments: { workflow: "./review.js" } }])])).toEqual(
			["scout"],
		);
	});

	test("a call through the wrong system does not count", () => {
		expect(missed([reply([{ name: "Agent", arguments: { subagent_type: "designer" } }])])).toEqual([
			"scout",
			"designer",
			"analyst",
		]);
	});
});

describe("rows", () => {
	const user = (id: string, text: string, timestamp: number): ChatTurn =>
		({ kind: "user", id, message: { role: "user", content: text, timestamp } }) as ChatTurn;
	const record = (id: string, messageTimestamp: number, mentions: RecordedMention[]): ChatTurn => ({
		kind: "mentionRecord",
		id,
		details: { messageTimestamp, mentions },
		timestamp: messageTimestamp + 1,
	});
	const answer = (id: string, calls: Call[]): ChatTurn =>
		({
			kind: "assistant",
			id,
			streaming: false,
			message: { ...reply(calls, "done", "stop"), stopReason: "stop" },
		}) as unknown as ChatTurn;
	const wake = (id: string): ChatTurn =>
		({
			kind: "backgroundCommandCompletion",
			id,
			details: { delivery: "wake" },
			timestamp: 50,
		}) as unknown as ChatTurn;
	const tags = [tag("scout", "thinkrail"), tag("designer", "pi")];

	test("a message carries the tags recorded for its own timestamp, even beside a look-alike message", () => {
		const rows = deriveRows(
			[
				user("u1", "@scout look", 1),
				answer("a1", []),
				user("u2", "@scout look", 2),
				record("r2", 2, tags),
				answer("a2", []),
			],
			{},
			false,
		);
		const users = rows.filter((row) => row.kind === "user");
		expect(users.map((row) => (row.kind === "user" ? row.mentions : "x"))).toEqual([
			undefined,
			tags,
		]);
	});

	test("the notice stays on the tagged round when a later wake-up round runs the agent", () => {
		const rows = deriveRows(
			[
				user("u1", "@scout @designer look", 1),
				record("r1", 1, tags),
				answer("a1", [{ name: "Agent", arguments: { subagent_type: "scout" } }]),
				wake("w1"),
				answer("a2", [{ name: "subagent", arguments: { agent: "designer" } }]),
			],
			{},
			false,
		);
		const dividers = rows.flatMap((row) => (row.kind === "divider" ? [row.data.undelegated] : []));
		expect(dividers.map((missed) => missed?.map((mention) => mention.name))).toEqual([
			["designer"],
			undefined,
		]);
		expect(rows.some((row) => (row.kind as string) === "mentionRecord")).toBe(false);
	});

	test("no notice while the round is still running", () => {
		const running = deriveRows([user("u1", "@scout look", 1), record("r1", 1, tags)], {}, true);
		expect(running.some((row) => row.kind === "divider")).toBe(false);
	});

	test("recorded spellings come from every record in the chat", () => {
		expect(
			recordedMentionTokensOf([
				user("u1", "x", 1),
				record("r1", 1, [
					tag("reviewer", "pi", ["reviewer"]),
					{ ...tag("x", "pi"), token: "pi/x" },
				]),
			]),
		).toEqual(["pi/x", "reviewer", "x"]);
	});
});
