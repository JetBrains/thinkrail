import { expect, test } from "bun:test";
import type { RepeatMatch } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { RepeatHint, repeatActions } from "./RepeatHint";
import { ruleLine } from "./RuleEditorDialog";
import { assembleSkill, baseName, joinPath, savedCommand } from "./repeatSaves";
import { mayRepeat } from "./useRepeatHint";

const MATCH: RepeatMatch = {
	fingerprint: "rabc",
	sessions: 23,
	since: new Date(2026, 9, 5).getTime(),
	pick: "skill",
	variables: ["https://github.com/acme/app/pull/624"],
	drafts: {
		name: "review-pr-check",
		description: "We need to review carefully PR.",
		skillBody: "Review it.",
		templateBody: "Review it. $1",
		argumentHint: "<url>",
		rule: "Review it.",
	},
};

const render = (view: Parameters<typeof RepeatHint>[0]["view"]) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<RepeatHint view={view} onSave={() => {}} onNever={() => {}} onDismiss={() => {}} />
		</TooltipProvider>,
	);

test("the strip names the count and first date, the pick first, and the opt-out", () => {
	const html = render({ kind: "match", match: MATCH, sent: false });
	expect(html).toContain("You&#x27;ve sent this in 23 other sessions since");
	expect(html).toContain("A skill would do the same with one command, for every agent.");
	const order = ["repeat-hint-skill", "repeat-hint-template", "repeat-hint-rule"].map((id) =>
		html.indexOf(id),
	);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(html).toContain('data-testid="repeat-hint-never"');
	expect(html).toContain('data-testid="repeat-hint-dismiss"');
	expect(html).toContain('data-sent="false"');
});

test("after send the strip speaks of the sent prompt", () => {
	const html = render({ kind: "match", match: { ...MATCH, pick: "template" }, sent: true });
	expect(html).toContain("You just sent a prompt you&#x27;ve used in 23 other sessions");
	expect(html).toContain('data-sent="true"');
	expect(html.indexOf("repeat-hint-template")).toBeLessThan(html.indexOf("repeat-hint-skill"));
});

test("the saved confirmation replaces the strip", () => {
	const html = render({ kind: "saved", message: "Saved." });
	expect(html).toContain('data-testid="repeat-hint-saved"');
	expect(html).not.toContain("repeat-hint-never");
});

test("actions put the pick first and keep the rest in a fixed order", () => {
	expect(repeatActions("rule")).toEqual(["rule", "skill", "template"]);
	expect(repeatActions("template")).toEqual(["template", "skill", "rule"]);
	expect(repeatActions("skill", false)).toEqual(["skill", "rule"]);
});

test("the saved command keeps the draft's variable parts as arguments", () => {
	expect(savedCommand("skill", "review-pr", ["https://x.dev/pull/1"])).toBe(
		"/skill:review-pr https://x.dev/pull/1",
	);
	expect(savedCommand("template", "review-pr", ["a.ts", "#2"])).toBe("/review-pr a.ts #2");
	expect(savedCommand("template", "review-pr", [])).toBe("/review-pr");
	expect(savedCommand("rule", "x", ["y"])).toBeNull();
});

test("a skill file carries pi's frontmatter with a quoted name and description", () => {
	expect(assembleSkill("review-pr", ' Review: "a" PR ', "Steps.\n")).toBe(
		'---\nname: "review-pr"\ndescription: "Review: \\"a\\" PR"\n---\n\nSteps.\n',
	);
});

test("paths join in the host's separator style", () => {
	expect(joinPath("/home/me/.agents/skills/", "x", "SKILL.md")).toBe(
		"/home/me/.agents/skills/x/SKILL.md",
	);
	expect(joinPath("C:\\Users\\me\\.agents\\skills", "x", "SKILL.md")).toBe(
		"C:\\Users\\me\\.agents\\skills\\x\\SKILL.md",
	);
	expect(baseName("/repo/AGENTS.md")).toBe("AGENTS.md");
});

test("the rule preview line is what rule.append adds", () => {
	expect(ruleLine("  Always\nrun   tests. ")).toBe("- Always run tests.");
});

test("the local precheck keeps URLs, slash commands and nudges off the wire", () => {
	expect(mayRepeat("https://github.com/acme/app/pull/624")).toBe(false);
	expect(mayRepeat("/review-pr https://x.dev/pull/1 please check carefully now ok")).toBe(false);
	expect(mayRepeat("continue")).toBe(false);
	expect(mayRepeat("We need to review carefully PR. Check it, name the chat.")).toBe(true);
});

test("the local precheck counts words in scripts written without spaces", () => {
	expect(mayRepeat("请仔细审查这个拉取请求，检查测试和规范文档，并报告你发现的每一个问题")).toBe(
		true,
	);
});
