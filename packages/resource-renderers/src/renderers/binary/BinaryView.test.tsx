import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type ResourceHost, ResourceHostProvider } from "../../host";
import type { ResourceContent, ResourceDescriptor } from "../../registry";
import BinaryView from "./BinaryView";

const host: ResourceHost = {
	markdown: () => null,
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
	FileActions: ({ workspaceId, path }) =>
		createElement("button", { type: "button", "data-actions": `${workspaceId}:${path}` }),
};

const resource: ResourceDescriptor = {
	workspaceId: "ws",
	path: "reports/q3.xlsx",
	text: false,
	byteLength: 128,
};

const bytes: ResourceContent = {
	kind: "bytes",
	url: "http://host.test/files/ws/reports/q3.xlsx",
	hash: "0123456789abcdef",
	byteLength: 128,
};

function renderView(withHost: boolean): string {
	const view = createElement(BinaryView, { resource, content: bytes });
	return withHost
		? renderToStaticMarkup(createElement(ResourceHostProvider, { value: host }, view))
		: renderToStaticMarkup(view);
}

test("with a host, its file actions get the resource and a download stays available", () => {
	const markup = renderView(true);
	expect(markup).toContain('data-actions="ws:reports/q3.xlsx"');
	expect(markup.split("<a ").length - 1).toBe(1);
	expect(markup).toContain("download=");
	expect(markup).toContain("Download a copy");
});

test("host actions stay hidden without a resource host, the download remains", () => {
	const markup = renderView(false);
	expect(markup).not.toContain("<button");
	expect(markup).toContain("Download a copy");
});
