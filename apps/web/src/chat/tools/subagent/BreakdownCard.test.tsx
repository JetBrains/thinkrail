import { expect, test } from "bun:test";
import type {
	BreakdownEdit,
	BreakdownResponse,
	DelegateParallelArgs,
	ParallelBreakdown,
} from "@thinkrail/contracts";
import type { ToolInteraction, ToolRenderProps } from "@thinkrail/extension-api/web";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { type ChatActions, ChatActionsContext } from "../../ChatActions";
import { BreakdownCard } from "./BreakdownCard";
import { breakdownEdits, budgetFormula, raiseTarget } from "./breakdownModel";

const ARGS = {
	goal: "Add settings",
	contract: "Settings are `{ theme: string }`.",
	parts: [
		{ title: "API", task: "Serve them.", owns: ["src/api/**"] },
		{ title: "UI", task: "Show them.", owns: ["src/ui/**", "src/shared.ts"] },
		{ title: "Shared", task: "Types.", owns: ["src/**/*.ts"] },
		{ title: "Docs", task: "Document.", owns: ["docs/**"] },
	],
};

function evaluation(edits?: BreakdownEdit[]): ParallelBreakdown {
	const labels = edits?.map((edit) => edit.label) ?? ["A", "B", "C", "D"];
	return {
		goal: ARGS.goal,
		contract: ARGS.contract,
		parts: labels.map((label, index) => ({
			label,
			title: ARGS.parts[index]?.title ?? label,
			agent: "worker",
			task: "t",
			model: "anthropic/claude-opus-4-5",
			owns: edits?.[index]?.owns ?? ARGS.parts[index]?.owns ?? [],
			files: 3,
			turns: 80,
		})),
		overlaps: labels.includes("C")
			? [{ labels: ["B", "C"], files: ["src/shared.ts"], count: 3 }]
			: [],
		budget: { turns: labels.length * 80, used: 0, limit: 200, max: 400 },
	};
}

function interaction(
	responses: BreakdownResponse[],
	state: Partial<ToolInteraction["state"]> = {},
): ToolInteraction {
	return {
		state: { superseded: false, ended: false, accepting: true, ...state },
		respond: async (value) => {
			responses.push(value as BreakdownResponse);
		},
		focusScope: {},
		prepareLayoutChange: () => () => {},
		focusComposer: () => {},
		focusTranscript: () => {},
		mayClaimFocus: () => false,
		landingChord: "",
	};
}

function actions(checks: (BreakdownEdit[] | undefined)[], opened: string[] = []): ChatActions {
	return {
		cancelAutomaticReveal: () => {},
		focusComposer: () => {},
		focusToolCall: () => {},
		mayClaimFocus: () => false,
		landingChord: "",
		openSubagentTranscript: () => {},
		respondToTool: async () => {},
		resultOpener: () => undefined,
		revealChatElement: () => {},
		checkBreakdown: async (_args: DelegateParallelArgs, edits?: BreakdownEdit[]) => {
			checks.push(edits);
			return evaluation(edits);
		},
		openParallelBatch: (toolCallId) => opened.push(toolCallId),
	};
}

function props(overrides: Partial<ToolRenderProps> = {}): ToolRenderProps {
	return {
		toolCallId: "call-1",
		toolName: "delegate_parallel",
		args: ARGS,
		result: undefined,
		status: "running",
		streaming: false,
		...overrides,
	};
}

async function mounted(
	node: ReactNode,
	chat: ChatActions,
	check: (container: HTMLElement) => Promise<void>,
) {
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
		await act(async () =>
			root.render(
				<TooltipProvider>
					<ChatActionsContext.Provider value={chat}>{node}</ChatActionsContext.Provider>
				</TooltipProvider>,
			),
		);
		await settle();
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

async function settle(): Promise<void> {
	await act(async () => {
		await Bun.sleep(350);
	});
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

function disabled(container: HTMLElement, selector: string): boolean {
	return container.querySelector(selector)?.hasAttribute("disabled") ?? false;
}

test("the model's budget formula, the raise target and the user's edits", () => {
	expect(budgetFormula([80, 80, 80, 80])).toBe("4 × 80 = 320");
	expect(budgetFormula([80, 40])).toBe("80 + 40 = 120");
	expect(raiseTarget({ turns: 320, used: 0, limit: 200, max: 400 })).toBe(320);
	expect(raiseTarget({ turns: 320, used: 0, limit: 200, max: 250 })).toBe(250);
	expect(raiseTarget({ turns: 160, used: 0, limit: 200, max: 400 })).toBeUndefined();
	expect(raiseTarget({ turns: 320, used: 0, limit: 200, max: 200 })).toBeUndefined();
	const parts = [
		{ label: "A", title: "a", agent: "worker", task: "t", owns: ["a/**"] },
		{ label: "B", title: "b", agent: "worker", task: "t", owns: ["b/**"] },
	];
	expect(breakdownEdits(parts, {}, [])).toBeUndefined();
	expect(breakdownEdits(parts, { B: "b/**\n\n c.ts " }, [])).toEqual([
		{ label: "A", owns: ["a/**"] },
		{ label: "B", owns: ["b/**", "c.ts"] },
	]);
	expect(breakdownEdits(parts, {}, ["A"])).toEqual([{ label: "B", owns: ["b/**"] }]);
});

test("the card shows the contract, each part's agent, model and globs, the overlap and the budget; overlapping parts cannot be approved", async () => {
	const checks: (BreakdownEdit[] | undefined)[] = [];
	const responses: BreakdownResponse[] = [];
	await mounted(
		<BreakdownCard {...props({ interaction: interaction(responses) })} />,
		actions(checks),
		async (container) => {
			expect(checks).toEqual([undefined]);
			const text = container.textContent ?? "";
			expect(text).toContain("Split into 4 parallel parts");
			expect(text).toContain("Settings are `{ theme: string }`.");
			expect(container.querySelectorAll('[data-testid="breakdown-part"]')).toHaveLength(4);
			expect(text).toContain("worker on anthropic/claude-opus-4-5 · up to 80 turns");
			expect(container.querySelector('[data-label="B"]')?.textContent).toContain("src/shared.ts");
			const overlap = container.querySelector('[data-testid="breakdown-overlap"]');
			expect(overlap?.textContent).toBe("B and C both own src/shared.ts and 2 more");
			const budget = container.querySelector('[data-testid="breakdown-budget"]');
			expect(budget?.textContent).toBe("Turns: 4 × 80 = 320 > 200, this request's subagent budget");
			expect(budget?.getAttribute("data-over")).toBe("true");
			expect(disabled(container, '[data-testid="breakdown-approve"]')).toBe(true);
			expect(container.querySelector('[data-testid="breakdown-approve-raise"]')?.textContent).toBe(
				"Approve and raise budget to 320",
			);
			expect(
				container.querySelector('[data-testid="breakdown-card"]')?.getAttribute("data-state"),
			).toBe("open");
		},
	);
	expect(responses).toEqual([]);
});

test("Edit removes a part, the host checks again, and Approve sends the edits; Approve and raise sends the raise", async () => {
	const checks: (BreakdownEdit[] | undefined)[] = [];
	const responses: BreakdownResponse[] = [];
	await mounted(
		<BreakdownCard {...props({ interaction: interaction(responses) })} />,
		actions(checks),
		async (container) => {
			await click(container, '[data-testid="breakdown-edit"]');
			expect(container.querySelectorAll('[data-testid="breakdown-globs"]')).toHaveLength(4);
			await click(container, '[data-label="C"] [data-testid="breakdown-remove"]');
			await settle();
			expect(checks.at(-1)).toEqual([
				{ label: "A", owns: ["src/api/**"] },
				{ label: "B", owns: ["src/ui/**", "src/shared.ts"] },
				{ label: "D", owns: ["docs/**"] },
			]);
			expect(container.querySelector('[data-testid="breakdown-overlap"]')).toBeNull();
			expect(disabled(container, '[data-testid="breakdown-approve"]')).toBe(false);
			expect(container.querySelector('[data-testid="breakdown-budget"]')?.textContent).toBe(
				"Turns: 3 × 80 = 240 > 200, this request's subagent budget",
			);
			await click(container, '[data-testid="breakdown-approve-raise"]');
		},
	);
	expect(responses).toEqual([
		{
			decision: "approve",
			parts: [
				{ label: "A", owns: ["src/api/**"] },
				{ label: "B", owns: ["src/ui/**", "src/shared.ts"] },
				{ label: "D", owns: ["docs/**"] },
			],
			raiseTo: 240,
		},
	]);
});

test("Reject sends the decision; a card the host is not waiting on cannot answer", async () => {
	const responses: BreakdownResponse[] = [];
	await mounted(
		<BreakdownCard {...props({ interaction: interaction(responses) })} />,
		actions([]),
		async (container) => {
			await click(container, '[data-testid="breakdown-reject"]');
			await click(container, '[data-testid="breakdown-reject-send"]');
		},
	);
	expect(responses).toEqual([{ decision: "reject" }]);
	await mounted(
		<BreakdownCard {...props({ interaction: interaction([], { accepting: false }) })} />,
		actions([]),
		async (container) => {
			expect(disabled(container, '[data-testid="breakdown-reject"]')).toBe(true);
			expect(container.textContent).not.toContain("Your input is needed");
		},
	);
});

test("a decided card shows the decision and opens the integration; a refused call shows why", async () => {
	const opened: string[] = [];
	const approved: BreakdownResponse = {
		decision: "approve",
		parts: [
			{ label: "A", owns: ["src/api/**"] },
			{ label: "B", owns: ["src/ui/**"] },
		],
	};
	await mounted(
		<BreakdownCard
			{...props({
				status: "done",
				result: { content: [], details: approved },
				interaction: interaction([], { response: approved, accepting: false }),
			})}
		/>,
		actions([], opened),
		async (container) => {
			expect(container.querySelector('[data-testid="breakdown-decision"]')?.textContent).toBe(
				"Approved 2 parts; they start one at a time, each in its own worktree.",
			);
			expect(container.querySelector('[data-testid="breakdown-approve"]')).toBeNull();
			await click(container, '[data-testid="breakdown-open"]');
		},
	);
	expect(opened).toEqual(["call-1"]);
	const refused = renderToStaticMarkup(
		<BreakdownCard
			{...props({
				status: "error",
				result: { content: [{ type: "text", text: "Refused: a breakdown has 2–4 parts, not 5." }] },
				interaction: interaction([], { ended: true, accepting: false }),
			})}
		/>,
	);
	expect(refused).toContain('data-state="refused"');
	expect(refused).toContain("Refused: a breakdown has 2–4 parts, not 5.");
	const rejected = renderToStaticMarkup(
		<BreakdownCard
			{...props({
				status: "done",
				interaction: interaction([], {
					response: { decision: "reject", reason: "Split by layer" },
					accepting: false,
				}),
			})}
		/>,
	);
	expect(rejected).toContain("Rejected: Split by layer");
});
