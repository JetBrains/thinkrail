import { describe, expect, it } from "bun:test";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditCard } from "./EditCard";
import { ReadCard } from "./ReadCard";
import { WriteCard } from "./WriteCard";

const result = { content: [{ type: "text", text: "ok" }] };

function props(
	toolName: string,
	path: string,
	status: ToolRenderProps["status"] = "done",
): ToolRenderProps & { onOpenFile: (path: string) => void } {
	return {
		toolCallId: `${toolName}-call`,
		toolName,
		args: { path, content: "hello", oldText: "old", newText: "new" },
		result,
		status,
		workspaceRoot: "/repo",
		streaming: false,
		onOpenFile: () => {},
	};
}

function markup(
	Card: (props: ToolRenderProps) => React.ReactNode,
	toolName: string,
	path: string,
	status?: ToolRenderProps["status"],
): string {
	return renderToStaticMarkup(createElement(Card, props(toolName, path, status)));
}

describe("structured tool file links", () => {
	it("opens relative and in-worktree absolute read paths under one canonical relative label", () => {
		const relative = markup(ReadCard, "read", "module-a/../README.md");
		const absolute = markup(ReadCard, "read", "/repo/module-a/SPEC.md");

		expect(relative).toContain('data-testid="tool-file-link"');
		expect(relative).toContain('data-path="README.md"');
		expect(relative).toContain(">README.md</button>");
		expect(absolute).toContain('data-path="module-a/SPEC.md"');
	});

	it("leaves foreign, escaping, URL, and empty read paths as inert selectable text", () => {
		for (const path of ["/tmp/outside.png", "../outside.md", "https://example.com/a.md", ""]) {
			const html = markup(ReadCard, "read", path);
			expect(html).not.toContain('data-testid="tool-file-link"');
			expect(html).toContain('data-testid="tool-file-reference"');
		}
	});

	it("links the edited spelling only when the confirmed path belongs to the worktree", () => {
		const receipt = (path: string) =>
			renderToStaticMarkup(
				createElement(EditCard, {
					...props("edit", "don't.md"),
					result: {
						...result,
						details: { patch: `--- ${path}\n+++ ${path}\n@@ -1 +1 @@\n-a\n+b\n` },
					},
				}),
			);
		const html = receipt("/repo/don’t.md");
		expect(html).toContain('data-path="don’t.md"');
		expect(html).toContain(">don’t.md</button>");
		expect(receipt("/other/don’t.md")).not.toContain('data-testid="tool-file-link"');
		const spaced = receipt(" don’t.md");
		expect(spaced).toContain('data-path=" don’t.md"');
		expect(spaced).toContain("> don’t.md</button>");
	});

	it("links write and edit receipts only after their mutation settles", () => {
		for (const [Card, toolName] of [
			[WriteCard, "write"],
			[EditCard, "edit"],
		] as const) {
			expect(markup(Card, toolName, "README.md", "running")).not.toContain(
				'data-testid="tool-file-link"',
			);
			expect(markup(Card, toolName, "README.md", "error")).not.toContain(
				'data-testid="tool-file-link"',
			);
			expect(markup(Card, toolName, "README.md", "done")).toContain('data-testid="tool-file-link"');
		}
	});
});
