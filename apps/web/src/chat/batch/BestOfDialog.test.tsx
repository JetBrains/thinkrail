import { expect, test } from "bun:test";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { type BestOfDialogProps, BestOfForm, type BestOfStart } from "./BestOfDialog";

function props(overrides: Partial<BestOfDialogProps> = {}): BestOfDialogProps {
	return {
		source: { kind: "task", task: "Make the flaky test stable." },
		agents: [
			{ name: "worker", maxTurns: 80 },
			{ name: "fixer", maxTurns: 40 },
		],
		defaultAgent: "worker",
		chatModel: { ref: "anthropic/claude-sonnet", name: "Claude Sonnet" },
		models: [{ ref: "openai/gpt-5", name: "GPT-5" }],
		checks: ["bun test", "bun run lint"],
		onStart: async () => {},
		onClose: () => {},
		...overrides,
	};
}

const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);

async function mounted(node: ReactNode, check: (container: HTMLElement) => Promise<void>) {
	type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean; window?: unknown; document?: unknown };
	const globals = globalThis as ReactGlobals;
	const saved = { ...globals };
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globals, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
	});
	const container = dom.document.createElement("div") as unknown as HTMLElement;
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	try {
		await act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>));
		await check(container);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, {
			IS_REACT_ACT_ENVIRONMENT: saved.IS_REACT_ACT_ENVIRONMENT,
			window: saved.window,
			document: saved.document,
		});
	}
}

async function click(container: HTMLElement, selector: string) {
	const target = container.querySelector(selector);
	if (!target) throw new Error(`no ${selector}`);
	await act(async () => {
		target.dispatchEvent(
			new (container.ownerDocument.defaultView ?? window).Event("click", { bubbles: true }),
		);
	});
}

test("the dialog defaults to three candidates on the chat's model, every check on, and the cost", () => {
	const markup = html(<BestOfForm {...props()} />);
	expect(markup).toContain("Make the flaky test stable.");
	expect(markup.match(/data-testid="best-of-model"/g)).toHaveLength(3);
	expect(markup).toContain("Claude Sonnet (this chat&#x27;s model)");
	expect(markup).toContain('data-model="anthropic/claude-sonnet"');
	expect(markup.match(/role="switch" aria-checked="true"/g)).toHaveLength(2);
	expect(markup).toContain("Up to 3 × 80 turns");
	expect(markup).toContain("Start 3 candidates");
	expect(markup).toMatch(/data-testid="best-of-count-3"[^>]*data-active="true"/);
});

test("a plan replaces the task field; no checks and no agents say so", () => {
	const plan = html(
		<BestOfForm
			{...props({ source: { kind: "plan", path: "/w/.thinkrail/context/plans/p.md" } })}
		/>,
	);
	expect(plan).toContain('data-testid="best-of-plan"');
	expect(plan).toContain("p.md");
	expect(plan).not.toContain('data-testid="best-of-task"');
	const bare = html(<BestOfForm {...props({ checks: [], agents: [] })} />);
	expect(bare).toContain("This project has no check commands");
	expect(bare).toContain("No agent that edits files is available.");
	expect(bare).toMatch(/data-testid="best-of-start"[^>]*disabled/);
	const empty = html(<BestOfForm {...props({ source: { kind: "task", task: "  " } })} />);
	expect(empty).toMatch(/data-testid="best-of-start"[^>]*disabled/);
});

test("Start sends the agent, the task, one model per candidate and the chosen checks", async () => {
	const starts: BestOfStart[] = [];
	await mounted(
		<BestOfForm
			{...props({
				onStart: async (start) => {
					starts.push(start);
				},
			})}
		/>,
		async (container) => {
			await click(container, '[data-testid="best-of-count-2"]');
			await click(container, '[data-check="bun run lint"]');
			expect(container.textContent).toContain("Up to 2 × 80 turns");
			await click(container, '[data-testid="best-of-start"]');
		},
	);
	expect(starts).toEqual([
		{
			agent: "worker",
			task: "Make the flaky test stable.",
			candidates: [{ model: "anthropic/claude-sonnet" }, { model: "anthropic/claude-sonnet" }],
			checks: ["bun test"],
		},
	]);
});

test("a refused start shows the host's reason and keeps the dialog", async () => {
	await mounted(
		<BestOfForm
			{...props({
				source: { kind: "plan", path: "/w/p.md" },
				chatModel: null,
				onStart: async (start) => {
					expect(start.task).toBeUndefined();
					expect(start.candidates).toEqual([{}, {}, {}]);
					throw new Error(
						"Best of 3 needs 3 isolated worktrees, but this workspace has 1 of 6 free.",
					);
				},
			})}
		/>,
		async (container) => {
			await click(container, '[data-testid="best-of-start"]');
			expect(container.querySelector('[role="alert"]')?.textContent).toContain(
				"this workspace has 1 of 6 free",
			);
		},
	);
});

test("an agent that pins its model shows it fixed for every candidate and sends no model the pin would override", async () => {
	const pinned = props({
		agents: [
			{ name: "worker", maxTurns: 80 },
			{ name: "fixer", maxTurns: 40, model: { ref: "openai/gpt-5", name: "GPT-5" } },
		],
		defaultAgent: "fixer",
	});
	const markup = html(<BestOfForm {...pinned} />);
	expect(markup.match(/data-testid="best-of-model"/g)).toHaveLength(3);
	expect(markup.match(/GPT-5 \(pinned by fixer\)/g)).toHaveLength(3);
	expect(markup).not.toContain("Claude Sonnet");
	expect(markup.match(/data-testid="best-of-model"[^>]*disabled/g)).toHaveLength(3);
	const starts: BestOfStart[] = [];
	await mounted(
		<BestOfForm
			{...pinned}
			onStart={async (start) => {
				starts.push(start);
			}}
		/>,
		async (container) => {
			await click(container, '[data-testid="best-of-count-2"]');
			await click(container, '[data-testid="best-of-start"]');
		},
	);
	expect(starts).toEqual([
		{
			agent: "fixer",
			task: "Make the flaky test stable.",
			candidates: [{}, {}],
			checks: ["bun test", "bun run lint"],
		},
	]);
});
