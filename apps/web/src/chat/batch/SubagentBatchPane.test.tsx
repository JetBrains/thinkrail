import { expect, test } from "bun:test";
import type { SubagentBatch, SubagentBatchMember } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { SubagentBatchPane, type SubagentBatchPaneProps } from "./SubagentBatchPane";

const TREE = "a".repeat(40);

function member(label: string, overrides: Partial<SubagentBatchMember> = {}): SubagentBatchMember {
	return {
		label,
		childSessionId: `child-${label}`,
		roleName: "worker",
		status: "completed",
		model: `anthropic/model-${label}`,
		checks: [{ command: "bun test", state: "passed", output: "ok", durationMs: 1200 }],
		usage: {
			input: 10,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.125,
			turns: 6,
			contextTokens: 0,
		},
		durationMs: 95_000,
		isolated: {
			state: "ready",
			baseTree: TREE,
			headTree: `h${label}`,
			files: 2,
			added: 9,
			removed: 1,
		},
		changes: [
			{ path: "src/a.ts", status: "modified", added: 5, removed: 1 },
			{ path: `src/only-${label}.ts`, status: "added", added: 4, removed: 0 },
		],
		...overrides,
	};
}

function batch(overrides: Partial<SubagentBatch> = {}): SubagentBatch {
	const { model: _a, ...a } = member("A");
	const { model: _b, ...b } = member("B", {
		checks: [{ command: "bun test", state: "failed", output: "1 failing" }],
	});
	return {
		id: "b_000000000001",
		kind: "best-of",
		workspaceId: "w",
		sessionId: "s",
		task: "Make the flaky test stable.\nMore detail.",
		agent: "worker",
		state: "settled",
		blind: true,
		checks: ["bun test"],
		members: [a, b],
		createdAt: 1,
		...overrides,
	};
}

function props(overrides: Partial<SubagentBatchPaneProps> = {}): SubagentBatchPaneProps {
	return {
		batch: batch(),
		pending: null,
		error: null,
		onReveal: () => {},
		onStop: () => {},
		onDiscard: () => {},
		onApply: async () => undefined,
		onRunChecks: () => {},
		onReviewNotes: () => {},
		onReview: () => {},
		onCompare: () => {},
		onOpenTranscript: () => {},
		...overrides,
	};
}

const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
const has = (markup: string, testId: string) => markup.includes(`data-testid="${testId}"`);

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

test("blind columns: labels, ranking, checks, size, cost, time and turns, never a model", () => {
	const markup = html(<SubagentBatchPane {...props()} />);
	expect(markup.match(/data-testid="batch-column"/g)).toHaveLength(2);
	expect(markup).toContain("Model hidden until you reveal");
	expect(markup).not.toContain("anthropic/model");
	expect(markup).toMatch(/data-label="A"[^>]*data-leader="true"/);
	expect(markup).toContain("#1");
	expect(markup).toContain("1 of 1 passed");
	expect(markup).toContain("0 of 1 passed");
	expect(markup).toContain("$0.125");
	expect(markup).toContain("1 min 35 s");
	expect(markup).toContain("Ranked by checks passed");
	for (const id of ["batch-reveal", "batch-discard", "batch-notes-start", "batch-run-checks"])
		expect(has(markup, id)).toBe(true);
	expect(markup.match(/data-testid="batch-apply"/g)).toHaveLength(2);
	expect(has(markup, "batch-stop")).toBe(false);
});

test("the file matrix lists shared files first, each candidate's change in its column", () => {
	const markup = html(<SubagentBatchPane {...props()} />);
	const rows = [
		...markup.matchAll(/data-testid="batch-file-row" data-path="([^"]+)" data-count="(\d)"/g),
	];
	expect(rows.map((row) => [row[1], row[2]])).toEqual([
		["src/a.ts", "2"],
		["src/only-A.ts", "1"],
		["src/only-B.ts", "1"],
	]);
	expect(markup).toContain("+5 −1");
	expect(markup).toContain("new +4");
});

test("revealed models show; a live batch offers Stop and no Apply; an applied one only its result", () => {
	const revealed = html(
		<SubagentBatchPane
			{...props({
				batch: batch({ blind: false, members: [member("A"), member("B")] }),
			})}
		/>,
	);
	expect(revealed).toContain("anthropic/model-A");
	expect(has(revealed, "batch-reveal")).toBe(false);
	const live = html(
		<SubagentBatchPane
			{...props({
				batch: batch({
					state: "running",
					members: [
						member("A", { status: "running", checks: [] }),
						member("B", { status: "preparing" }),
					],
				}),
			})}
		/>,
	);
	expect(has(live, "batch-stop")).toBe(true);
	expect(has(live, "batch-apply")).toBe(false);
	expect(live).toContain("Preparing its worktree");
	const applied = html(
		<SubagentBatchPane
			{...props({
				batch: batch({
					state: "applied",
					winner: "A",
					blind: false,
					members: [
						member("A", { applied: true, isolated: { state: "applied", files: 2 } }),
						member("B", { isolated: { state: "discarded", files: 2 } }),
					],
				}),
			})}
		/>,
	);
	expect(applied).toContain("Applied A; the other candidates were discarded.");
	for (const id of ["batch-apply", "batch-discard", "batch-reveal", "batch-stop"])
		expect(has(applied, id)).toBe(false);
});

test("a check every candidate failed the same way is flagged as the environment", () => {
	const failing = { command: "bun test", state: "failed" as const, output: "missing dep" };
	const markup = html(
		<SubagentBatchPane
			{...props({
				batch: batch({
					members: [member("A", { checks: [failing] }), member("B", { checks: [failing] })],
				}),
			})}
		/>,
	);
	expect(markup).toContain('data-testid="batch-environment"');
	expect(markup).toContain("Every candidate failed bun test the same way");
});

test("Apply winner reaches the parent; a conflicted candidate offers Resolve instead", async () => {
	const calls: string[] = [];
	await mounted(
		<SubagentBatchPane
			{...props({
				onApply: async (label, mode) => {
					calls.push(`${label}:${mode}`);
					return batch({ state: "applied", winner: label });
				},
			})}
		/>,
		async (container) => {
			await click(container, '[data-label="B"] [data-testid="batch-apply"]');
		},
	);
	expect(calls).toEqual(["B:apply"]);
	const conflicted = html(
		<SubagentBatchPane
			{...props({
				batch: batch({
					members: [
						member("A", { isolated: { state: "conflict", files: 2, conflicts: ["src/a.ts"] } }),
						member("B"),
					],
				}),
			})}
		/>,
	);
	expect(conflicted).toContain("Resolve A…");
	expect(conflicted).toContain("Apply B");
});
