import { expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import {
	type BubbleResources,
	IslandBubbles,
	type IslandBubblesProps,
	RECENT_FINISH_MS,
	recentFinishes,
} from "./IslandBubbles";

const resources: BubbleResources = { commands: 0, subagents: 0, mcpAttention: 0, finishedAt: [] };
const props: IslandBubblesProps = {
	placement: "island",
	resources,
	openColumn: null,
	onOpenCard: () => {},
	onOpenFinished: () => {},
	queue: { steering: [], followUp: [] },
	onEditQueued: () => {},
	onRemoveQueued: () => {},
};
const render = (overrides: Partial<IslandBubblesProps>) =>
	renderToStaticMarkup(<IslandBubbles {...props} {...overrides} />);

test("nothing in the background renders no bubbles at all", () => {
	expect(render({})).toBe("");
	expect(render({ resources: null })).toBe("");
});

test("each kind of background work gets its own counted bubble in a fixed order", () => {
	const html = render({
		resources: { ...resources, commands: 1, subagents: 2, mcpAttention: 1 },
		queue: { steering: ["keep the pill"], followUp: [] },
	});
	const order = ["subagents", "commands", "stack", "mcp", "queue"].map((id) =>
		html.indexOf(`data-testid="island-bubble-${id}"`),
	);
	expect(order.every((index) => index > -1)).toBe(true);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(html).toContain('aria-label="2 subagents running"');
	expect(html).toContain('aria-label="1 command running"');
	expect(html).toContain('aria-label="1 MCP server needs attention"');
	expect(html).toContain('aria-label="1 queued message"');
	expect(html).toMatch(/data-testid="island-bubble-stack"[^>]*aria-label="3 in the background"/);
	expect(html).toMatch(/data-testid="island-bubble-stack"[^>]*class="[^"]*@md:hidden/);
	expect(html).toMatch(/data-testid="island-bubble-queue"[^>]*data-live="false"/);
	expect(html).toMatch(/data-testid="island-bubble-mcp"[^>]*class="[^"]*text-feedback-warning/);
});

test("the resource bubbles open the card and mark the column it shows; the queue keeps its own card", () => {
	const html = render({
		resources: { ...resources, commands: 1, subagents: 1, mcpAttention: 1 },
		queue: { steering: ["later"], followUp: [] },
		openColumn: "command",
	});
	for (const id of ["subagents", "commands", "stack", "mcp"])
		expect(html).toMatch(
			new RegExp(`data-testid="island-bubble-${id}"[^>]*data-resources-opener=""`),
		);
	expect(html).toMatch(/data-testid="island-bubble-commands"[^>]*aria-expanded="true"/);
	expect(html).toMatch(/data-testid="island-bubble-subagents"[^>]*aria-expanded="false"/);
	expect(html).toMatch(/data-testid="island-bubble-commands"[^>]*data-state="open"/);
	expect(html).not.toMatch(/data-testid="island-bubble-queue"[^>]*data-resources-opener/);
	expect(html).toMatch(/data-testid="island-bubble-queue"[^>]*aria-haspopup="dialog"/);
});

test("a subagent that asks the user puts an attention dot on the Subagents and stack bubbles", () => {
	const html = render({
		resources: { ...resources, commands: 1, subagents: 2, subagentsNeedYou: 1 },
	});
	expect(html).toMatch(/data-testid="island-bubble-subagents"[^>]*data-attention="true"/);
	expect(html).toMatch(/data-testid="island-bubble-stack"[^>]*data-attention="true"/);
	expect(html).not.toMatch(/data-testid="island-bubble-commands"[^>]*data-attention/);
	expect(html).toContain('aria-label="2 subagents running, a question waits for you"');
	expect(html).toContain("bg-feedback-warning");
});

test("a single kind needs no stack, and the footer placement uses the small bubbles", () => {
	const html = render({ placement: "footer", resources: { ...resources, commands: 1 } });
	expect(html).not.toContain("island-bubble-stack");
	expect(html).toContain('data-placement="footer"');
	expect(html).toMatch(/data-testid="island-bubble-commands"[^>]*class="[^"]*h-24/);
});

test("only finishes inside the recent window count, and none from the future", () => {
	const now = 100_000;
	expect(recentFinishes([now - 1_000, now - RECENT_FINISH_MS, now - 30_000, now + 5], now)).toEqual(
		[now - 1_000],
	);
});

test("✓N counts recent finishes and reveals the Resources tool instead of opening the card", async () => {
	type ReactGlobals = {
		IS_REACT_ACT_ENVIRONMENT?: boolean | undefined;
		window?: unknown;
		document?: unknown;
	};
	const globals = globalThis as ReactGlobals;
	const saved = {
		IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
		window: globals.window,
		document: globals.document,
	};
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globals, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
	});
	const calls: string[] = [];
	const container = dom.document.createElement("div");
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	try {
		await act(async () =>
			root.render(
				<IslandBubbles
					{...props}
					resources={{ ...resources, finishedAt: [Date.now() - 1_000, Date.now() - 2_000] }}
					onOpenCard={(column) => calls.push(`card:${column}`)}
					onOpenFinished={() => calls.push("tool")}
				/>,
			),
		);
		const finished = container.querySelector('[data-testid="island-bubble-finished"]');
		if (!finished) throw new Error("no ✓N bubble");
		expect(finished.getAttribute("aria-label")).toBe("2 just finished");
		expect(finished.hasAttribute("data-resources-opener")).toBe(false);
		expect(finished.hasAttribute("aria-expanded")).toBe(false);
		await act(async () => {
			finished.dispatchEvent(new dom.Event("click", { bubbles: true, cancelable: true }));
		});
		expect(calls).toEqual(["tool"]);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, saved);
	}
});
