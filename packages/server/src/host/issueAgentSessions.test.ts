import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IssuesService } from "../issues";
import { createIssueAgentSessionHost } from "./issueAgentSessions";
import { createIssueSessionStore } from "./issueSessions";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("creates through the exact repository and Issue bound to the calling session", async () => {
	const root = mkdtempSync(join(tmpdir(), "issue-agent-create-"));
	roots.push(root);
	const store = createIssueSessionStore(root);
	const reference = {
		provider: "github" as const,
		instanceUrl: "https://github.com",
		projectId: "42",
		number: 7,
	};
	await store.bind({
		sessionId: "session-1",
		workspaceId: "workspace-1",
		projectId: "repo-1",
		reference,
		stage: "implementation",
		locale: "en",
	});
	const remote = {};
	const calls: unknown[][] = [];
	const service = {
		restore: async (projectId: string) => ({ projectId }),
		remoteFor: () => remote,
		createIssue: async (...args: unknown[]) => {
			calls.push(args);
			return {
				reference: { ...reference, number: 81 },
				title: "Follow-up",
				url: "https://github.com/octo/app/issues/81",
			};
		},
	} as unknown as IssuesService;
	const host = createIssueAgentSessionHost({
		service: async () => service,
		store: () => store,
		project: () => ({ path: "C:/repo" }),
		workspace: () => ({ projectId: "repo-1", worktreePath: "C:/repo/.worktrees/issue-7" }),
		status: async () => "idle",
		start: async () => {},
		locale: () => "en",
	});
	const createIssue = host.createIssue;
	if (!createIssue) throw new Error("Issue creation host tool is unavailable");

	await expect(
		createIssue("session-1", { title: "Follow-up", description: "Details" }),
	).resolves.toEqual({
		reference: { ...reference, number: 81 },
		title: "Follow-up",
		url: "https://github.com/octo/app/issues/81",
	});
	expect(calls).toEqual([["repo-1", reference, { title: "Follow-up", description: "Details" }]]);
	await expect(
		createIssue("unknown-session", { title: "Follow-up", description: "Details" }),
	).rejects.toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
});
