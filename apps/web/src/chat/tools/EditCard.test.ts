import { describe, expect, it } from "bun:test";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EditCard } from "./EditCard";

function render(args: ToolRenderProps["args"]): string {
	return renderToStaticMarkup(
		createElement(EditCard, {
			toolCallId: "edit-call",
			toolName: "edit",
			args,
			result: { content: [{ type: "text", text: "ok" }] },
			status: "done",
			workspaceRoot: "/repo",
			streaming: false,
		}),
	);
}

describe("EditCard", () => {
	it("shows the removed and added lines of every entry in the edits list", () => {
		const html = render({
			path: "greeting.txt",
			edits: [
				{ oldText: "Hello, world", newText: "Hi, world" },
				{ oldText: "Bye", newText: "Cya" },
			],
		});
		for (const line of ["Hello, world", "Hi, world", "Bye", "Cya"]) expect(html).toContain(line);
	});

	it("accepts edits as a JSON string or a single object", () => {
		const edit = { oldText: "Hello, world", newText: "Hi, world" };
		for (const edits of [JSON.stringify([edit]), edit]) {
			const html = render({ path: "greeting.txt", edits });
			expect(html).toContain("Hello, world");
			expect(html).toContain("Hi, world");
		}
	});

	it("still shows the older top-level old/new form", () => {
		const html = render({ path: "a.txt", oldText: "before", newText: "after" });
		expect(html).toContain("before");
		expect(html).toContain("after");
	});
});
