import { describe, expect, it } from "bun:test";
import type { ToolInteraction, ToolInteractionState } from "@thinkrail/extension-sdk/web";
import type { AskUserQuestionItem } from "@thinkrail/pi-ask-user-question/core";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "../../../scripts/extensionTestHost";
import { AskUserQuestionCard } from "./AskUserQuestionCard";
import { dockState, forgetDockState, requestDockFocus, setDockCollapsed } from "./dockState";
import { ASK_DISCUSS_PROTOCOL_VERSION } from "./protocol";

const noop = () => undefined;
const interaction: ToolInteraction = {
	state: { superseded: false, ended: false, accepting: true },
	respond: async () => undefined,
	focusScope: {},
	prepareLayoutChange: () => noop,
	focusComposer: noop,
	focusTranscript: noop,
	mayClaimFocus: () => true,
	landingChord: "F6",
};

const question = (n: number, options: number): AskUserQuestionItem => ({
	question: `Question ${n}?`,
	header: `Q${n}`,
	options: Array.from({ length: options }, (_, i) => ({
		label: `Choice ${n}.${i}`,
		description: "fixture",
	})),
});

const render = (questions: AskUserQuestionItem[], hostProtocol?: number) =>
	renderToStaticMarkup(
		<AskUserQuestionCard
			toolCallId="call-stack"
			toolName="ask_user_question"
			args={{ questions }}
			result={undefined}
			status="running"
			streaming={false}
			interaction={{ ...interaction, hostProtocol }}
		/>,
	);

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("stacked question pages", () => {
	const html = render([question(1, 2), question(2, 4), question(3, 3)]);

	it("hides the keyboard hints on touch screens", () => {
		expect(html).toMatch(/data-testid="ask-shortcuts"[^>]*pointer-coarse:hidden/);
	});

	it("renders every page so the card takes the tallest one's height", () => {
		for (const n of [1, 2, 3]) expect(html).toContain(`Question ${n}?`);
		expect(count(html, "data-ask-active=")).toBe(3);
	});

	it("keeps inactive pages out of focus, the accessibility tree and test queries", () => {
		const ghosts = html.match(/<div data-ask-active="false"[^>]*>/g) ?? [];
		expect(ghosts).toHaveLength(2);
		for (const ghost of ghosts) {
			expect(ghost).toContain('aria-hidden="true"');
			expect(ghost).toContain('inert=""');
			expect(ghost).toContain("invisible");
		}
		expect(count(html, " inert=")).toBe(2);
		expect(count(html, 'data-testid="ask-question-text"')).toBe(1);
		expect(count(html, 'data-testid="ask-option"')).toBe(2);
		expect(count(html, 'data-testid="ask-custom"')).toBe(1);
		expect(count(html, 'role="tabpanel"')).toBe(1);
	});
});

describe("Discuss availability", () => {
	const questions = [question(1, 2)];

	it("withholds Discuss from a host older than the discuss protocol", () => {
		expect(render(questions, ASK_DISCUSS_PROTOCOL_VERSION - 1)).not.toContain(
			'data-testid="ask-discuss"',
		);
		expect(render(questions)).not.toContain('data-testid="ask-discuss"');
	});

	it("offers Discuss to a host at the discuss protocol", () => {
		expect(render(questions, ASK_DISCUSS_PROTOCOL_VERSION)).toContain('data-testid="ask-discuss"');
	});
});

describe("placements", () => {
	const questions = [question(1, 2), question(2, 2)];
	const renderAt = (
		placement: ToolInteraction["placement"],
		toolCallId = "call-placement",
		result: unknown = undefined,
	) =>
		renderToStaticMarkup(
			<TooltipProvider>
				<AskUserQuestionCard
					toolCallId={toolCallId}
					toolName="ask_user_question"
					args={{ questions }}
					result={result}
					status={result === undefined ? "running" : "done"}
					streaming={false}
					interaction={{ ...interaction, placement }}
				/>
			</TooltipProvider>,
		);

	it("renders the transcript stub, not the questionnaire, while the live copy is docked", () => {
		const html = renderAt("stub");
		expect(html).toContain('data-tone="docked"');
		expect(html).toContain('data-testid="ask-docked-open"');
		expect(html).toContain("2 questions");
		expect(html).toMatch(
			/data-testid="ask-docked-open"[^>]*>(<svg[\s\S]*?<\/svg>)?Answer<\/button>/,
		);
		expect(html).not.toMatch(/below|above/i);
		expect(html).not.toContain('data-testid="ask-question-text"');
	});

	it("renders the docked sheet with pinned header and footer around a scrolling body", () => {
		const html = renderAt("dock");
		expect(html).toContain('data-placement="dock"');
		expect(html).toContain('data-collapsed="false"');
		expect(html).toContain('role="tablist"');
		expect(html).toContain('data-testid="ask-collapse"');
		expect(html).toMatch(/data-testid="ask-dock-body" class="[^"]*overflow-y-auto/);
		expect(html).toContain('data-testid="ask-continue"');
		expect(html).not.toContain("rounded-lg");
	});

	it("keeps only the header row when collapsed, and a focus request expands it", () => {
		setDockCollapsed("call-collapsed", true);
		const collapsed = renderAt("dock", "call-collapsed");
		expect(collapsed).toContain('data-collapsed="true"');
		expect(collapsed).toContain('aria-expanded="false"');
		expect(collapsed).toMatch(/data-testid="ask-dock-body" class="[^"]*\bhidden\b/);
		expect(count(collapsed, 'data-testid="ask-tab"')).toBe(2);

		requestDockFocus("call-collapsed");
		expect(dockState("call-collapsed")).toEqual({ collapsed: false, focusRequest: 1 });
		expect(renderAt("dock", "call-collapsed")).toContain('data-collapsed="false"');
		forgetDockState("call-collapsed");
	});

	it("keeps the inline card outside the chat dock and renders nothing docked once answered", () => {
		const inline = renderAt(undefined);
		expect(inline).not.toContain("data-placement");
		expect(inline).toContain("rounded-lg");
		const answered = { details: { answers: [], cancelled: true } };
		expect(renderAt("dock", "call-answered", answered)).toBe("");
	});
});

describe("keyboard seams", () => {
	const renderDock = (toolCallId: string, accepting = true) =>
		renderToStaticMarkup(
			<TooltipProvider>
				<AskUserQuestionCard
					toolCallId={toolCallId}
					toolName="ask_user_question"
					args={{ questions: [question(1, 2), question(2, 2)] }}
					result={undefined}
					status="running"
					streaming={false}
					interaction={{
						...interaction,
						state: { ...interaction.state, accepting },
						placement: "dock",
					}}
				/>
			</TooltipProvider>,
		);
	const claimed = (html: string) =>
		[...html.matchAll(/<[a-z]+\b[^>]*\bdata-focus-claim="true"[^>]*>/g)].map(
			([tag]) => /data-testid="([^"]+)"/.exec(tag)?.[1],
		);

	it("scopes its local keys to the card and announces them for this platform only", () => {
		const html = renderDock("call-keys");
		expect(html).toContain('data-key-scope="ask-user-question.card"');
		expect(html).not.toMatch(/aria-keyshortcuts="[^"]*Meta\+Enter[^"]*Control\+Enter/);
		expect(html).not.toMatch(/aria-keyshortcuts="[^"]*Control\+Enter[^"]*Meta\+Enter/);
	});

	it("claims F6 and Shift+Tab for the current option, or the expand toggle while collapsed", () => {
		expect(claimed(renderDock("call-claim"))).toEqual(["ask-option"]);
		setDockCollapsed("call-claim-collapsed", true);
		expect(claimed(renderDock("call-claim-collapsed"))).toEqual(["ask-collapse"]);
		forgetDockState("call-claim-collapsed");
		expect(claimed(renderDock("call-claim-idle", false))).toEqual([]);
	});
});

describe("a read-only card", () => {
	it("shows the questions without Skip or Submit when no interaction is handed to it", () => {
		const html = renderToStaticMarkup(
			<AskUserQuestionCard
				toolCallId="call-read-only"
				toolName="ask_user_question"
				args={{ questions: [question(1, 2)] }}
				result={undefined}
				status="running"
				streaming={false}
			/>,
		);
		expect(html).toContain("Question 1?");
		expect(html).not.toContain('data-testid="ask-skip"');
		expect(html).not.toContain('data-testid="ask-submit"');
		expect(render([question(1, 2)])).toContain('data-testid="ask-submit"');
	});

	it("shows how the question ended from the state alone", () => {
		const renderState = (state: Partial<ToolInteractionState>) =>
			renderToStaticMarkup(
				<AskUserQuestionCard
					toolCallId="call-read-only-state"
					toolName="ask_user_question"
					args={{ questions: [question(1, 2)] }}
					result={{ details: { kind: "ack" } }}
					status="done"
					streaming={false}
					interactionState={{ superseded: false, ended: false, accepting: false, ...state }}
				/>,
			);
		const response = {
			answers: [
				{ questionIndex: 0, question: "Question 1?", kind: "option", answer: "Choice 1.0" },
			],
			cancelled: false,
		};
		const answered = renderState({ response });
		expect(answered).toContain('data-testid="ask-receipt-answer"');
		expect(answered).not.toContain('data-testid="ask-read-only"');
		expect(renderState({ superseded: true })).not.toContain('data-testid="ask-read-only"');
		expect(renderState({ ended: true })).not.toContain('data-testid="ask-read-only"');
		const open = renderState({ accepting: true });
		expect(open).toContain('data-testid="ask-read-only"');
		expect(open).not.toContain('data-testid="ask-submit"');
	});

	it("can be read and compared but not answered, and says why in one line", () => {
		const readOnly = renderToStaticMarkup(
			<AskUserQuestionCard
				toolCallId="call-read-only-line"
				toolName="ask_user_question"
				args={{ questions: [question(1, 2)] }}
				result={undefined}
				status="running"
				streaming={false}
			/>,
		);
		expect(readOnly).toContain('data-ask-active="true"');
		expect(readOnly).not.toMatch(/<div data-ask-active="true"[^>]*inert=""/);
		expect(readOnly).toContain('aria-disabled="true"');
		expect(readOnly).not.toContain('data-testid="ask-custom-row"');
		expect(readOnly).toContain('data-testid="ask-read-only"');
		const live = render([question(1, 2)]);
		expect(live).not.toMatch(/<div data-ask-active="true"[^>]*inert=""/);
		expect(live).not.toContain('aria-disabled="true"');
		expect(live).not.toContain('data-testid="ask-read-only"');
	});
});
