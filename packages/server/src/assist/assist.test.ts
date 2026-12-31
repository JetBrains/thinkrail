import { afterEach, expect, test } from "bun:test";
import {
	draftAgentDefinition,
	type OneShotRunner,
	setOneShotRunner,
	suggestPlanSummary,
	suggestPrDescription,
	toAgentDefinitionText,
	toPrDescription,
} from "./assist";

function fakeRunner(fn: OneShotRunner): void {
	setOneShotRunner(fn);
}

afterEach(() => setOneShotRunner(null));

test("suggestPlanSummary feeds the finished steps to the runner and returns the PR-body it emits verbatim", async () => {
	let seen = "";
	let seenSystem = "";
	fakeRunner(async (req) => {
		seen = req.prompt;
		seenSystem = req.system ?? "";
		return {
			text:
				"## Summary\n\nShipped the ranker rework.\n\n" +
				"## Changes\n\n_no cross-cutting notes_\n\n" +
				"## Testing\n\n- pytest \u2192 3 pass",
			model: { provider: "p", id: "m" },
		};
	});
	const out = await suggestPlanSummary([
		{
			title: "Rework ranking",
			summary: "EV = P_accept \u00d7 value",
			verification: "pytest \u2192 3 pass",
		},
		{ title: "Add logging" },
	]);
	expect(out).toBe(
		"## Summary\n\nShipped the ranker rework.\n\n" +
			"## Changes\n\n_no cross-cutting notes_\n\n" +
			"## Testing\n\n- pytest \u2192 3 pass",
	);
	expect(seen).toContain("Rework ranking");
	expect(seen).toContain("note: EV = P_accept");
	expect(seen).toContain("verified: pytest");
	expect(seen).toContain("Add logging");
	expect(seenSystem).toContain("## Summary");
	expect(seenSystem).toContain("## Changes");
	expect(seenSystem).toContain("## Testing");
});

test("suggestPlanSummary preserves H2 headings when stripping a code fence / 'Summary:' label; degrades to null on empty", async () => {
	fakeRunner(async () => ({
		text: "```md\nSummary: ## Summary\n\nAll done.\n\n## Changes\n\n_no cross-cutting notes_\n\n## Testing\n\n_not verified_\n```",
		model: { provider: "p", id: "m" },
	}));
	expect(await suggestPlanSummary([{ title: "Do it" }])).toBe(
		"## Summary\n\nAll done.\n\n## Changes\n\n_no cross-cutting notes_\n\n## Testing\n\n_not verified_",
	);
	fakeRunner(async () => ({ text: "   ", model: { provider: "p", id: "m" } }));
	expect(await suggestPlanSummary([{ title: "Do it" }])).toBeNull();
	fakeRunner(async () => {
		throw new Error("no auth");
	});
	expect(await suggestPlanSummary([{ title: "Do it" }])).toBeNull();
});

test("suggestPlanSummary normalizes model output that misses one or more required H2 sections", async () => {
	fakeRunner(async () => ({ text: "Done.", model: { provider: "p", id: "m" } }));
	const wrapped = await suggestPlanSummary([{ title: "step" }]);
	expect(wrapped).toBe(
		"## Summary\n\nDone.\n\n## Changes\n\n_no cross-cutting notes_\n\n## Testing\n\n_not verified_",
	);

	fakeRunner(async () => ({
		text: "## Summary\n\nShipped the thing.\n\n## Testing\n\n- unit \u2192 pass",
		model: { provider: "p", id: "m" },
	}));
	const reordered = await suggestPlanSummary([{ title: "step" }]);
	expect(reordered).toBe(
		"## Summary\n\nShipped the thing.\n\n## Changes\n\n_no cross-cutting notes_\n\n## Testing\n\n- unit \u2192 pass",
	);

	fakeRunner(async () => ({
		text: "Lead line.\n\n## Changes\n\n- a\n\n## Testing\n\n- unit \u2192 pass",
		model: { provider: "p", id: "m" },
	}));
	expect(await suggestPlanSummary([{ title: "step" }])).toBe(
		"## Summary\n\nLead line.\n\n## Changes\n\n- a\n\n## Testing\n\n- unit \u2192 pass",
	);

	fakeRunner(async () => ({
		text: "## Changes\n\n- a\n\n## Testing\n\n- unit \u2192 pass",
		model: { provider: "p", id: "m" },
	}));
	expect(await suggestPlanSummary([{ title: "step" }])).toBe(
		"## Summary\n\n_no summary_\n\n## Changes\n\n- a\n\n## Testing\n\n- unit \u2192 pass",
	);
});

test("suggestPlanSummary returns null without calling the runner when there are no usable steps", async () => {
	let called = false;
	fakeRunner(async () => {
		called = true;
		return { text: "x", model: { provider: "p", id: "m" } };
	});
	expect(await suggestPlanSummary([{ title: "   " }])).toBeNull();
	expect(called).toBe(false);
});

test("suggestPrDescription sends the branch facts and template to the cheap runner", async () => {
	let seen = "";
	let tier = "";
	fakeRunner(async (req) => {
		seen = req.prompt;
		tier = req.tier ?? "";
		return {
			text: "```markdown\n## Why\n\nShips the topbar segment.\n```",
			model: { provider: "p", id: "m" },
		};
	});
	const out = await suggestPrDescription({
		branch: "feature/ship",
		base: "main",
		commits: ["Add the ship segment", "  "],
		diffStat: " a.ts | 3 +++\n 1 file changed",
		plan: "## Plan\n- [x] Ship it",
		template: "## Why\n\n## Checklist\n- [ ] tests",
	});
	expect(out).toBe("## Why\n\nShips the topbar segment.");
	expect(tier).toBe("cheap");
	expect(seen).toContain("Branch: feature/ship \u2192 main");
	expect(seen).toContain("- Add the ship segment");
	expect(seen).toContain("a.ts | 3");
	expect(seen).toContain("Work plan:\n## Plan");
	expect(seen).toContain("TEMPLATE:\n## Why");
});

test("suggestPrDescription is best-effort: nothing to describe, a throw, or empty output is null", async () => {
	let calls = 0;
	fakeRunner(async () => {
		calls += 1;
		throw new Error("no auth");
	});
	expect(
		await suggestPrDescription({ branch: "b", base: "main", commits: [], diffStat: "" }),
	).toBeNull();
	expect(calls).toBe(0);
	expect(
		await suggestPrDescription({ branch: "b", base: "main", commits: ["x"], diffStat: "" }),
	).toBeNull();
	expect(calls).toBe(1);
	expect(toPrDescription("```\n\n```")).toBeNull();
	expect(toPrDescription("  ## Summary\n\nDone. ")).toBe("## Summary\n\nDone.");
});

const AGENT_INPUT = {
	description: "Find flaky tests and explain why they flake",
	schema: "SCHEMA TEXT",
	allowance: "access up to edit",
	agents: [{ name: "scout", description: "Fast recon" }],
	tools: ["read", "grep"],
	examples: ["---\nname: debugger\n---\nExample."],
};

test("draftAgentDefinition asks the default model once with the schema, allowance, agents, tools and examples", async () => {
	const seen: { prompt: string; tier?: string; maxTokens?: number; signal?: AbortSignal }[] = [];
	fakeRunner(async (req) => {
		seen.push(req);
		return {
			text: "```markdown\n---\nname: flaky-hunter\ndescription: Hunts flakes\n---\nYou hunt flakes.\n```",
			model: { provider: "p", id: "m" },
		};
	});
	expect(await draftAgentDefinition(AGENT_INPUT)).toBe(
		"---\nname: flaky-hunter\ndescription: Hunts flakes\n---\nYou hunt flakes.\n",
	);
	expect(seen).toHaveLength(1);
	expect(seen[0]?.tier).toBe("default");
	expect(seen[0]?.maxTokens).toBe(3000);
	expect(seen[0]?.signal).toBeDefined();
	for (const part of [
		"Find flaky tests",
		"SCHEMA TEXT",
		"access up to edit",
		"- scout: Fast recon",
		"read, grep",
		"name: debugger",
	])
		expect(seen[0]?.prompt).toContain(part);
});

test("draftAgentDefinition degrades to null on a failure, no frontmatter or an empty request", async () => {
	fakeRunner(async () => {
		throw new Error("no-model");
	});
	expect(await draftAgentDefinition(AGENT_INPUT)).toBeNull();
	fakeRunner(async () => ({ text: "Sure! Here you go.", model: { provider: "p", id: "m" } }));
	expect(await draftAgentDefinition(AGENT_INPUT)).toBeNull();
	expect(await draftAgentDefinition({ ...AGENT_INPUT, description: "  " })).toBeNull();
	expect(toAgentDefinitionText("Here:\n---\nname: a\n---\nbody")).toBe("---\nname: a\n---\nbody\n");
});
