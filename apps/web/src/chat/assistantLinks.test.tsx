import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantMarkdown, assistantFileTarget, assistantUrlTransform } from "./assistantLinks";

describe("assistantFileTarget", () => {
	test("accepts normalized relative paths and absolute paths inside the workspace", () => {
		expect(assistantFileTarget(".thinkrail/context/report.md", "/repo")).toEqual({
			path: ".thinkrail/context/report.md",
		});
		expect(assistantFileTarget("docs/../README.md#usage", "/repo")).toEqual({ path: "README.md" });
		expect(assistantFileTarget("reports/manual%20report.md", "/repo")).toEqual({
			path: "reports/manual report.md",
		});
		expect(assistantFileTarget("/repo/docs/report.md?raw=1", "/repo")).toEqual({
			path: "docs/report.md",
		});
		expect(assistantFileTarget("c:/repo/docs/Report.md", "C:/Repo")).toEqual({
			path: "docs/Report.md",
		});
	});

	test("rejects external, fragment, outside-workspace, and context-free targets", () => {
		for (const href of [
			"https://example.com/report",
			"https://example.com/report.md:10",
			"mailto:owner@example.com",
			"//example.com/report",
			"#report",
			"../report.md",
			"../report.md:10",
			"%2e%2e/report.md",
			"/tmp/report.md",
			"report%E0%A4%A.md",
		]) {
			expect(assistantFileTarget(href, "/repo")).toBeNull();
		}
		expect(assistantFileTarget("README.md", undefined)).toBeNull();
	});

	test("keeps workspace file paths and one-based line numbers separate", () => {
		expect(assistantFileTarget("src/example.py:10", "/repo")).toEqual({
			path: "src/example.py",
			line: 10,
		});
		expect(assistantFileTarget("README.md:3", "/repo")).toEqual({ path: "README.md", line: 3 });
		expect(assistantFileTarget("src/example%3A10.py:2", "/repo")).toEqual({
			path: "src/example:10.py",
			line: 2,
		});
		expect(assistantFileTarget("c:/repo/docs/Report.md:7", "C:/Repo")).toEqual({
			path: "docs/Report.md",
			line: 7,
		});
		expect(assistantFileTarget("src/example.py:10:5", "/repo")).toEqual({
			path: "src/example.py",
			line: 10,
		});
		expect(assistantFileTarget("/repo/src/example.py:10:5", "/repo")).toEqual({
			path: "src/example.py",
			line: 10,
		});
		expect(assistantFileTarget("c:/repo/docs/Report.md:7:2", "C:/Repo")).toEqual({
			path: "docs/Report.md",
			line: 7,
		});
		expect(assistantFileTarget("src/report%3A10", "/repo")).toEqual({ path: "src/report:10" });
		expect(assistantFileTarget("src/report:notes.md", "/repo")).toEqual({
			path: "src/report:notes.md",
		});
	});
});

test("assistant URL transforms preserve anchor-shaped Windows paths and file locations", () => {
	const anchor = { tagName: "a" };
	expect(assistantUrlTransform("C:/repo/report.md", "href", anchor)).toBe("C:/repo/report.md");
	expect(assistantUrlTransform("C:%5Crepo%5Creport.md", "href", anchor)).toBe(
		"C:%5Crepo%5Creport.md",
	);
	expect(assistantUrlTransform("C:/repo/image.png", "src", { tagName: "img" })).toBe("");
	expect(assistantUrlTransform("C:/repo/style.css", "href", { tagName: "link" })).toBe("");
	expect(assistantUrlTransform("README.md:10", "href", anchor)).toBe("README.md:10");
	expect(assistantUrlTransform("README.md:10:5", "href", anchor)).toBe("README.md:10:5");
	expect(assistantUrlTransform("README.md:10", "src", { tagName: "img" })).toBe("");
	expect(assistantUrlTransform("javascript:alert(1)", "href", anchor)).toBe("");
	expect(assistantUrlTransform("https://example.com/report", "href", anchor)).toBe(
		"https://example.com/report",
	);
});

test("assistant Markdown renders a repo-root file location as a workspace button", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown text="[line](README.md:10)" workspaceRoot="/repo" onOpenFile={() => {}} />,
	);

	expect(html).toContain('data-testid="chat-file-link"');
	expect(html).toContain('data-path="README.md"');
});

test("assistant Markdown treats a path:line:column citation as the file and line", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text="[line](src/example.py:10:5)"
			workspaceRoot="/repo"
			onOpenFile={() => {}}
		/>,
	);

	expect(html).toContain('data-testid="chat-file-link"');
	expect(html).toContain('data-path="src/example.py"');
	expect(html).not.toContain('data-path="src/example.py:10"');
});

test("assistant Markdown distinguishes workspace files from ordinary anchors", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text={[
				"[report](<.thinkrail/context/manual report.md>)",
				"[site](https://example.com/report)",
				"[outside](../report.md)",
			].join("\n\n")}
			workspaceRoot="/repo"
			onOpenFile={() => {}}
		/>,
	);

	expect(html).toContain('<button type="button" data-testid="chat-file-link"');
	expect(html).toContain('data-path=".thinkrail/context/manual report.md"');
	expect(html).not.toContain('href=".thinkrail/context/manual%20report.md"');
	expect(html.match(/target="_blank"/g)).toHaveLength(1);
	expect(html).toContain('href="https://example.com/report"');
	expect(html).not.toContain('href="../report.md"');
	expect(html).toContain(">outside</span>");
});

test("assistant Markdown keeps a written path's backslashes in every block and link form", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text={[
				"Done, see below.",
				"[task](C:\\repo\\.thinkrail\\context\\TASK.md)",
				"[relative](src\\_private\\a.ts) and [spaced](<C:\\repo\\my docs\\-notes.md>)",
			].join("\n\n")}
			workspaceRoot="C:\\repo"
			onOpenFile={() => {}}
		/>,
	);
	for (const path of [".thinkrail/context/TASK.md", "src/_private/a.ts", "my docs/-notes.md"]) {
		expect(html).toContain(`data-path="${path}"`);
	}
});

test("a reference definition keeps its written path too", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text={["See [the spec][s].", "[s]: C:\\repo\\.pi\\SPEC.md"].join("\n\n")}
			workspaceRoot="C:\\repo"
			onOpenFile={() => {}}
		/>,
	);
	expect(html).toContain('data-path=".pi/SPEC.md"');
});

test("restoring written destinations never revives a URL escape, an unsafe scheme, or an outside path", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text={[
				"first",
				"[site](https://example.com/a\\_b)",
				"[unsafe](javascript:alert\\(1\\))",
				"[outside](C:\\elsewhere\\.secret\\x.md)",
			].join("\n\n")}
			workspaceRoot="C:\\repo"
			onOpenFile={() => {}}
		/>,
	);
	expect(html).toContain('href="https://example.com/a_b"');
	expect(html).not.toContain('data-testid="chat-file-link"');
	expect(html).not.toContain("javascript:");
	expect(html).not.toContain("elsewhere");
});

test("assistant Markdown opens contained Windows paths without exposing unsafe URLs", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown
			text={[
				"[inside](c:/repo/docs/Report.md)",
				"[inside backslash](c:\\REPO\\docs\\backslash.md)",
				"[outside](D:/other/report.md)",
				"[unsafe](javascript:alert(1))",
			].join("\n\n")}
			workspaceRoot="C:/Repo"
			onOpenFile={() => {}}
		/>,
	);

	expect(html.match(/data-testid="chat-file-link"/g)).toHaveLength(2);
	expect(html).toContain('data-path="docs/Report.md"');
	expect(html).toContain('data-path="docs/backslash.md"');
	expect(html).not.toContain('href="c:/repo/docs/Report.md"');
	expect(html).not.toContain('href="c:%5CREPO%5Cdocs%5Cbackslash.md"');
	expect(html).not.toContain('href="D:/other/report.md"');
	expect(html).not.toContain('href="javascript:alert(1)"');
});

test("a destination that would resolve against the app's own origin renders as text", () => {
	const cases = [
		{
			root: "C:/repo",
			links: [
				"[global rules](<C:/Users/Example/.agents/rules/acceptance.md>)",
				"[file](file:///C:/repo/notes.md)",
				"[unsafe](javascript:alert(1))",
			],
		},
		{
			root: "/repo",
			links: [
				"[sibling](../sibling/x.md)",
				"[sibling backslash](..\\sibling\\x.md)",
				"[posix rules](/Users/me/.agents/rules/acceptance.md)",
			],
		},
	];
	for (const { root, links } of cases) {
		const html = renderToStaticMarkup(
			<AssistantMarkdown
				text={[...links, "[site](https://example.com)", "[top](#top)"].join("\n\n")}
				workspaceRoot={root}
				onOpenFile={() => {}}
			/>,
		);
		expect(html).not.toContain('href=""');
		expect(html).not.toContain("javascript:");
		expect(html.match(/<a /g)).toHaveLength(2);
		expect(html).toContain('href="https://example.com"');
		expect(html).toContain('href="#top"');
		for (const link of links) {
			expect(html).toContain(`>${/^\[([^\]]+)\]/.exec(link)?.[1]}</span>`);
		}
	}
});

test("without a file opener a workspace link is text, never an app-origin anchor", () => {
	const html = renderToStaticMarkup(
		<AssistantMarkdown text={"[line](README.md:3)\n\n[readme](README.md)"} workspaceRoot="/repo" />,
	);

	expect(html).not.toContain("<a ");
	expect(html).toContain(">line</span>");
	expect(html).toContain(">readme</span>");
});
