import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { ReviewComment, ReviewSnapshot } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "../store";
import * as wireTransport from "../transport/wireTransport";
import { ReviewPanel } from "./ReviewPanel";

const initial = useAppStore.getState();
const requests: { method: string; params: unknown }[] = [];
let restore: () => void = () => {};

function finding(
	id: string,
	round: number,
	status: ReviewComment["status"],
	overrides: Partial<ReviewComment> = {},
): ReviewComment {
	return {
		id,
		reviewId: "rev",
		kind: "review",
		anchor: null,
		body: `Finding ${id}`,
		status,
		anchorState: "anchored",
		author: "agent",
		sessionId: "chat-1",
		loop: { id: "loop-1", round, childSessionId: "reviewer-1" },
		createdAt: 1,
		...overrides,
	};
}

const COMMENTS: ReviewComment[] = [
	finding("fixed", 1, "resolved", {
		resolveNote: "Guard added.",
		triage: { action: "fix", reason: "Guard added.", by: "agent", at: 2 },
	}),
	finding("dismissed", 1, "dismissed", {
		resolveNote: "Intended behaviour.",
		triage: { action: "dismiss", reason: "Intended behaviour.", by: "agent", at: 2 },
	}),
	finding("escalated", 1, "sent", {
		triage: { action: "escalate", reason: "Keep the old API?", by: "agent", at: 2 },
	}),
	finding("open", 2, "sent"),
	finding("overridden", 2, "sent", { triage: { action: "fix", by: "user", at: 3 } }),
	{
		id: "mine",
		reviewId: "rev",
		kind: "inline",
		anchor: {
			path: "src/a.ts",
			side: "worktree",
			selectors: [{ kind: "lineRange", startLine: 3, endLine: 3 }],
		},
		body: "My own remark.",
		status: "draft",
		anchorState: "anchored",
		createdAt: 1,
	},
];

beforeEach(() => {
	useAppStore.setState(initial, true);
	requests.length = 0;
	const snapshot: ReviewSnapshot = {
		review: { id: "rev", workspaceId: "ws", status: "open", baseSha: "base", createdAt: 0 },
		comments: COMMENTS,
	};
	useAppStore.setState({ reviewsByWorkspace: { ws: snapshot } });
	const transport = {
		request: async (method: string, params: unknown) => {
			requests.push({ method, params });
			return COMMENTS[0];
		},
	} as unknown as ReturnType<typeof wireTransport.getTransport>;
	const spy = spyOn(wireTransport, "getTransport").mockReturnValue(transport);
	restore = () => spy.mockRestore();
});

afterEach(() => {
	restore();
	useAppStore.setState(initial, true);
});

class Observer {
	observe() {}
	unobserve() {}
	disconnect() {}
}

async function mounted(
	check: (container: HTMLElement, click: (selector: string) => Promise<void>) => Promise<void>,
) {
	type ReactGlobals = {
		IS_REACT_ACT_ENVIRONMENT?: boolean;
		window?: unknown;
		document?: unknown;
		requestAnimationFrame?: unknown;
		cancelAnimationFrame?: unknown;
		ResizeObserver?: unknown;
		MutationObserver?: unknown;
	};
	const globals = globalThis as ReactGlobals;
	const saved = {
		IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
		window: globals.window,
		document: globals.document,
		requestAnimationFrame: globals.requestAnimationFrame,
		cancelAnimationFrame: globals.cancelAnimationFrame,
		ResizeObserver: globals.ResizeObserver,
		MutationObserver: globals.MutationObserver,
	};
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	Object.assign(globals, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		ResizeObserver: Observer,
		MutationObserver: Observer,
	});
	const container = dom.document.createElement("div") as unknown as HTMLElement;
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	const click = async (selector: string) => {
		const target = container.querySelector(selector);
		if (!target) throw new Error(`no ${selector}`);
		await act(async () => {
			target.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
	};
	try {
		await act(async () =>
			root.render(
				<TooltipProvider>
					<ReviewPanel workspaceId="ws" failed={false} />
				</TooltipProvider>,
			),
		);
		await check(container, click);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, saved);
	}
}

const row = (id: string) => `[data-testid="review-comment"][data-focus-row="${id}"]`;

test("loop findings group by reviewer round with triage chips and reasons; the user's own comment stays in its file", async () => {
	await mounted(async (container) => {
		const sections = [...container.querySelectorAll('[data-testid="review-loop-section"]')];
		expect(sections.map((section) => section.getAttribute("data-round"))).toEqual(["1", "2"]);
		expect(sections[0]?.textContent).toContain("Reviewer · round 1");
		expect(
			sections[0]?.querySelector('[data-testid="review-loop-section-tally"]')?.textContent,
		).toBe("3 findings: 1 fixed · 1 dismissed · 1 escalated");
		expect(sections[0]?.getAttribute("data-escalated")).toBe("true");
		const chips = [...container.querySelectorAll('[data-testid="review-comment-triage"]')].map(
			(chip) => chip.textContent,
		);
		expect(chips).toEqual(["Fixed", "Dismissed", "Needs you", "Open", "Open · by you"]);
		expect(
			container.querySelector(`${row("dismissed")} [data-testid="review-comment-reason"]`)
				?.textContent,
		).toBe("Dismissed: Intended behaviour.");
		expect(
			container.querySelector(`${row("escalated")} [data-testid="review-comment-reason"]`)
				?.textContent,
		).toBe("Question: Keep the old API?");
		const files = [...container.querySelectorAll('[data-testid="review-file-section"]')];
		expect(files.map((file) => file.getAttribute("data-path"))).toEqual(["src/a.ts"]);
		expect(
			container.querySelector(`${row("open")} [data-testid="review-comment-override-fix"]`),
		).toBeNull();
		expect(
			container.querySelector(`${row("open")} [data-testid="review-comment-fix-anyway"]`),
		).toBeNull();
	});
});

test("Override: Fix and Dismiss on an escalated finding, Fix anyway on a dismissed or fixed one", async () => {
	await mounted(async (_container, click) => {
		await click(`${row("escalated")} [data-testid="review-comment-override-fix"]`);
		await click(`${row("escalated")} [data-testid="review-comment-override-dismiss"]`);
		await click(`${row("dismissed")} [data-testid="review-comment-fix-anyway"]`);
		await click(`${row("fixed")} [data-testid="review-comment-fix-anyway"]`);
		expect(requests).toEqual([
			{
				method: "review.commentOverride",
				params: { workspaceId: "ws", commentId: "escalated", action: "fix" },
			},
			{
				method: "review.commentOverride",
				params: { workspaceId: "ws", commentId: "escalated", action: "dismiss" },
			},
			{
				method: "review.commentOverride",
				params: { workspaceId: "ws", commentId: "dismissed", action: "fix" },
			},
			{
				method: "review.commentOverride",
				params: { workspaceId: "ws", commentId: "fixed", action: "fix" },
			},
		]);
	});
});
