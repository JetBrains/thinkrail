import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThinkingGroup } from "./ActivityGroup";

const tool = (id: string, toolName: string) => ({
	kind: "tool" as const,
	id,
	toolCallId: id,
	toolName,
	args: {},
	tool: undefined,
	dead: false,
	streaming: false,
});

type Tool = ReturnType<typeof tool>;

function renderThought(
	text: string,
	{
		tools = [],
		live = false,
		parentId,
	}: { tools?: Tool[]; live?: boolean; parentId?: string } = {},
): string {
	return renderToStaticMarkup(
		<ThinkingGroup
			id="a1:thinking:0"
			{...(parentId === undefined ? {} : { parentId })}
			thought={{ kind: "thinking", id: "a1:thinking:0", text, streaming: live, tools }}
			tools={tools}
			live={live}
		/>,
	);
}

describe("ThinkingGroup", () => {
	test("renders a collapsed Thinking disclosure that counts its child tools", () => {
		const markup = renderThought("I should inspect the files first.", {
			tools: [tool("t1", "read"), tool("t2", "bash")],
			parentId: "activity:a1",
		});

		expect(markup).toContain('data-testid="thinking-group"');
		expect(markup).toContain('data-activity-node-id="a1:thinking:0"');
		expect(markup).toContain('data-activity-node-kind="thinking"');
		expect(markup).toContain('data-activity-parent-id="activity:a1"');
		expect(markup).toContain("data-activity-node-toggle");
		expect(markup).toContain('<span class="shrink-0 text-text-default">Thinking</span>');
		expect(markup).not.toContain(
			'<span class="shrink-0 text-text-default sr-only">Thinking</span>',
		);
		expect(markup).toContain("2 steps · read, bash");
		expect(markup).not.toContain("I should inspect the files first.");
	});

	test("surfaces a standalone bold first line as a normal-weight collapsed summary", () => {
		const markup = renderThought(
			"**Evaluating formatting process**\n\nI should inspect the formatted file.",
			{ tools: [tool("t1", "read")] },
		);

		expect(markup).toContain("Evaluating formatting process");
		expect(markup).toContain('data-testid="thinking-group-headline"');
		expect(markup).not.toContain("<strong");
		expect(markup).toContain('<span class="shrink-0 text-text-default sr-only">Thinking</span>');
		expect(markup).not.toContain("**Evaluating formatting process**");
		expect(markup).not.toContain("I should inspect the formatted file.");
		expect(markup).toContain("1 step · read");
	});

	test("recognizes an underscore-delimited heading after leading blank lines", () => {
		const markup = renderThought(
			"\n \r\n__Reviewing formatter output__\r\n\r\nThe output looks consistent.",
		);

		expect(markup).toContain("Reviewing formatter output");
		expect(markup).not.toContain("__Reviewing formatter output__");
		expect(markup).not.toContain("The output looks consistent.");
	});

	test("does not treat mixed prose and bold runs as a standalone heading", () => {
		const markup = renderThought(
			"**Planning** then reconsidering **\n\nThe plan is still changing.",
			{
				live: true,
			},
		);

		expect(markup).not.toContain("Planning** then reconsidering");
		expect(markup).not.toContain("The plan is still changing.");
	});

	test("requires non-whitespace content directly inside the strong delimiters", () => {
		const markup = renderThought("** Not actually strong **\n\nThis is ordinary reasoning.");

		expect(markup).not.toContain("Not actually strong");
		expect(markup).not.toContain("This is ordinary reasoning.");
	});

	test("rejects triple-emphasis runs instead of exposing leftover Markdown", () => {
		for (const text of ["***Evaluating formatter output***", "___Evaluating formatter output___"]) {
			const markup = renderThought(`${text}\n\nThis uses bold italic emphasis.`);

			expect(markup).not.toContain("Evaluating formatter output");
			expect(markup).not.toContain("This uses bold italic emphasis.");
		}
	});
});
