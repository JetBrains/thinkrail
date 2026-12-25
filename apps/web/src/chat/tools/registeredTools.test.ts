import { describe, expect, it } from "bun:test";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import { type ResourceHost, ResourceHostProvider } from "@thinkrail/resource-renderers";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerWebExtensions } from "@/extensions";
import { Markdown } from "../Markdown";
import { ToolCallPreview } from "../ToolCallPreview";
import {
	DefaultToolRenderer,
	getToolRenderer,
	getToolSummary,
	getToolWidth,
} from "../toolRegistry";
import "./register";
import { specToolPaths, splitKnownPathReferences } from "./SpecToolCard";

registerWebExtensions();

const INTENTIONAL_TOOLS = [
	"read",
	"write",
	"edit",
	"bash",
	"web_search",
	"fetch_content",
	"get_search_content",
	"visualize",
	"spec_search",
	"spec_grep",
	"spec_get",
	"spec_graph",
	"spec_create",
	"spec_update",
	"spec_delete",
	"spec_validate",
	"ask_user_question",
	"resolve_comment",
	"request_review",
	"start_workspace",
	"open_project",
	"tool_search",
	"list_mcp_resources",
	"list_mcp_resource_templates",
	"read_mcp_resource",
	"mcp__any_server__any_tool",
] as const;

function props(
	toolName: string,
	args: Record<string, unknown>,
	result: unknown,
): ToolRenderProps & { onOpenFile: (path: string) => void } {
	return {
		toolCallId: `${toolName}-call`,
		toolName,
		args,
		result,
		status: "done",
		workspaceRoot: "/repo",
		streaming: false,
		onOpenFile: () => {},
	};
}

const resourceHost: ResourceHost = {
	markdown: Markdown,
	code: {
		languages: [],
		languageId: () => null,
		pierreTheme: { name: "test", appearance: "dark", style: {} },
		editorTheme: () => ({ rules: [], colors: {} }),
	},
	bytesUrl: () => "",
	openFile: () => {},
	openComparison: () => {},
	readFile: async () => ({ content: "" }),
	subscribeFileChanges: () => () => {},
	FileReview: () => null,
	ReviewSend: () => null,
};

function renderTool(toolName: string, args: Record<string, unknown>, result: unknown): string {
	return renderToStaticMarkup(
		createElement(
			ResourceHostProvider,
			{ value: resourceHost },
			createElement(ToolCallPreview, props(toolName, args, result)),
		),
	);
}

describe("intentional bundled tool renderers", () => {
	it("extracts paths only from each spec tool's known structured result fields", () => {
		const cases: Array<[string, Record<string, unknown>, unknown, string[]]> = [
			[
				"spec_search",
				{ query: "titles" },
				{ details: { hits: [{ path: "search/SPEC.md" }, { path: "search/SPEC.md" }, {}] } },
				["search/SPEC.md"],
			],
			[
				"spec_grep",
				{},
				{ details: { matches: [{ path: "grep/SPEC.md" }, { path: 42 }] } },
				["grep/SPEC.md"],
			],
			[
				"spec_get",
				{},
				{
					details: {
						path: "get/SPEC.md",
						links: [{ path: "forward/SPEC.md" }, { path: null }],
						reverseLinks: [{ path: "reverse/SPEC.md" }],
					},
				},
				["get/SPEC.md", "forward/SPEC.md", "reverse/SPEC.md"],
			],
			["spec_graph", {}, { details: { nodes: [{ path: "graph/SPEC.md" }] } }, ["graph/SPEC.md"]],
			[
				"spec_create",
				{ path: "create/SPEC.md" },
				{ details: { path: "create/SPEC.md" } },
				["create/SPEC.md"],
			],
			["spec_update", {}, { details: { path: "update/SPEC.md" } }, ["update/SPEC.md"]],
			["spec_delete", {}, { details: { path: "deleted/SPEC.md" } }, []],
			[
				"spec_validate",
				{},
				{
					details: {
						duplicateIds: [{ paths: ["one/SPEC.md", "two/SPEC.md"] }],
						danglingLinks: [{ fromPath: "source/SPEC.md" }],
					},
				},
				["one/SPEC.md", "two/SPEC.md", "source/SPEC.md"],
			],
		];

		for (const [toolName, args, result, expected] of cases) {
			expect(specToolPaths(toolName, args, result)).toEqual(expected);
		}
	});

	it("segments exact known path strings without letting a shorter path split a longer one", () => {
		const text = "root SPEC.md; child module-a/SPEC.md; done";
		const segments = splitKnownPathReferences(text, ["SPEC.md", "module-a/SPEC.md"]);

		expect(segments.map((segment) => segment.path).filter(Boolean)).toEqual([
			"SPEC.md",
			"module-a/SPEC.md",
		]);
		expect(segments.map((segment) => segment.text).join("")).toBe(text);
	});

	it("does not link a known path as a suffix inside another path", () => {
		const text = "foreign /tmp/SPEC.md; local SPEC.md:12; backup SPEC.md.bak; nested other/SPEC.md";
		const segments = splitKnownPathReferences(text, ["SPEC.md"]);

		expect(segments.map((segment) => segment.path).filter(Boolean)).toEqual(["SPEC.md"]);
		expect(segments.map((segment) => segment.text).join("")).toBe(text);
	});

	it("lets only visualize and the code/output tools grow past the chat column", () => {
		const contentWidth = new Set(["read", "write", "edit", "bash", "visualize"]);
		for (const toolName of INTENTIONAL_TOOLS) {
			expect([toolName, getToolWidth(toolName)]).toEqual([
				toolName,
				contentWidth.has(toolName) ? "content" : "column",
			]);
		}
	});

	it("registers every non-TODO tool exposed by a normal session", () => {
		for (const toolName of INTENTIONAL_TOOLS) {
			expect(getToolRenderer(toolName)).not.toBe(DefaultToolRenderer);
		}
	});

	it("leaves the five TODO tools on their plan-owned fallback receipts", () => {
		for (const toolName of ["todo_list", "todo_add", "todo_update", "todo_remove", "todo_write"]) {
			expect(getToolRenderer(toolName)).toBe(DefaultToolRenderer);
		}
	});

	it("renders only structured in-worktree spec_get paths as exact preview links", () => {
		const html = renderTool(
			"spec_get",
			{ id: "sample-root" },
			{
				content: [
					{
						type: "text",
						text: [
							"sample-root [goal-and-requirements] — Sample Project",
							"path: SPEC.md",
							"links:",
							"  parent -> sample-parent (module-a/SPEC.md)",
							"  references -> foreign (/tmp/outside.md)",
						].join("\n"),
					},
				],
				details: {
					path: "SPEC.md",
					links: [{ path: "module-a/SPEC.md" }, { path: "/tmp/outside.md" }],
					reverseLinks: [],
				},
			},
		);

		expect(html).not.toContain("&quot;id&quot;");
		expect(html.match(/data-testid="tool-file-link"/g)).toHaveLength(2);
		expect(html).toContain('data-path="SPEC.md"');
		expect(html).toContain('data-path="module-a/SPEC.md"');
		expect(html).toContain("/tmp/outside.md");
		expect(html).not.toContain('data-path="/tmp/outside.md"');
	});

	it("keeps a failed spec mutation path inert", () => {
		const rendererProps = props(
			"spec_create",
			{ path: "missing/SPEC.md", id: "missing" },
			{
				content: [{ type: "text", text: "Error: failed to create missing/SPEC.md" }],
				details: { path: "missing/SPEC.md", error: "failed" },
			},
		);
		const html = renderToStaticMarkup(
			createElement(getToolRenderer("spec_create"), { ...rendererProps, status: "error" }),
		);

		expect(html).toContain("missing/SPEC.md");
		expect(html).not.toContain('data-testid="tool-file-link"');
	});

	it("keeps a successful spec_delete path inert", () => {
		const html = renderTool(
			"spec_delete",
			{ id: "removed" },
			{
				content: [{ type: "text", text: "Deleted removed/SPEC.md (id: removed)." }],
				details: { id: "removed", path: "removed/SPEC.md" },
			},
		);

		expect(html).toContain("removed/SPEC.md");
		expect(html).not.toContain('data-testid="tool-file-link"');
	});

	it("summarizes a spec search by its first phrasing", () => {
		const summary = (query: unknown) =>
			getToolSummary(currentTranslator(), "spec_search", props("spec_search", { query }, null));
		expect(summary("rename chat title")).toBe("rename chat title");
		expect(summary(["crash isolation", "fatal fault"])).toBe("crash isolation");
	});

	it("summarizes the first query, URL, or selected stored-content target", () => {
		expect(
			getToolSummary(
				currentTranslator(),
				"web_search",
				props("web_search", { queries: ["first query", "second query"] }, null),
			),
		).toBe("first query");
		expect(
			getToolSummary(
				currentTranslator(),
				"fetch_content",
				props(
					"fetch_content",
					{ urls: ["https://example.com/one", "https://example.com/two"] },
					null,
				),
			),
		).toBe("https://example.com/one");
		expect(
			getToolSummary(
				currentTranslator(),
				"get_search_content",
				props(
					"get_search_content",
					{ responseId: "response-123", urlIndex: 0 },
					{
						details: { url: "https://example.com/selected" },
					},
				),
			),
		).toBe("https://example.com/selected");
	});

	it("treats only HTTP fetch targets as external links and gates local targets as files", () => {
		const result = { content: [{ type: "text", text: "Fetched." }] };
		const external = renderTool("fetch_content", { url: "https://www.example.com/docs" }, result);
		const local = renderTool("fetch_content", { url: "module-a/SPEC.md" }, result);
		const foreign = renderTool("fetch_content", { url: "/tmp/video.mp4" }, result);

		expect(external).toContain('href="https://www.example.com/docs"');
		expect(external).toContain(">example.com</a>");
		expect(local).toContain('data-path="module-a/SPEC.md"');
		expect(foreign).not.toContain('data-testid="tool-file-link"');
		expect(foreign).toContain("/tmp/video.mp4");
	});

	it("folds long web results with the chat threshold, ignoring a trailing newline", () => {
		const renderLines = (count: number) =>
			renderTool(
				"web_search",
				{ query: "test" },
				{
					content: [{ type: "text", text: "answer\n".repeat(count) }],
				},
			);
		expect(renderLines(24)).not.toContain('data-testid="collapsible-toggle"');
		expect(renderLines(25)).toContain('data-testid="collapsible-toggle"');
	});

	it("folds long written content", () => {
		const html = renderTool("write", { path: "count.txt", content: "line\n".repeat(25) }, {});
		expect(html).toContain('data-testid="collapsible-toggle"');
	});

	it("keeps text readable and local paths inert without host renderers", () => {
		const html = renderToStaticMarkup(
			createElement(
				getToolRenderer("fetch_content"),
				props(
					"fetch_content",
					{ url: "video.mp4" },
					{
						content: [{ type: "text", text: "# Transcript" }],
					},
				),
			),
		);
		expect(html).toContain("# Transcript");
		expect(html).toContain("video.mp4");
		expect(html).not.toContain('data-testid="tool-file-link"');
	});

	it("renders search and stored web content as Markdown with safe external links", () => {
		for (const [toolName, args] of [
			["web_search", { query: "preview tabs" }],
			["get_search_content", { responseId: "response-123", queryIndex: 0 }],
		] as const) {
			const html = renderTool(toolName, args, {
				content: [
					{ type: "text", text: "# Answer\n\nRead the [source](https://example.com/source)." },
				],
				details: { query: "preview tabs" },
			});
			expect(html).toContain("<h1>Answer</h1>");
			expect(html).toContain('href="https://example.com/source"');
			expect(html).not.toContain("&quot;responseId&quot;");
		}
	});
});
