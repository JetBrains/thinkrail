import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { CodedError } from "@thinkrail/shared/codedError";
import { Check } from "typebox/value";
import { buildResourceLoader, childExtensionFactories } from "./extensions";
import {
	createIssueContextTool,
	createIssueDeleteNoteTool,
	createIssueExecuteConfirmationTool,
	createIssueJoinRepositoryTool,
	createIssuePrepareConfirmationTool,
	createIssueReadPipelineLogsTool,
	createIssueRecordSummaryTool,
	createIssueRunOperationTool,
	ISSUE_TOOL_NAMES,
	type IssueToolHost,
	issueToolsExtension,
	setIssueToolHost,
} from "./issueTools";

const ctx = {
	sessionManager: { getSessionId: () => "own-session" },
} as unknown as ExtensionToolContext;
afterEach(() => setIssueToolHost(null));

function fakeHost(): { host: IssueToolHost; calls: unknown[][] } {
	const calls: unknown[][] = [];
	return {
		calls,
		host: {
			context: async (...args) => {
				calls.push(args);
				return "Bound issue context";
			},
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
			deleteNote: async (...args) => {
				calls.push(args);
				return { noteId: args[1], deleted: true };
			},
			recordSummary: async (...args) => {
				calls.push(args);
				return { noteId: 42, url: "https://example.test/note/42" };
			},
		},
	};
}

const context = (params: unknown) =>
	createIssueContextTool().execute("call", params as never, undefined, undefined, ctx);
const record = (params: unknown) =>
	createIssueRecordSummaryTool().execute("call", params as never, undefined, undefined, ctx);

async function expectClosedFailure(promise: Promise<unknown>, code: string, message: string) {
	try {
		await promise;
		throw new Error("Expected failure");
	} catch (error) {
		expect(error).toBeInstanceOf(CodedError);
		expect(error).toMatchObject({ code, message });
		expect((error as Error).cause).toBeUndefined();
		expect(String(error)).not.toContain("secret");
	}
}

test("exact lease input delegates unchanged only for explicit repository delivery", async () => {
	const { host, calls } = fakeHost();
	host.prepareConfirmation = async (...args) => {
		calls.push(args);
		return {};
	};
	setIssueToolHost(host);
	const tool = createIssuePrepareConfirmationTool();
	const input = {
		operationId: "lease",
		projectId: "repo",
		title: "Rebased",
		body: "Update",
		pushMode: "force-with-lease" as const,
	};
	expect(Check(tool.parameters, input)).toBe(true);
	expect(Check(tool.parameters, { ...input, pushMode: "force" })).toBe(false);
	await tool.execute("call", input, undefined, undefined, ctx);
	expect(calls).toEqual([["own-session", input]]);
	for (const extra of [
		{ inspect: true },
		{ recovery: "reconcile" as const },
		{ action: "update-body" as const },
		{ report: "Stage" },
	]) {
		await expect(
			tool.execute("call", { ...input, ...extra }, undefined, undefined, ctx),
		).rejects.toHaveProperty("code", "RANGE_INVALID");
	}
	expect(calls).toHaveLength(1);
});

test("tools delegate only their SDK session identity and return host results", async () => {
	const { host, calls } = fakeHost();
	setIssueToolHost(host);
	expect((await context({})).content).toEqual([{ type: "text", text: "Bound issue context" }]);
	const result = await record({ operationId: "summary-1", summary: " 完成 \n" });
	expect(result.details).toEqual({ noteId: 42, url: "https://example.test/note/42" });
	expect(result.content).toEqual([
		{ type: "text", text: JSON.stringify({ noteId: 42, url: "https://example.test/note/42" }) },
	]);
	expect(calls).toEqual([["own-session"], ["own-session", "summary-1", " 完成 \n"]]);
});

test("delete note delegates only a valid comment id and current SDK session", async () => {
	const { host, calls } = fakeHost();
	host.deleteNote = async (...args) => {
		calls.push(args);
		return { noteId: args[1], deleted: true };
	};
	setIssueToolHost(host);
	const tool = createIssueDeleteNoteTool();
	for (const input of [{ noteId: 0 }, { noteId: 1.2 }, { noteId: 12, issue: 8 }]) {
		await expect(
			tool.execute("call", input as never, undefined, undefined, ctx),
		).rejects.toHaveProperty("code", "RANGE_INVALID");
	}
	expect(calls).toEqual([]);
	expect((await tool.execute("call", { noteId: 12 }, undefined, undefined, ctx)).details).toEqual({
		noteId: 12,
		deleted: true,
	});
	expect(calls).toEqual([["own-session", 12]]);
});

test("pipeline logs use a dedicated read-only tool bound to the current session, repository and SHA", async () => {
	const { host, calls } = fakeHost();
	host.readPipelineLogs = async (...args) => {
		calls.push(args);
		return { status: "available", pipelineId: 4, sha: "a".repeat(40), jobs: [] };
	};
	setIssueToolHost(host);
	const tool = createIssueReadPipelineLogsTool();
	const input = { projectId: "repo", mergeRequestId: 8, expectedSha: "a".repeat(40) };
	expect(Check(tool.parameters, input)).toBe(true);
	const result = await tool.execute("call", input, undefined, undefined, ctx);
	expect(result.details).toEqual({
		status: "available",
		pipelineId: 4,
		sha: "a".repeat(40),
		jobs: [],
	});
	expect(calls).toEqual([["own-session", input]]);
	for (const invalidInput of [
		{ ...input, expectedSha: "bad" },
		{ ...input, mergeRequestId: 0 },
		{ ...input, projectId: "../repo" },
		{ ...input, sessionId: "other" },
	]) {
		await expect(
			tool.execute("call", invalidInput as never, undefined, undefined, ctx),
		).rejects.toHaveProperty("code", "RANGE_INVALID");
	}
	expect(calls).toHaveLength(1);
});

test("context has exact empty parameters, enforced at execute time", async () => {
	const { host, calls } = fakeHost();
	setIssueToolHost(host);
	expect(createIssueContextTool().parameters).toMatchObject({ additionalProperties: false });
	for (const input of [
		null,
		undefined,
		[],
		"",
		1,
		{ reference: "secret" },
		{ sessionId: "other" },
	]) {
		await expectClosedFailure(context(input), "RANGE_INVALID", "Invalid Issue tool parameters.");
	}
	expect(calls).toEqual([]);
});

test("summary schema accepts nonblank text and rejects whitespace-only text", () => {
	const schema = createIssueRecordSummaryTool().parameters;
	expect(Check(schema, { operationId: "op-1", summary: "done" })).toBe(true);
	expect(Check(schema, { operationId: "op-1", summary: " \n\t" })).toBe(false);
});

test("summary strictly validates keys, bounded operation id and nonblank UTF-8 bytes", async () => {
	const { host, calls } = fakeHost();
	setIssueToolHost(host);
	expect(createIssueRecordSummaryTool().parameters).toMatchObject({ additionalProperties: false });
	const valid = { operationId: "op-1", summary: "done" };
	for (const input of [
		null,
		undefined,
		[],
		"secret",
		{},
		{ ...valid, operationId: "" },
		{ ...valid, operationId: "x".repeat(129) },
		{ ...valid, operationId: "invalid id" },
		{ ...valid, operationId: 1 },
		{ ...valid, summary: " \n\t" },
		{ ...valid, summary: 1 },
		{ ...valid, summary: "x".repeat(32001) },
		{ ...valid, summary: "😀".repeat(8001) },
		...["reference", "projectId", "path", "sessionId", "token"].map((key) => ({
			...valid,
			[key]: "secret",
		})),
	]) {
		await expectClosedFailure(record(input), "RANGE_INVALID", "Invalid Issue tool parameters.");
	}
	expect(calls).toEqual([]);
	await record({ operationId: "x".repeat(128), summary: "😀".repeat(8000) });
	expect(calls).toHaveLength(1);
});

test("default, reset, and arbitrary host failures are static coded errors without causes", async () => {
	const unavailable = "Issue tools are unavailable for this session.";
	const contextUnavailable =
		"Fresh Issue context could not be read. This does not establish that delivery tools are unavailable. Continue authorized local work; inspect any failed mutation by its original operationId before retrying it.";
	await expectClosedFailure(context({}), "RESOURCE_UNAVAILABLE", contextUnavailable);
	setIssueToolHost({
		context: async () => {
			throw new Error("secret token/path");
		},
		recordSummary: async () => {
			throw new CodedError("RANGE_INVALID", "secret provider body");
		},
	});
	await expectClosedFailure(context({}), "RESOURCE_UNAVAILABLE", contextUnavailable);
	await expectClosedFailure(
		record({ operationId: "op", summary: "done" }),
		"RESOURCE_UNAVAILABLE",
		unavailable,
	);
	setIssueToolHost(fakeHost().host);
	await context({});
	setIssueToolHost(null);
	await expectClosedFailure(context({}), "RESOURCE_UNAVAILABLE", contextUnavailable);
	await expectClosedFailure(
		record({ operationId: "op", summary: "done" }),
		"RESOURCE_UNAVAILABLE",
		unavailable,
	);
});

test("confirmation preparation supports read-only inspection and passes it to the host", async () => {
	const { host } = fakeHost();
	let inspected = false;
	host.prepareConfirmation = async (_sessionId, input) => {
		inspected = input.inspect === true;
		return { status: "uncertain", questions: { questions: [] }, nextAction: "inspect remote" };
	};
	setIssueToolHost(host);
	const tool = createIssuePrepareConfirmationTool();
	const params = { operationId: "op", inspect: true };
	expect(Check(tool.parameters, params)).toBe(true);
	expect(Check(tool.parameters, { operationId: "op", continueDespiteChecks: true })).toBe(true);
	expect(
		Check(tool.parameters, {
			operationId: "stage",
			report: "Design complete",
			workflowTarget: "workflow::in-progress",
			normalizeWorkflowLabel: true,
		}),
	).toBe(true);
	expect(
		Check(tool.parameters, {
			operationId: "stage",
			report: "Done",
			workflowTarget: "workflow::unknown",
			normalizeWorkflowLabel: true,
		}),
	).toBe(false);
	expect(Check(tool.parameters, { operationId: "op", recovery: "reconcile" })).toBe(true);
	expect(Check(tool.parameters, { operationId: "op", recovery: "resend" })).toBe(false);
	for (const body of ["é".repeat(16001), "😀".repeat(8001)]) {
		expect(Check(tool.parameters, { operationId: "body", action: "update-body", body })).toBe(true);
		await expect(
			tool.execute(
				"call",
				{ operationId: "body", action: "update-body", body },
				undefined,
				undefined,
				ctx,
			),
		).rejects.toHaveProperty("code", "RANGE_INVALID");
	}
	expect(
		Check(tool.parameters, { operationId: "body", action: "update-body", body: "Replacement" }),
	).toBe(true);
	expect(
		Check(tool.parameters, {
			operationId: "close",
			action: "close-issue",
			reason: "Accepted",
			acceptance: "All verified",
		}),
	).toBe(true);
	expect(Check(tool.parameters, { operationId: "body", action: "close" })).toBe(false);
	const result = await tool.execute("call", params, undefined, undefined, ctx);
	expect(inspected).toBe(true);
	expect(result.details).toMatchObject({ status: "uncertain", nextAction: "inspect remote" });
});

test("lifecycle policy preparation and advancement reach the Issue host", async () => {
	const { host, calls } = fakeHost();
	host.prepareConfirmation = async (...args) => {
		calls.push(args);
		return { questions: { questions: [] } };
	};
	setIssueToolHost(host);
	const tool = createIssuePrepareConfirmationTool();
	const authorize = {
		operationId: "policy",
		action: "authorize-automation",
		projectId: "repo",
		title: "Lifecycle update",
		body: "Details",
		mode: "auto-merge",
		closeIssue: false,
	};
	const advance = {
		operationId: "policy",
		action: "advance-automation",
		projectId: "repo",
	} as const;
	const preflight = {
		operationId: "pairing",
		action: "preflight-dependencies",
		projectId: "downstream",
	} as const;
	expect(Check(tool.parameters, authorize)).toBe(true);
	expect(Check(tool.parameters, advance)).toBe(true);
	expect(Check(tool.parameters, preflight)).toBe(true);
	await tool.execute("call", authorize as never, undefined, undefined, ctx);
	await tool.execute("call", advance, undefined, undefined, ctx);
	await tool.execute("call", preflight, undefined, undefined, ctx);
	expect(calls).toEqual([
		["own-session", authorize],
		["own-session", advance],
		["own-session", preflight],
	]);
});

test("continuation execution forwards the real receipt and continuation identity", async () => {
	const { host } = fakeHost();
	const calls: unknown[][] = [];
	host.executeConfirmation = async (...args) => {
		calls.push(args);
		return { status: "attempted" };
	};
	setIssueToolHost(host);
	const tool = createIssueExecuteConfirmationTool();
	const params = { operationId: "op", toolCallId: "real-receipt", continuationId: "continuation" };
	expect(Check(tool.parameters, params)).toBe(true);
	await tool.execute("call", params, undefined, undefined, ctx);
	expect(calls).toEqual([["own-session", "op", "real-receipt", "continuation"]]);
});

test("direct Issue operations use the bound session without questionnaire UI", async () => {
	const { host, calls } = fakeHost();
	host.runOperation = async (...args) => {
		calls.push(args);
		return { status: "completed" };
	};
	setIssueToolHost(host);
	const tool = createIssueRunOperationTool();
	const params = { operationId: "direct", report: "Implementation verified" };
	expect(Check(tool.parameters, params)).toBe(true);
	const result = await tool.execute("call", params, undefined, undefined, ctx);
	expect(calls).toEqual([["own-session", params]]);
	expect(result.details).toEqual({ status: "completed" });
});

test("extension registers the issue tools without injecting global issue instructions", () => {
	const tools: Array<{ name: string; promptGuidelines?: string[] }> = [];
	const hooks: string[] = [];
	issueToolsExtension({
		registerTool: (tool: { name: string }) => tools.push(tool),
		on: (name: string) => hooks.push(name),
	} as unknown as ExtensionAPI);
	expect(tools.map((tool) => tool.name)).toEqual([
		"issue_context",
		"issue_create",
		"issue_delete_note",
		"issue_read_pipeline_logs",
		"issue_record_summary",
		"issue_join_repository",
		"issue_prepare_confirmation",
		"issue_execute_confirmation",
		"issue_run_operation",
	]);
	expect(tools.map((tool) => tool.name)).toEqual([...ISSUE_TOOL_NAMES]);
	expect(tools.every((tool) => !tool.promptGuidelines?.length)).toBe(true);
	expect(hooks).toEqual([]);
	expect(childExtensionFactories("workspace")).not.toContain(issueToolsExtension);
});

test("the shared resource loader registers issue tools as a named inline extension", async () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-issue-tools-"));
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	// Always-on host tools must ignore pi package switches for optional built-in slots.
	writeFileSync(
		join(root, "settings.json"),
		JSON.stringify({ extensions: ["-builtin:issue-tools"] }),
	);
	try {
		const loader = await buildResourceLoader(
			root,
			SettingsManager.create(root, root, { projectTrusted: false }),
			() => ({
				trusted: false,
				piResourceTrusted: false,
				acknowledged: [],
				disabled: [],
				disabledGroups: [],
				enabledGroups: [],
				otherAgentSkills: false,
				overrides: {},
			}),
		);
		const extension = loader
			.getExtensions()
			.extensions.find((item) => item.path === "<inline:issue-tools>");
		expect(extension).toBeDefined();
		expect([...(extension?.tools.keys() ?? [])]).toEqual([
			"issue_context",
			"issue_create",
			"issue_delete_note",
			"issue_read_pipeline_logs",
			"issue_record_summary",
			"issue_join_repository",
			"issue_prepare_confirmation",
			"issue_execute_confirmation",
			"issue_run_operation",
		]);
		setIssueToolHost(fakeHost().host);
		const tool = extension?.tools.get("issue_context");
		expect(await tool?.definition.execute("call", {}, undefined, undefined, ctx)).toMatchObject({
			content: [{ type: "text", text: "Bound issue context" }],
		});
	} finally {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
}, 30_000);

test("recovery is an exact optional enum delegated unchanged and safely classified", async () => {
	const description = createIssueRecordSummaryTool().description;
	expect(description).toContain(
		"Summary publication is best-effort, not a work or session-completion gate",
	);
	expect(description).toContain("Do not ask for recovery authorization merely to end the session");
	expect(description).not.toContain("Confirm the returned noteId before yielding");
	expect(description).toContain("explicit HUMAN confirmation before either recovery mode");
	expect(description).toContain("an agent must not infer it");
	expect(description).toContain("does not prove original authorship");
	expect(description).toContain("Absence, errors and timeouts are NOT proof");
	const { host, calls } = fakeHost();
	setIssueToolHost(host);
	for (const recovery of ["reconcile", "retry-confirmed-unpublished"]) {
		const params = { operationId: "op", summary: "body", recovery };
		expect(Check(createIssueRecordSummaryTool().parameters, params)).toBe(true);
		await record(params);
	}
	expect(calls).toEqual([
		["own-session", "op", "body", "reconcile"],
		["own-session", "op", "body", "retry-confirmed-unpublished"],
	]);
	for (const recovery of [undefined, null, "retry", true]) {
		await expect(record({ operationId: "op", summary: "body", recovery })).rejects.toMatchObject({
			code: "RANGE_INVALID",
		});
	}
	setIssueToolHost({
		...host,
		recordSummary: async () => {
			throw new CodedError("ISSUE_SUMMARY_RECOVERY_REQUIRED", "secret provider body");
		},
	});
	await expectClosedFailure(
		record({ operationId: "op", summary: "body" }),
		"ISSUE_SUMMARY_RECOVERY_REQUIRED",
		"Issue summary publication is unconfirmed; work and session completion are not blocked. Report publication status in chat and defer recovery unless explicitly requested. Do not resend or change operationId. Recovery requires explicit human confirmation and the original operationId and exact summary. Absence, errors and timeouts are not proof of nonpublication.",
	);
});

test("Issue delivery guidance permits a warned follow-up for a closed bound Issue", () => {
	const confirmation = createIssuePrepareConfirmationTool().description;
	const direct = createIssueRunOperationTool().description;
	expect(confirmation).toContain("continueDespiteChecks:true");
	expect(confirmation).toContain("Issue is closed");
	expect(confirmation).toContain("one-shot warned confirmation");
	expect(confirmation).toContain("does not reopen the Issue");
	expect(confirmation).toContain("read-delivery-state");
	expect(confirmation).toContain("checkout-snapshot-changed");
	expect(direct).toContain("must use issue_prepare_confirmation");
	expect(direct).toContain("does not require a new Issue binding");
});

function joinContext(answer: boolean | null) {
	const asked: string[] = [];
	return {
		asked,
		ctx: {
			sessionManager: { getSessionId: () => "own-session" },
			hasUI: answer !== null,
			ui: {
				confirm: async (title: string) => {
					asked.push(title);
					return answer === true;
				},
			},
		} as unknown as ExtensionToolContext,
	};
}
const join_ = (params: unknown, context: ExtensionToolContext) =>
	createIssueJoinRepositoryTool().execute("call", params as never, undefined, undefined, context);

test("joining a reference repository asks the user first and joins only on confirmation", async () => {
	const calls: string[] = [];
	setIssueToolHost({
		...fakeHost().host,
		joinCandidate: async (sessionId, projectId) => {
			calls.push(`candidate:${sessionId}:${projectId}`);
			return { projectId, name: "core", path: "/suite/libs/core" };
		},
		joinRepository: async (sessionId, projectId) => {
			calls.push(`join:${sessionId}:${projectId}`);
			return {
				projectId,
				name: "core",
				path: "/suite/.worktrees/issue-1/libs/core",
				workspaceId: "w",
			};
		},
	});
	const declined = joinContext(false);
	expect((await join_({ projectId: "core" }, declined.ctx)).details).toEqual({ joined: false });
	expect(declined.asked).toEqual(["Join core to this Issue?"]);
	expect(calls).toEqual(["candidate:own-session:core"]);
	const confirmed = joinContext(true);
	expect((await join_({ projectId: "core" }, confirmed.ctx)).details).toMatchObject({
		joined: true,
		repository: { path: "/suite/.worktrees/issue-1/libs/core" },
	});
	expect(calls).toEqual([
		"candidate:own-session:core",
		"candidate:own-session:core",
		"join:own-session:core",
	]);
	await expect(join_({ projectId: "core" }, joinContext(null).ctx)).rejects.toThrow();
	expect(calls).toHaveLength(4);
	for (const bad of [{}, { projectId: "../x" }, { projectId: "core", extra: 1 }])
		await expect(join_(bad, confirmed.ctx)).rejects.toMatchObject({ code: "RANGE_INVALID" });
});

test("a repository the host does not offer as a reference is refused without asking", async () => {
	setIssueToolHost({
		...fakeHost().host,
		joinCandidate: async () => {
			throw new Error("secret: not a reference");
		},
	});
	const asking = joinContext(true);
	await expectClosedFailure(
		join_({ projectId: "core" }, asking.ctx),
		"RESOURCE_UNAVAILABLE",
		"Issue tools are unavailable for this session.",
	);
	expect(asking.asked).toEqual([]);
});
