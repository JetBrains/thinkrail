import { expect, test } from "bun:test";
import { DEFAULT_CONFIG, type WireModel } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentChecksGroup } from "./SubagentChecksSettings";
import { SubagentModelGroup, type SubagentModels } from "./SubagentModelSettings";

const GPT: WireModel = {
	provider: "openai",
	id: "gpt-6",
	name: "GPT 6",
	contextWindow: 400_000,
	reasoning: true,
	thinkingLevels: [],
};

const AUTO: SubagentModels = {
	subagentStrongestModel: DEFAULT_CONFIG.subagentStrongestModel,
	subagentFastModel: DEFAULT_CONFIG.subagentFastModel,
	subagentAdvisorModel: DEFAULT_CONFIG.subagentAdvisorModel,
};

function models(values: SubagentModels, changed = false): string {
	const reset = { changed, onReset: () => {} };
	return renderToStaticMarkup(
		<TooltipProvider>
			<SubagentModelGroup
				models={[GPT]}
				values={values}
				resets={{
					subagentStrongestModel: reset,
					subagentFastModel: reset,
					subagentAdvisorModel: reset,
				}}
				onChange={() => {}}
			/>
		</TooltipProvider>,
	);
}

function trigger(markup: string, testId: string): string {
	const start = markup.indexOf(`data-testid="${testId}"`);
	if (start < 0) throw new Error(`missing ${testId}`);
	return markup.slice(start, markup.indexOf("</button>", start));
}

test("the Models group shows the strongest, fast and advisor pickers on their auto defaults", () => {
	const markup = models(AUTO);
	expect(markup).toContain('data-testid="subagents-models"');
	for (const id of ["subagents-strongest-model", "subagents-fast-model", "subagents-advisor-model"])
		expect(markup).toContain(`data-setting-id="${id}"`);
	expect(trigger(markup, "subagents-strongest-model")).toContain(">Auto<");
	expect(trigger(markup, "subagents-fast-model")).toContain(">Auto<");
	expect(trigger(markup, "subagents-advisor-model")).toContain(
		">Strongest, other provider (auto)<",
	);
	expect(markup).not.toContain("data-changed");
});

test("a chosen model or the same-provider advisor shows on its trigger, with Reset", () => {
	const markup = models(
		{ ...AUTO, subagentFastModel: GPT, subagentAdvisorModel: "strongest-same-provider" },
		true,
	);
	expect(trigger(markup, "subagents-fast-model")).toContain(">GPT 6<");
	expect(trigger(markup, "subagents-advisor-model")).toContain(">Strongest, same provider (auto)<");
	expect(markup).toContain('data-changed="true"');
});

function checks(checkCommands?: string[]): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<SubagentChecksGroup
				project={{ id: "p1", name: "Shop", ...(checkCommands ? { checkCommands } : {}) }}
				onChange={() => {}}
			/>
		</TooltipProvider>,
	);
}

test("the project's checks are one command per line with a detect action and the project scope", () => {
	const markup = checks(["bun run test", "bun run lint"]);
	expect(markup).toContain('data-scope="project"');
	expect(markup).toContain('data-setting-id="subagents-checks"');
	expect(markup).toContain("bun run test\nbun run lint</textarea>");
	expect(markup).toContain('aria-label="Check commands for Shop"');
	expect(markup).toContain('data-testid="subagents-checks-detect"');
	expect(markup).not.toContain('data-testid="subagents-checks-none"');
	const save = markup.match(/<button[^>]*data-testid="subagents-checks-save"[^>]*>/)?.[0] ?? "";
	expect(save).toContain('disabled=""');
	expect(checks()).toContain('data-testid="subagents-checks-none"');
	expect(checks([])).toContain("No checks yet.");
});
