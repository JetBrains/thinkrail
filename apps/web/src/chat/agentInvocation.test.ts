import { expect, test } from "bun:test";
import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import {
	type AgentMenu,
	agentChoices,
	agentInvocation,
	agentInvocationTint,
	agentMatches,
} from "./agentInvocation";

const menu: AgentMenu = {
	enabled: true,
	agents: [
		{ name: "scout", description: "Recon" },
		{ name: "reviewer", description: "Review" },
		{ name: "review", description: "Short review" },
	],
};

test("an exact agent name at the start of the draft starts it with the rest as the task", () => {
	expect(agentInvocation("@reviewer check the diff", menu)).toEqual({
		agent: "reviewer",
		task: "check the diff",
		head: 9,
	});
	expect(agentInvocation("@reviewer\n\n  multi\nline  ", menu)).toEqual({
		agent: "reviewer",
		task: "multi\nline",
		head: 9,
	});
	expect(agentInvocation("@reviewer ", menu)).toEqual({ agent: "reviewer", task: "", head: 9 });
	expect(agentInvocation("/agent scout map the repo", menu)).toEqual({
		agent: "scout",
		task: "map the repo",
		head: 12,
	});
});

test("anything else stays an ordinary prompt", () => {
	for (const draft of [
		"@nobody do it",
		"@./reviewer read this file",
		" @reviewer leading space",
		"please @reviewer later",
		"@reviewers plural",
		"/agent",
		"/agent nobody task",
		"/agents scout task",
	])
		expect(agentInvocation(draft, menu)).toBeNull();
	expect(agentInvocation("@reviewer go", null)).toBeNull();
	expect(agentInvocation("@reviewer go", { ...menu, enabled: false })).toBeNull();
});

test("the menu matches names by prefix, an exact name first, never for a path", () => {
	expect(agentMatches("", menu).map((choice) => choice.name)).toEqual([
		"scout",
		"reviewer",
		"review",
	]);
	expect(agentMatches("REVIEW", menu).map((choice) => choice.name)).toEqual(["review", "reviewer"]);
	expect(agentMatches("./rev", menu)).toEqual([]);
	expect(agentMatches("src/rev", menu)).toEqual([]);
	expect(agentMatches("zzz", menu)).toEqual([]);
});

test("the tint marks the agent mention and leaves the task plain", () => {
	const draft = "@reviewer check it";
	const invocation = agentInvocation(draft, menu);
	if (!invocation) throw new Error("expected an invocation");
	expect(agentInvocationTint(draft, invocation)).toEqual([
		{ text: "@reviewer", tone: "command", start: 0 },
		{ text: " check it", tone: "plain", start: 9 },
	]);
	const bare = agentInvocation("@reviewer", menu);
	if (!bare) throw new Error("expected an invocation");
	expect(agentInvocationTint("@reviewer", bare)).toEqual([
		{ text: "@reviewer", tone: "command", start: 0 },
	]);
});

test("disabled agents leave the menu; the catalog keeps its order", () => {
	const catalog: SubagentCatalogEntry[] = [
		{ name: "scout", description: "Recon", source: "builtin" },
		{ name: "auditor", description: "User only", source: "personal", modelInvocable: false },
		{ name: "worker", description: "Builds", source: "builtin" },
	];
	expect(agentChoices(catalog, ["worker"])).toEqual([
		{ name: "scout", description: "Recon" },
		{ name: "auditor", description: "User only" },
	]);
});
