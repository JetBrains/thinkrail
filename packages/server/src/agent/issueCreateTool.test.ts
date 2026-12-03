import { afterEach, expect, test } from "bun:test";
import { Check } from "typebox/value";
import { createIssueCreateTool, type IssueToolHost, setIssueToolHost } from "./issueTools";

afterEach(() => setIssueToolHost(null));

test("creates a follow-up Issue through the calling session's bound host", async () => {
	const calls: unknown[][] = [];
	setIssueToolHost({
		context: async () => "",
		recordSummary: async () => ({ noteId: 1 }),
		createIssue: async (...args) => {
			calls.push(args);
			return {
				reference: {
					provider: "github",
					instanceUrl: "https://github.com",
					projectId: "42",
					number: 81,
				},
				url: "https://github.com/octo/app/issues/81",
				title: "Follow-up",
			};
		},
	} satisfies IssueToolHost);
	const tool = createIssueCreateTool();
	const params = { title: "Follow-up", description: "Track remaining work." };
	const context = { sessionManager: { getSessionId: () => "bound-session" } };

	expect(Check(tool.parameters, params)).toBe(true);
	expect(Check(tool.parameters, { ...params, projectId: "another-repo" })).toBe(false);
	expect(Check(tool.parameters, { ...params, title: "  " })).toBe(true);
	expect(Check(tool.parameters, { ...params, extra: true })).toBe(false);
	const result = await tool.execute("call", params, undefined, undefined, context as never);
	expect(result.details).toEqual({
		reference: {
			provider: "github",
			instanceUrl: "https://github.com",
			projectId: "42",
			number: 81,
		},
		url: "https://github.com/octo/app/issues/81",
		title: "Follow-up",
	});
	expect(calls).toEqual([["bound-session", params]]);
});

test("rejects invalid Issue titles and oversized descriptions before host dispatch", async () => {
	const calls: unknown[][] = [];
	setIssueToolHost({
		context: async () => "",
		recordSummary: async () => ({ noteId: 1 }),
		createIssue: async (...args) => {
			calls.push(args);
			throw new Error("should not run");
		},
	} satisfies IssueToolHost);
	const tool = createIssueCreateTool();
	const context = { sessionManager: { getSessionId: () => "bound-session" } };
	for (const params of [
		{ title: "  ", description: "Details" },
		{ title: "Follow-up ", description: "Details" },
		{ title: "Follow-up\n", description: "Details" },
		{ title: "Follow-up", description: "界".repeat(11_000) },
	]) {
		await expect(
			tool.execute("call", params as never, undefined, undefined, context as never),
		).rejects.toMatchObject({
			code: "RANGE_INVALID",
		});
	}
	expect(calls).toEqual([]);
});
