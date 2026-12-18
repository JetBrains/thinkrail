import { describe, expect, test } from "bun:test";
import type { MentionAgent, SubagentMentionDetails } from "@thinkrail/contracts";
import {
	deadMentions,
	mentionsToSend,
	mentionTint,
	pairMentionRecords,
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
];

describe("resolveMentions", () => {
	test("finds exact tokens, sends a bare shared name to pi, and ignores files and e-mail", () => {
		const text =
			"@senior-ui-ux-designer and @reviewer, also @thinkrail/reviewer; see @src/app.ts or a@b.c @c++-windows-adept.";
		expect(resolveMentions(text, AGENTS).map(({ token, agent }) => [token, agent.system])).toEqual([
			["senior-ui-ux-designer", "pi"],
			["reviewer", "pi"],
			["thinkrail/reviewer", "thinkrail"],
			["c++-windows-adept", "pi"],
		]);
		expect(resolveMentions(text, [])).toEqual([]);
	});

	test("sends each tagged agent once", () => {
		expect(mentionsToSend("@reviewer @pi/reviewer @security-analyst", AGENTS)).toEqual([
			{ name: "reviewer", system: "pi" },
			{ name: "security-analyst", system: "pi" },
		]);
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
			"c++-windows-adept",
			"hexagonal-architect",
			"pi/reviewer",
		]);
	});
});

describe("undelegatedMentions", () => {
	const mentions = [
		{ name: "scout", system: "thinkrail" as const, token: "scout" },
		{ name: "designer", system: "pi" as const, token: "designer" },
		{ name: "analyst", system: "pi" as const, token: "analyst" },
	];

	test("an Agent call, a parallel subagent task or a scripted workflow each count as delegating", () => {
		expect(
			undelegatedMentions(mentions, [
				{ toolName: "Agent", args: { subagent_type: "scout", task: "x" } },
				{
					toolName: "subagent",
					args: { workflow: "parallel", args: { tasks: [{ agent: "designer" }] } },
				},
				{
					toolName: "subagent",
					args: { workflow: true, args: { script: "runs.run({agent: 'analyst'})" } },
				},
			]),
		).toEqual([]);
	});

	test("a call through the wrong system does not count", () => {
		expect(
			undelegatedMentions(mentions, [
				{ toolName: "Agent", args: { subagent_type: "designer" } },
			]).map((mention) => mention.token),
		).toEqual(["scout", "designer", "analyst"]);
	});
});

test("records pair with user messages in order, also when pi appended image hints", () => {
	const records: SubagentMentionDetails[] = [
		{ text: "@a go", mentions: [{ name: "a", system: "pi", token: "a" }] },
		{ text: "@a go", mentions: [{ name: "a", system: "pi", token: "a" }] },
		{ text: "@b pic", mentions: [{ name: "b", system: "pi", token: "b" }] },
	];
	const paired = pairMentionRecords(
		["@a go", "plain", "@b pic\n\n[image resized]", "@a go"],
		records,
	);
	expect(paired.map((mentions) => mentions?.[0]?.token)).toEqual(["a", undefined, "b", "a"]);
});

describe("rows", () => {
	const user = (id: string, text: string): ChatTurn =>
		({ kind: "user", id, message: { role: "user", content: text, timestamp: 0 } }) as ChatTurn;
	const record = (id: string, details: SubagentMentionDetails): ChatTurn => ({
		kind: "mentionRecord",
		id,
		details,
		timestamp: 0,
	});
	const reply = (
		id: string,
		calls: { name: string; arguments: Record<string, unknown> }[],
	): ChatTurn =>
		({
			kind: "assistant",
			id,
			streaming: false,
			message: {
				role: "assistant",
				content: [
					...calls.map((call, index) => ({ type: "toolCall", id: `${id}-${index}`, ...call })),
					{ type: "text", text: "done" },
				],
				stopReason: "stop",
				timestamp: 0,
			},
		}) as unknown as ChatTurn;
	const details: SubagentMentionDetails = {
		text: "@scout @designer look",
		mentions: [
			{ name: "scout", system: "thinkrail", token: "scout" },
			{ name: "designer", system: "pi", token: "designer" },
		],
	};

	test("a tagged message's row carries its tags and its round's divider names the agents not run", () => {
		const rows = deriveRows(
			[
				user("u1", details.text),
				record("r1", details),
				reply("a1", [{ name: "Agent", arguments: { subagent_type: "scout" } }]),
			],
			{},
			false,
		);
		const userRow = rows.find((row) => row.kind === "user");
		expect(userRow?.kind === "user" ? userRow.mentions : undefined).toEqual(details.mentions);
		const divider = rows.find((row) => row.kind === "divider");
		expect(
			divider?.kind === "divider" ? divider.data.undelegated?.map((m) => m.token) : undefined,
		).toEqual(["designer"]);
		expect(rows.some((row) => (row.kind as string) === "mentionRecord")).toBe(false);
	});

	test("no notice while the round is still running or when every agent was run", () => {
		const running = deriveRows([user("u1", details.text), record("r1", details)], {}, true);
		expect(running.some((row) => row.kind === "divider")).toBe(false);
		const delegated = deriveRows(
			[
				user("u1", details.text),
				record("r1", details),
				reply("a1", [
					{ name: "Agent", arguments: { subagent_type: "scout" } },
					{ name: "subagent", arguments: { agent: "designer", task: "x" } },
				]),
			],
			{},
			false,
		);
		const divider = delegated.find((row) => row.kind === "divider");
		expect(divider?.kind === "divider" ? divider.data.undelegated : "none").toBeUndefined();
	});

	test("recorded tokens come from every record in the chat", () => {
		expect(recordedMentionTokensOf([user("u1", "x"), record("r1", details)])).toEqual([
			"designer",
			"scout",
		]);
	});
});
