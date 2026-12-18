import { expect, test } from "bun:test";
import {
	QUESTION_PANEL_PROTOCOL_VERSION,
	REPEAT_HINT_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import {
	ChatPage,
	type ChatPageProps,
	ChatSettings,
	QuestionPanelHeightControl,
} from "./ChatSettings";

const page = (props: Partial<ChatPageProps>) =>
	renderToStaticMarkup(
		<ChatPage
			messageOrder="oldest-first"
			cardEdge="header"
			growthLimit="half-chat"
			panelHeight={70}
			protocolVersion={QUESTION_PANEL_PROTOCOL_VERSION}
			onMessageOrder={() => {}}
			onCardEdge={() => {}}
			onGrowthLimit={() => {}}
			onPanelHeight={() => Promise.resolve(true)}
			{...props}
		/>,
	);

const rowIds = (markup: string) =>
	[...markup.matchAll(/data-setting-row="([^"]+)"/g)].map((match) => match[1]);

test("Chat is a titled page with message order, card placement, composer size and question panel height rows", () => {
	const markup = page({});
	expect(markup).toMatch(/<h2[^>]*>Chat<\/h2>/);
	expect(markup).toContain("How the conversation and the message box behave.");
	expect(markup).toContain("Messages");
	expect(rowIds(markup)).toEqual([
		"message-order",
		"resources-card-edge",
		"composer-size",
		"question-panel-height",
	]);
	expect(markup).toMatch(
		/role="listbox"[^>]*data-testid="chat-message-order-control"[^>]*data-cost="cheap"/,
	);
	expect(markup).toMatch(
		/role="listbox"[^>]*data-testid="composer-growth-control"[^>]*data-cost="cheap"/,
	);
	expect(markup).not.toContain("line-width");
	expect(markup).not.toContain('data-testid="settings-subagents"');
	expect(markup).not.toContain("data-changed");
});

test("each changed chat row shows Changed and its own Reset", () => {
	const markup = page({
		messageOrder: "newest-first",
		cardEdge: "bottom",
		growthLimit: "compact",
		panelHeight: 90,
	});
	for (const id of [
		"message-order",
		"resources-card-edge",
		"composer-size",
		"question-panel-height",
	]) {
		expect(markup).toContain(`data-testid="settings-reset-${id}"`);
	}
	expect(markup.match(/data-changed="true"/g)).toHaveLength(4);
});

test("the store-bound section renders the same page", () => {
	expect(renderToStaticMarkup(<ChatSettings />)).toContain('data-testid="settings-chat"');
});

test("the question panel height is a number field offered only to a host that stores it", () => {
	const render = (protocolVersion: number | null) =>
		renderToStaticMarkup(
			<QuestionPanelHeightControl
				protocolVersion={protocolVersion}
				value={75}
				onCommit={() => Promise.resolve(true)}
			/>,
		);
	expect(render(null)).toBe("");
	expect(render(QUESTION_PANEL_PROTOCOL_VERSION - 1)).toBe("");
	const input = render(QUESTION_PANEL_PROTOCOL_VERSION).match(
		/<input[^>]*data-testid="question-panel-height-input"[^>]*>/,
	)?.[0];
	expect(input).toContain('value="75"');
	expect(input).toContain('type="text"');
	expect(input).toContain('inputMode="numeric"');
	expect(input).toContain('tabindex="0"');
});

test("the repeat-hint switch is offered only to a host at the repeat-hint protocol, off by default", () => {
	const repeatHints = {
		enabled: false,
		onChange: () => {},
		reset: { changed: false, onReset: () => {} },
	};
	const old = page({ protocolVersion: REPEAT_HINT_PROTOCOL_VERSION - 1, repeatHints });
	expect(old).not.toContain("repeat-hints-toggle");
	const current = page({ protocolVersion: REPEAT_HINT_PROTOCOL_VERSION, repeatHints });
	expect(rowIds(current)).toContain("repeat-hints");
	expect(current).toMatch(
		/data-testid="repeat-hints-toggle"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="repeat-hints-toggle"/,
	);
	expect(current).toContain("Suggest saving repeated prompts");
});

test("the island switch sits after message order and resets on its own", () => {
	const markup = page({
		collapse: { enabled: false, onChange: () => {}, reset: { changed: true, onReset: () => {} } },
	});
	expect(rowIds(markup)).toEqual([
		"message-order",
		"composer-collapse",
		"resources-card-edge",
		"composer-size",
		"question-panel-height",
	]);
	expect(markup).toContain("Collapse the empty message box");
	expect(markup).toContain('data-testid="settings-reset-composer-collapse"');
});

test("the live Markdown switch follows the island switch and resets on its own", () => {
	const markup = page({
		collapse: { enabled: true, onChange: () => {}, reset: { changed: false, onReset: () => {} } },
		liveMarkdown: {
			enabled: false,
			onChange: () => {},
			reset: { changed: true, onReset: () => {} },
		},
	});
	expect(rowIds(markup)).toEqual([
		"message-order",
		"composer-collapse",
		"composer-live-markdown",
		"resources-card-edge",
		"composer-size",
		"question-panel-height",
	]);
	expect(markup).toContain("Live Markdown");
	expect(markup).toMatch(
		/data-testid="composer-live-markdown-toggle"[^>]*aria-checked="false"|aria-checked="false"[^>]*data-testid="composer-live-markdown-toggle"/,
	);
	expect(markup).toContain('data-testid="settings-reset-composer-live-markdown"');
});

test("the card placement row is a cheap two-value choice that names newest first", () => {
	const markup = page({});
	expect(markup).toContain("Background work card");
	expect(markup).toContain("Where the Commands · Subagents · MCP card opens in newest first.");
	expect(markup).toMatch(
		/role="listbox"[^>]*data-testid="resources-card-edge-control"[^>]*data-cost="cheap"/,
	);
	expect(markup).toMatch(/data-active="true"[^>]*data-testid="resources-card-edge-header"/);
	expect(markup).toContain("At the bottom");
});
