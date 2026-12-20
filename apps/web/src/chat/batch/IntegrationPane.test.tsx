import { expect, test } from "bun:test";
import type { SubagentBatch, SubagentBatchMember } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
	IntegrationPane,
	type IntegrationPaneProps,
	type PartsApplyOptions,
} from "./IntegrationPane";
import { partApplyState, partsToApply, strayParts } from "./integrationModel";

const TREE = "a".repeat(40);

function part(label: string, overrides: Partial<SubagentBatchMember> = {}): SubagentBatchMember {
	return {
		label,
		title: `Part ${label} title`,
		childSessionId: `child-${label}`,
		roleName: "worker",
		status: "completed",
		owns: [`src/${label.toLowerCase()}/**`],
		checks: [],
		isolated: {
			state: "ready",
			baseTree: TREE,
			headTree: `h${label}`,
			files: 2,
			added: 9,
			removed: 1,
		},
		...overrides,
	};
}

function batch(overrides: Partial<SubagentBatch> = {}): SubagentBatch {
	return {
		id: "p_000000000001",
		kind: "parallel",
		workspaceId: "w",
		sessionId: "s",
		task: "Add an API and a UI",
		agent: "worker",
		state: "settled",
		blind: false,
		checks: ["bun test"],
		order: ["B", "A"],
		contract: "The API returns `{ ok: true }`.",
		toolCallId: "call-1",
		members: [part("A"), part("B", { outOfBounds: ["src/shared.ts"] })],
		createdAt: 1,
		...overrides,
	};
}

function props(overrides: Partial<IntegrationPaneProps> = {}): IntegrationPaneProps {
	return {
		batch: batch(),
		pending: null,
		error: null,
		onApply: async () => undefined,
		onStop: () => {},
		onDiscard: () => {},
		onReview: () => {},
		onOpenTranscript: () => {},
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

test("the model orders parts, knows what is left to apply and which parts strayed", () => {
	const value = batch({
		members: [
			part("A", { applied: true, isolated: { state: "applied", files: 2 } }),
			part("B", { outOfBounds: ["x.ts"] }),
			part("C", { isolated: { state: "ready", files: 0, headTree: "h" } }),
			part("D", { isolated: { state: "conflict", files: 1, conflicts: ["d.ts"] } }),
		],
		order: ["A", "B", "C", "D"],
	});
	expect(value.members.map(partApplyState)).toEqual(["applied", "waiting", "empty", "conflict"]);
	expect(partsToApply(value).map((member) => member.label)).toEqual(["B", "D"]);
	expect(strayParts(value).map((member) => member.label)).toEqual(["B"]);
});

test("rows follow the apply order with globs, state, size, out-of-bounds files, review and transcript", () => {
	const markup = html(<IntegrationPane {...props()} />);
	const rows = [...markup.matchAll(/data-testid="integration-row" data-label="([A-D])"/g)].map(
		(match) => match[1],
	);
	expect(rows).toEqual(["B", "A"]);
	expect(markup).toContain("src/a/**");
	expect(markup).toContain("Changed files it does not own: src/shared.ts");
	expect(markup).toContain("Not applied yet");
	expect(markup).toContain("The API returns `{ ok: true }`.");
	expect(markup).toContain("Every part finished. Review them, then apply them in order.");
	expect(markup.match(/data-testid="integration-review"/g)).toHaveLength(2);
	expect(markup.match(/data-testid="integration-transcript"/g)).toHaveLength(2);
	expect(markup).toContain("Apply all in order");
	expect(markup).not.toContain('data-testid="integration-stop"');
	const live = html(
		<IntegrationPane
			{...props({
				batch: batch({
					state: "running",
					members: [part("A", { status: "running" }), part("B", { status: "pending" })],
				}),
			})}
		/>,
	);
	expect(live).toContain('data-testid="integration-stop"');
	expect(live).not.toContain("Apply all in order");
	expect(live).toContain("Waiting its turn");
});

test("Apply all without strays applies everything in order; an applied batch shows its integration checks", async () => {
	const calls: [string[] | "all", PartsApplyOptions][] = [];
	await mounted(
		<IntegrationPane
			{...props({
				batch: batch({ members: [part("A"), part("B")] }),
				onApply: async (labels, options) => {
					calls.push([labels, options]);
					return undefined;
				},
			})}
		/>,
		async (container) => {
			await click(container, '[data-testid="integration-apply-all"]');
		},
	);
	expect(calls).toEqual([["all", { mode: "apply", confirmOutOfBounds: false }]]);
	const applied = html(
		<IntegrationPane
			{...props({
				batch: batch({
					state: "applied",
					members: [
						part("A", { applied: true, isolated: { state: "applied", files: 2 } }),
						part("B", { applied: true, isolated: { state: "applied", files: 2 } }),
					],
					integration: [
						{ command: "bun test", state: "passed", output: "ok", durationMs: 1000 },
						{ command: "bun run lint", state: "running" },
					],
				}),
			})}
		/>,
	);
	expect(applied).toContain('data-testid="integration-checks"');
	expect(applied.match(/data-testid="batch-check"/g)).toHaveLength(2);
	expect(applied).toContain("running the integration checks");
	expect(applied).not.toContain('data-testid="integration-apply-all"');
	expect(applied).not.toContain('data-testid="integration-discard"');
});

test("a conflicted part offers Resolve, and after a partial apply the rest is applied or discarded", () => {
	const markup = html(
		<IntegrationPane
			{...props({
				batch: batch({
					order: ["A", "B"],
					members: [
						part("A", { applied: true, isolated: { state: "applied", files: 2 } }),
						part("B", { isolated: { state: "conflict", files: 2, conflicts: ["src/b/x.ts"] } }),
					],
				}),
			})}
		/>,
	);
	expect(markup).toContain('data-testid="integration-resolve"');
	expect(markup).toContain('data-apply="conflict"');
	expect(markup).toContain("Apply the rest in order");
	expect(markup).toContain("Discard the rest");
});
