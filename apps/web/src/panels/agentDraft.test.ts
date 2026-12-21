import { expect, test } from "bun:test";
import type { SubagentDefinitionEntry, SubagentDraft, SubagentProblem } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import {
	agentKey,
	groupAgents,
	loweredSettingId,
	modelChoice,
	nameIssue,
	nameList,
	problemsFor,
	problemText,
	sameDraft,
	uniqueName,
	wholeNumber,
	withField,
	withModelChoice,
	worktreeRelative,
} from "./agentDraft";
import { SETTING } from "./settingsCatalog";

const DRAFT: SubagentDraft = { name: "helper", description: "Helps", systemPrompt: "Help." };

test("a duplicate takes the first free -copy name", () => {
	expect(uniqueName("scout", new Set(["scout"]))).toBe("scout-copy");
	expect(uniqueName("scout", new Set(["scout-copy", "scout-copy-2"]))).toBe("scout-copy-3");
	expect(uniqueName("", new Set())).toBe("agent-copy");
	expect(uniqueName("x".repeat(64), new Set()).length).toBeLessThanOrEqual(64);
});

test("a new or renamed name follows the file rule and never takes a built-in's or a taken name", () => {
	const context = { builtins: new Set(["scout"]), taken: new Set(["mine"]) };
	expect(nameIssue("debugger", context)).toBeNull();
	expect(nameIssue("Debugger", context)).toBe("format");
	expect(nameIssue("", context)).toBe("format");
	expect(nameIssue("scout", context)).toBe("builtin");
	expect(nameIssue("mine", context)).toBe("taken");
	expect(nameIssue("Old_Name", { ...context, original: "Old_Name" })).toBeNull();
	expect(nameIssue("mine", { ...context, original: "mine" })).toBeNull();
});

test("drafts compare by value, with unset keys and key order ignored", () => {
	expect(sameDraft(DRAFT, { systemPrompt: "Help.", description: "Helps", name: "helper" })).toBe(
		true,
	);
	expect(sameDraft(JSON.parse(JSON.stringify({ ...DRAFT, tools: undefined })), DRAFT)).toBe(true);
	expect(sameDraft({ ...DRAFT, maxTurns: 3 }, DRAFT)).toBe(false);
	expect(withField({ ...DRAFT, maxTurns: 3 }, "maxTurns", undefined)).toEqual(DRAFT);
	expect(withField(DRAFT, "ask", "parent")).toEqual({ ...DRAFT, ask: "parent" });
});

test("number and list fields read the text the way the file writes it", () => {
	expect(wholeNumber("")).toBeUndefined();
	expect(wholeNumber(" 12 ")).toBe(12);
	for (const bad of ["1.5", "-1", "abc", "1e3"]) expect(wholeNumber(bad)).toBeNull();
	expect(nameList(" a, b ,, a ")).toEqual(["a", "b"]);
});

test("the model choice maps to the tier keys and clears the others", () => {
	expect(modelChoice(DRAFT)).toBe("inherit");
	expect(modelChoice({ ...DRAFT, modelTier: "fast" })).toBe("fast");
	expect(modelChoice({ ...DRAFT, modelVendor: "other" })).toBe("strongest");
	expect(modelChoice({ ...DRAFT, model: "opus" })).toBe("specific");
	expect(withModelChoice({ ...DRAFT, model: "opus" }, "fast")).toEqual({
		...DRAFT,
		modelTier: "fast",
	});
	expect(
		withModelChoice({ ...DRAFT, modelTier: "strongest", modelVendor: "other" }, "inherit"),
	).toEqual(DRAFT);
	expect(
		withModelChoice({ ...DRAFT, modelTier: "fast", modelVendor: "other" }, "strongest"),
	).toEqual({ ...DRAFT, modelTier: "strongest", modelVendor: "other" });
	expect(withModelChoice(DRAFT, "specific")).toEqual({ ...DRAFT, model: "" });
});

test("problems are worded by code and found by key", () => {
	const invalid: SubagentProblem = {
		code: "invalid-value",
		key: "max_turns",
		value: "0",
		message: "host text",
	};
	const missing: SubagentProblem = { code: "missing-prompt", message: "host text" };
	expect(problemsFor([invalid, missing], ["max_turns"])).toEqual([invalid]);
	expect(problemText(t, invalid)).toBe("“0” isn't a valid max_turns.");
	expect(problemText(t, missing)).toBe(
		"Write the prompt: what the agent does and what it reports.",
	);
});

test("a lowered value links to the workspace override when one set it, else the global row", () => {
	expect(loweredSettingId("access", undefined)).toBe(SETTING.subagentsAccess.id);
	expect(loweredSettingId("access", { access: "read-only" })).toBe(
		SETTING.subagentsWorkspaceAccess.id,
	);
	expect(loweredSettingId("spawn_depth", {})).toBe(SETTING.subagentsDepth.id);
	expect(loweredSettingId("background_commands", { backgroundCommands: false })).toBe(
		SETTING.subagentsWorkspaceBackground.id,
	);
	expect(loweredSettingId("ask", {})).toBeUndefined();
});

test("entries group by source and key by path, a built-in by name", () => {
	const entries: SubagentDefinitionEntry[] = [
		{ name: "scout", description: "d", source: "builtin", status: "active", problems: [] },
		{
			name: "mine",
			description: "d",
			source: "personal",
			path: "/a/mine.md",
			status: "active",
			problems: [],
		},
		{
			name: "team",
			description: "d",
			source: "project",
			path: "/w/.pi/agents/team.md",
			status: "untrusted",
			problems: [],
		},
	];
	const groups = groupAgents(entries);
	expect([groups.builtin, groups.personal, groups.project].map((group) => group.length)).toEqual([
		1, 1, 1,
	]);
	expect(entries.map(agentKey)).toEqual(["builtin:scout", "/a/mine.md", "/w/.pi/agents/team.md"]);
	expect(worktreeRelative("/w/.pi/agents/team.md", "/w")).toBe(".pi/agents/team.md");
	expect(worktreeRelative("/elsewhere/team.md", "/w")).toBeUndefined();
	expect(worktreeRelative("/w/a.md", undefined)).toBeUndefined();
});
