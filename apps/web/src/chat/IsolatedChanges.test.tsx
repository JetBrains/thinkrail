import { expect, test } from "bun:test";
import type { SubagentIsolatedSummary, SubagentResourceSummary } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { IsolatedChanges, type IsolatedChangesProps } from "./resources";
import { IsolatedConflictBody, IsolatedRowBadge, isolatedAccessible } from "./resources/isolated";
import { AgentCard } from "./tools/subagent/AgentCard";
import { type IsolatedChangesApi, IsolatedChangesContext } from "./useIsolatedChanges";

const ready: SubagentIsolatedSummary = {
	state: "ready",
	baseTree: "a".repeat(40),
	headTree: "b".repeat(40),
	files: 5,
	added: 120,
	removed: 30,
};

function props(overrides: Partial<IsolatedChangesProps> = {}): IsolatedChangesProps {
	return {
		summary: ready,
		live: false,
		variant: "header",
		onReview: () => {},
		onApply: async () => undefined,
		onDiscard: async () => {},
		...overrides,
	};
}

const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
const has = (markup: string, testId: string) => markup.includes(`data-testid="${testId}"`);

test("each state shows its words and only the actions it allows", () => {
	const readyHtml = html(<IsolatedChanges {...props()} />);
	expect(readyHtml).toContain("Ready to apply");
	expect(readyHtml).toContain("+120");
	expect(readyHtml).toContain("−30");
	for (const id of ["isolated-review", "isolated-apply", "isolated-discard"])
		expect(has(readyHtml, id)).toBe(true);
	expect(has(readyHtml, "isolated-undo")).toBe(false);

	const working = html(<IsolatedChanges {...props({ live: true })} />);
	expect(working).toContain("Working in its worktree");
	for (const id of ["isolated-apply", "isolated-discard", "isolated-undo", "isolated-resolve"])
		expect(has(working, id)).toBe(false);

	const conflict = html(
		<IsolatedChanges
			{...props({ summary: { ...ready, state: "conflict", conflicts: ["a.ts", "b.ts"] } })}
		/>,
	);
	expect(conflict).toContain("Conflicts in 2 files");
	expect(has(conflict, "isolated-resolve")).toBe(true);
	expect(has(conflict, "isolated-apply")).toBe(false);

	const byAgent = html(
		<IsolatedChanges
			{...props({
				summary: { ...ready, state: "applied", appliedBy: "agent", worktreeRemoved: true },
			})}
		/>,
	);
	expect(byAgent).toContain("Applied by agent");
	expect(has(byAgent, "isolated-undo")).toBe(true);
	expect(has(byAgent, "isolated-discard")).toBe(false);

	const empty = html(<IsolatedChanges {...props({ summary: { ...ready, files: 0 } })} />);
	expect(empty).toContain("No changes");
	expect(has(empty, "isolated-apply")).toBe(false);
	expect(has(empty, "isolated-review")).toBe(false);
	expect(has(empty, "isolated-discard")).toBe(true);

	const lost = html(<IsolatedChanges {...props({ summary: { state: "lost", baseTree: "a" } })} />);
	expect(lost).toContain("Worktree lost");
	expect(has(lost, "isolated-discard")).toBe(true);

	const missing = html(
		<IsolatedChanges {...props({ summary: { ...ready, dependencies: "missing" } })} />,
	);
	expect(missing).toContain(t("resources.isolated.dependencies"));
});

test("the row's mark carries the change's size and state, also in the row's accessible name", () => {
	const badge = html(<IsolatedRowBadge summary={ready} live={false} />);
	expect(badge).toContain("+120 −30 · 5 files");
	expect(badge).toContain("Ready to apply");
	expect(isolatedAccessible(t, ready, false)).toBe(
		"own worktree, +120 −30 · 5 files, Ready to apply",
	);
	expect(isolatedAccessible(t, ready, true)).toBe(
		"own worktree, +120 −30 · 5 files, Working in its worktree",
	);
});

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

async function click(container: HTMLElement, testId: string) {
	const button = container.querySelector(`[data-testid="${testId}"]`);
	if (!button) throw new Error(`no ${testId}`);
	await act(async () => {
		button.dispatchEvent(
			new (container.ownerDocument.defaultView ?? window).Event("click", { bubbles: true }),
		);
	});
}

test("Apply, Review and Undo reach the parent; a pending action disables the rest", async () => {
	const calls: string[] = [];
	const value = props({
		onReview: () => calls.push("review"),
		onApply: async (mode) => {
			calls.push(mode);
			return ready;
		},
	});
	await mounted(<IsolatedChanges {...value} />, async (container) => {
		await click(container, "isolated-review");
		await click(container, "isolated-apply");
	});
	await mounted(
		<IsolatedChanges {...value} summary={{ ...ready, state: "applied", appliedBy: "user" }} />,
		async (container) => {
			await click(container, "isolated-undo");
		},
	);
	expect(calls).toEqual(["review", "apply", "undo"]);
	const pending = html(<IsolatedChanges {...props({ pending: "apply", error: "Nope" })} />);
	expect(pending).toMatch(/data-testid="isolated-discard"[^>]*disabled/);
	expect(pending).toContain("Nope");
});

test("the conflict dialog names the files markers cannot hold and offers no markers while any remain", async () => {
	const calls: string[] = [];
	const dialog = (summary: SubagentIsolatedSummary) => (
		<IsolatedConflictBody
			summary={summary}
			busy={false}
			onOpenChange={() => {}}
			onMarkers={() => calls.push("markers")}
		/>
	);
	const conflict: SubagentIsolatedSummary = {
		...ready,
		state: "conflict",
		conflicts: ["a.ts", "logo.png"],
	};
	await mounted(dialog({ ...conflict, unmarkable: ["logo.png"] }), async (container) => {
		const unmarkable = container.querySelector('[data-testid="isolated-conflict-unmarkable"]');
		expect(unmarkable?.textContent).toBe(t("resources.isolated.conflictUnmarkable", { count: 1 }));
		const marked = [...container.querySelectorAll("[data-unmarkable]")].map(
			(item) => item.textContent,
		);
		expect(marked).toEqual([`logo.png · ${t("resources.isolated.noMarkers")}`]);
		const markers = container.querySelector('[data-testid="isolated-conflict-markers"]');
		expect(markers?.hasAttribute("disabled")).toBe(true);
	});
	await mounted(dialog(conflict), async (container) => {
		expect(container.querySelector('[data-testid="isolated-conflict-unmarkable"]')).toBeNull();
		await click(container, "isolated-conflict-markers");
	});
	expect(calls).toEqual(["markers"]);
});

test("the Agent card shows the run's changes from the chat's isolated context", () => {
	const summary: SubagentResourceSummary = {
		childSessionId: "child-1",
		parentSessionId: "chat-1",
		roleName: "worker",
		task: "Edit",
		status: "completed",
		createdAt: new Date(0).toISOString(),
		isolated: ready,
	};
	const api: IsolatedChangesApi = {
		summaryOf: (id) => (id === "child-1" ? summary : undefined),
		controlsFor: (run) =>
			run.isolated
				? {
						summary: run.isolated,
						live: false,
						onApply: async () => undefined,
						onDiscard: async () => {},
					}
				: undefined,
	};
	const details = {
		childSessionId: "child-1",
		roleName: "worker",
		task: "Edit",
		status: "completed",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0,
			turns: 1,
			contextTokens: 0,
		},
		durationMs: 1000,
	};
	const card = (value: IsolatedChangesApi | null) =>
		html(
			<IsolatedChangesContext.Provider value={value}>
				<AgentCard
					toolCallId="call-1"
					toolName="Agent"
					streaming={false}
					args={{ subagent_type: "worker", task: "Edit", access: "isolated" }}
					result={{ content: [{ type: "text", text: "Done" }], details }}
					status="done"
				/>
			</IsolatedChangesContext.Provider>,
		);
	const shown = card(api);
	expect(shown).toContain('data-testid="isolated-changes"');
	expect(shown).toContain('data-variant="card"');
	expect(card(null)).not.toContain('data-testid="isolated-changes"');
});
