import { describe, expect, test } from "bun:test";
import { applyLocale } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { type ChatActions, ChatActionsContext } from "./ChatActions";
import type { ChatRow, TurnDividerData } from "./rows";
import { ChatTurnView, TurnDivider } from "./turns";

function renderRow(row: ChatRow, isFinalAnswer: boolean): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<ChatTurnView row={row} agentResponded isFinalAnswer={isFinalAnswer} />
		</TooltipProvider>,
	);
}

describe("message copy layout", () => {
	test("keeps the copy action visible where there is no hover", () => {
		const html = renderRow({ kind: "markdown", id: "answer", text: "Final answer" }, true);
		const classes = html.match(/<button[^>]*data-testid="chat-copy"[^>]*>/)?.[0] ?? "";

		expect(classes).not.toContain(" opacity-0");
		expect(classes).toContain("[@media(hover:hover)]:opacity-0");
	});

	test("places an assistant copy action inside the bottom-left content band", () => {
		const html = renderRow({ kind: "markdown", id: "answer", text: "100. Final answer" }, true);

		expect(html).toContain("pl-24");
		expect(html).toContain("list-inside");
		expect(html).toContain("bottom-0 left-0");
		expect(html).not.toContain("pb-24");
	});

	test("places a user copy action inside the bottom-right content band", () => {
		const html = renderRow(
			{
				kind: "user",
				id: "prompt",
				message: { role: "user", content: "User prompt", timestamp: 0 },
			},
			false,
		);

		expect(html).toContain("pr-24");
		expect(html).toContain("right-0 bottom-8");
		expect(html).not.toContain("pb-24");
	});
});

function footerHtml(data: Partial<TurnDividerData>): string {
	const row: ChatRow = {
		kind: "divider",
		id: "s1:divider",
		data: {
			outcome: "done",
			elapsedMs: null,
			toolCount: 0,
			specs: [],
			changedFiles: [],
			artifacts: [],
			receipt: null,
			...data,
		},
	};
	return renderRow(row, false);
}

function footerText(data: Partial<TurnDividerData>): string {
	const status = footerHtml(data).match(/data-testid="turn-divider-status"[^>]*>(.*?)<\/span>/);
	return status?.[1]?.replace(/<[^>]+>/g, "") ?? "";
}

describe("round footer", () => {
	test("lists the round's artifacts by their name inside the artifacts folder", () => {
		const html = footerHtml({
			artifacts: [
				{ path: ".thinkrail/context/mockups/a.html", label: "mockups/a.html" },
				{ path: ".thinkrail/context/report.md", label: "report.md" },
			],
		});
		expect(html).toContain('data-testid="turn-divider-artifacts"');
		expect(html).toContain("2 artifacts");
		expect(footerHtml({ artifacts: [] })).not.toContain("turn-divider-artifacts");
	});

	test("puts the outcome and elapsed time first on the one footer line", () => {
		expect(footerText({ outcome: "done", elapsedMs: 42_000, toolCount: 5 })).toBe("Done in 42s");
		expect(footerHtml({ outcome: "done", elapsedMs: 42_000, toolCount: 5 })).toContain(
			"5 tool calls",
		);
		expect(footerText({ outcome: "stopped", elapsedMs: 75_000 })).toBe("Stopped after 1m 15s");
		expect(footerText({ outcome: "error", elapsedMs: 12_000 })).toBe("Error after 12s");
	});

	test("drops a time under one second", () => {
		expect(footerText({ outcome: "done", elapsedMs: 400 })).toBe("Done");
		expect(footerText({ outcome: "stopped", elapsedMs: null })).toBe("Stopped");
	});

	test("an immediate error with nothing else to report is just the thin line", () => {
		const html = footerHtml({ outcome: "error", elapsedMs: 300 });
		expect(html).not.toContain("turn-divider-status");
		expect(html).not.toContain("data-chat-fold-root");
	});

	test("a round cut short by a steer keeps only its time and counts", () => {
		const html = footerHtml({ outcome: null, elapsedMs: 8_000, toolCount: 2 });
		expect(html).not.toContain("turn-divider-status");
		expect(html).toContain("8s");
		expect(html).toContain("2 tool calls");
	});
});

test("a chip with one artifact is a disclosure too: it expands a one-row list and reveals its tool", async () => {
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
	const click = (element: Element | null) =>
		act(async () => {
			element?.dispatchEvent(new dom.Event("click", { bubbles: true, cancelable: true }));
		});
	const render = (onOpenChange: ((path: string) => void) | undefined) =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<TurnDivider
						id="single-artifact-divider"
						data={{
							outcome: "done",
							elapsedMs: null,
							toolCount: 1,
							specs: [],
							changedFiles: ["notes.txt"],
							artifacts: [],
							receipt: null,
						}}
						onOpenSpec={(path) => calls.push(`spec:${path}`)}
						onOpenChange={onOpenChange}
						onOpenArtifact={(path) => calls.push(`artifact:${path}`)}
						onReveal={(tab) => calls.push(`reveal:${tab}`)}
					/>
				</TooltipProvider>,
			),
		);
	try {
		await render((path) => calls.push(`change:${path}`));
		const chip = container.querySelector('[data-testid="turn-divider-files"]');
		expect(chip?.getAttribute("aria-expanded")).toBe("false");
		expect(chip?.lastElementChild?.tagName.toLowerCase()).toBe("svg");
		expect(container.querySelector('[data-testid="turn-divider-files-list"]')).toBeNull();

		await click(chip);
		expect(calls).toEqual(["reveal:changes"]);
		expect(chip?.getAttribute("aria-expanded")).toBe("true");
		const items = container.querySelectorAll('[data-testid="turn-divider-files-list-item"]');
		expect(items.length).toBe(1);

		await click(items[0] ?? null);
		expect(calls).toEqual(["reveal:changes", "change:notes.txt"]);

		expect(items[0]?.hasAttribute("disabled")).toBe(false);
		await render(undefined);
		expect(items[0]?.hasAttribute("disabled")).toBe(true);

		await click(chip);
		expect(chip?.getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelector('[data-testid="turn-divider-files-list"]')).toBeNull();
		expect(calls).toEqual(["reveal:changes", "change:notes.txt"]);
	} finally {
		await act(async () => root.unmount());
		Object.assign(globals, saved);
	}
});

describe("system and failure notices", () => {
	test("an extension notice keeps its text; the round footer and failure notices follow the language", async () => {
		expect(renderRow({ kind: "system", id: "n", text: "Just so you know" }, false)).toContain(
			"Just so you know",
		);
		expect(footerText({ outcome: "done", elapsedMs: 3_000 })).toBe("Done in 3s");
		await applyLocale("de", {
			de: {
				"chat.divider.doneIn": "Fertig in {{elapsed}}",
				"chat.failure.truncated": "Antwort abgeschnitten.",
			},
		});
		try {
			expect(footerText({ outcome: "done", elapsedMs: 3_000 })).toBe("Fertig in 3s");
			expect(
				renderRow({ kind: "error", id: "e", text: "", failure: "truncated" }, false),
			).toContain("Antwort abgeschnitten.");
			expect(
				renderRow({ kind: "error", id: "e", text: "429 rate limited", failure: "error" }, false),
			).toContain("429 rate limited");
		} finally {
			await applyLocale("en", {});
		}
	});

	test("a rejected fallbacks field swaps Try again for the one-click repair on the current failure", () => {
		const text = "400 Anthropic proxy does not support fallback field";
		const row: ChatRow = { kind: "error", id: "e", text, failure: "error", recovery: "try-again" };
		const render = (actions: ChatActions | null, onTryAgain?: () => void) =>
			renderToStaticMarkup(
				<ChatActionsContext.Provider value={actions}>
					<TooltipProvider>
						<ChatTurnView row={row} agentResponded isFinalAnswer={false} onTryAgain={onTryAgain} />
					</TooltipProvider>
				</ChatActionsContext.Provider>,
			);
		const repair = { disableServerFallback: async () => {} } as unknown as ChatActions;
		const html = render(repair, () => {});
		expect(html).toContain(text);
		expect(html).toContain("server-side fallback");
		expect(html).toContain('data-testid="agent-disable-fallback"');
		expect(html).toContain("Turn off fallback and retry");
		expect(html).not.toContain('data-testid="agent-try-again"');
		const historical = render(repair);
		expect(historical).toContain("server-side fallback");
		expect(historical).not.toContain("agent-disable-fallback");
		const olderHost = render(null, () => {});
		expect(olderHost).not.toContain("agent-disable-fallback");
		expect(olderHost).toContain('data-testid="agent-try-again"');
	});

	test("a subscription-limit failure swaps Try again for the usage page and provider settings", () => {
		const text =
			"The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets or use an API key instead.";
		const row: ChatRow = { kind: "error", id: "e", text, failure: "error", recovery: "try-again" };
		const render = (actions: ChatActions | null) =>
			renderToStaticMarkup(
				<ChatActionsContext.Provider value={actions}>
					<TooltipProvider>
						<ChatTurnView row={row} agentResponded isFinalAnswer={false} onTryAgain={() => {}} />
					</TooltipProvider>
				</ChatActionsContext.Provider>,
			);
		const html = render({ openProviderSettings: () => {} } as unknown as ChatActions);
		expect(html).toContain(text);
		expect(html).toContain('href="https://chatgpt.com/settings/usage"');
		expect(html).toContain("Check ChatGPT usage");
		expect(html).toContain('data-testid="agent-open-provider-settings"');
		expect(html).not.toContain('data-testid="agent-try-again"');
		expect(render(null)).not.toContain("agent-open-provider-settings");
		expect(
			renderToStaticMarkup(
				<TooltipProvider>
					<ChatTurnView
						row={{ ...row, text: "429 rate limited" }}
						agentResponded
						isFinalAnswer={false}
						onTryAgain={() => {}}
					/>
				</TooltipProvider>,
			),
		).toContain('data-testid="agent-try-again"');
	});
});
