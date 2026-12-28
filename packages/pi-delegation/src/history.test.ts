import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createDelegationService, DelegationError, type DelegationErrorCode } from "../index";
import { parseTranscript } from "./history";

const core = createDelegationService({});
function assistant(
	calls: Array<{ id: string; name: string }> = [],
	stopReason: AssistantMessage["stopReason"] = calls.length ? "toolUse" : "stop",
): AssistantMessage {
	return {
		...fauxAssistantMessage(
			calls.length ? calls.map((call) => ({ type: "toolCall", ...call, arguments: {} })) : "answer",
		),
		stopReason,
	};
}
function capture(manager: SessionManager, entryId: string | null = manager.getLeafId()) {
	return core.captureHistory({
		kind: "session",
		sessionId: manager.getSessionId(),
		sessionManager: manager,
		cut: { kind: "at-entry", entryId },
	});
}
function result(toolCallId: string, toolName: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "result" }],
		isError: false,
		timestamp: Date.now(),
	};
}
async function code(promise: Promise<unknown>, expected: DelegationErrorCode) {
	await expect(promise).rejects.toBeInstanceOf(DelegationError);
	await expect(promise).rejects.toHaveProperty("code", expected);
}

test("session capture detaches the selected branch, max thinking and canonical UTF-8 bytes synchronously", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendThinkingLevelChange("max");
	const root = manager.appendMessage({
		role: "user",
		content: "Unicode 🌲",
		timestamp: Date.now(),
	});
	manager.appendMessage(assistant());
	const pending = capture(manager);
	const header = manager.getHeader();
	const branch = manager.getBranch();
	const expected = `${[header, ...branch].map((entry) => JSON.stringify(entry)).join("\n")}\n`;
	manager.branch(root);
	manager.appendCustomEntry("other-branch", { private: "EXCLUDED" });
	const history = await pending;
	expect(history.jsonl).toBe(expected);
	expect(history.sizeBytes).toBe(Buffer.byteLength(expected, "utf8"));
	expect(history.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
	expect(history.jsonl).not.toContain("EXCLUDED");
	expect(history.jsonl).toContain('"thinkingLevel":"max"');
	expect(manager.getBranch().at(-1)?.type).toBe("custom");
});

test("capture accepts current system, usage and context-edit entries", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage({
		role: "system",
		content: "",
		sections: { preamble: "Current prompt", removed: null },
		timestamp: Date.now(),
	});
	const user = manager.appendMessage({ role: "user", content: "original", timestamp: Date.now() });
	manager.appendMessage(assistant());
	manager.appendUsage("cache_warm", "faux", "worker", {
		input: 1,
		output: 2,
		cacheRead: 3,
		cacheWrite: 4,
		totalTokens: 10,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	});
	manager.appendContextEdit(user, { content: "edited" });
	const history = await capture(manager);
	expect(history.jsonl).toContain('"role":"system"');
	expect(history.jsonl).toContain('"type":"usage"');
	expect(history.jsonl).toContain('"type":"context_edit"');
});

test("capture accepts a retain-none compaction that points to itself", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage({ role: "user", content: "summarized", timestamp: Date.now() });
	const compaction = manager.appendCompaction("complete summary", null, 100);
	const history = await capture(manager);
	expect(history.entryId).toBe(compaction);
	expect(history.jsonl).toContain(`"firstKeptEntryId":"${compaction}"`);
});

test("capture rejects malformed provider-facing content metadata", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	const entryId = manager.appendMessage(assistant());
	const entry = manager.getLeafEntry();
	if (entry?.type !== "message" || entry.message.role !== "assistant")
		throw new Error("Missing assistant fixture");
	manager.getBranch = () =>
		JSON.parse(
			JSON.stringify([
				{
					...entry,
					message: {
						...entry.message,
						content: [
							{ type: "thinking", thinking: "summary", thinkingSignature: { invalid: true } },
						],
					},
				},
			]),
		);
	await code(capture(manager, entryId), "invalid-history");
});

test("capture rejects a context edit whose content cannot replace its target role", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	const target = manager.appendMessage(assistant());
	manager.appendContextEdit(
		target,
		JSON.parse('{"content":[{"type":"image","data":"aGVsbG8=","mimeType":"image/png"}]}'),
	);
	await code(capture(manager), "invalid-history");
});

test("null is an empty prefix and never calls the readonly getBranch with null", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage(assistant());
	manager.getBranch = () => {
		throw new Error("No branch lookup for an empty cut");
	};
	const history = await capture(manager, null);
	expect(history.entryId).toBeNull();
	expect(history.jsonl.trim().split("\n")).toHaveLength(1);
});

test("before-tool-call excludes the whole invoking batch even after sibling results", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage({ role: "user", content: "before", timestamp: Date.now() });
	const boundary = manager.getLeafId();
	manager.appendMessage(
		assistant([
			{ id: "caller", name: "dag" },
			{ id: "sibling", name: "read" },
		]),
	);
	manager.appendMessage(result("sibling", "read"));
	const leaf = manager.getLeafId();
	const beforeTool = (toolCallId: string) =>
		core.captureHistory({
			kind: "session",
			sessionId: manager.getSessionId(),
			sessionManager: manager,
			cut: { kind: "before-tool-call", toolCallId },
		});
	const history = await beforeTool("caller");
	expect(history.entryId).toBe(boundary);
	expect(history.jsonl).not.toContain("caller");
	expect(history.jsonl).not.toContain("sibling");
	expect(manager.getLeafId()).toBe(leaf);
	await code(beforeTool("missing"), "invalid-history");
	manager.appendMessage(assistant([{ id: "caller", name: "dag" }]));
	await code(beforeTool("caller"), "invalid-history");
});

test("capture rejects wrong identity, cuts, v3 shape and ancestry without source mutation", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage(assistant());
	await code(
		core.captureHistory({
			kind: "session",
			sessionId: "wrong",
			sessionManager: manager,
			cut: { kind: "at-entry", entryId: null },
		}),
		"invalid-history",
	);
	await code(capture(manager, "missing"), "invalid-history");
	const header = manager.getHeader();
	if (!header) throw new Error("Missing header");
	manager.getHeader = () => ({ ...header, version: 2 });
	await code(capture(manager), "invalid-history");
	manager.getHeader = () => header;
	const branch = manager.getBranch();
	const entry = branch[0];
	if (!entry) throw new Error("Missing fixture entry");
	for (const invalid of [
		[{ ...entry, timestamp: "invalid" }],
		[{ ...entry, parentId: "missing" }],
		[{ ...entry, parentId: entry.id }],
		[entry, entry],
	]) {
		manager.getBranch = () => invalid;
		await code(capture(manager, entry.id), "invalid-history");
	}
	manager.getBranch = () => branch;
	expect((await capture(manager)).entryId).toBe(entry.id);
});

test("replay closure rejects partial batches, orphan/duplicate results, names and duplicate call ids", async () => {
	const read = { id: "a", name: "read" };
	const call = assistant([read]);
	const completed = result(read.id, read.name);
	for (const messages of [
		[call],
		[completed],
		[call, result(read.id, "bash")],
		[call, completed, completed],
		[assistant([read, read]), completed],
		[assistant([read, { id: "b", name: "bash" }]), completed],
		[call, assistant()],
	]) {
		const manager = SessionManager.inMemory("/synthetic");
		for (const message of messages) manager.appendMessage(message);
		await code(capture(manager), "incomplete-history");
	}
});

test("failed/aborted attempts do not require successful tool results, and a complete batch captures", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage(assistant([{ id: "failed", name: "read" }], "error"));
	manager.appendMessage(assistant([{ id: "aborted", name: "read" }], "aborted"));
	manager.appendMessage(assistant([{ id: "success", name: "read" }]));
	manager.appendMessage(result("success", "read"));
	expect((await capture(manager)).entryId).toBe(manager.getLeafId());
});

test("compaction closure uses pi replay, preserves label first-kept references and off-path provenance", async () => {
	const manager = SessionManager.inMemory("/synthetic");
	const dangling = manager.appendMessage(assistant([{ id: "summarized-dangling", name: "read" }]));
	const offPath = manager.appendCustomEntry("off-path", { excluded: "UNRELATED" });
	manager.branch(dangling);
	manager.appendLabelChange(offPath, "retained label");
	const label = manager.getLeafId();
	if (!label) throw new Error("Missing label");
	manager.appendMessage({ role: "user", content: "kept", timestamp: Date.now() });
	manager.appendCompaction("summary", label, 100);
	const history = await capture(manager);
	expect(history.jsonl).toContain(`"firstKeptEntryId":"${label}"`);
	expect(history.jsonl).toContain(offPath);
	expect(history.jsonl).not.toContain("UNRELATED");
	expect(history.jsonl).toContain("summarized-dangling");
	manager.appendMessage(assistant([{ id: "new-dangling", name: "read" }]));
	await code(capture(manager), "incomplete-history");
	manager.branch(dangling);
	manager.appendCompaction("invalid", offPath, 100);
	await code(capture(manager), "invalid-history");
});

test("a transcript keeps unknown fields and refuses a wrong-type known field", () => {
	const manager = SessionManager.inMemory("/synthetic");
	manager.appendMessage({ role: "user", content: "hi", timestamp: 1 });
	manager.appendMessage(assistant());
	const lines = [manager.getHeader(), ...manager.getEntries()].map((entry) => ({ ...entry }));
	const text = (rows: unknown[]) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
	const id = manager.getSessionId();
	const extended = lines.map((row) => ({ ...row, added: { deep: [1] } }));
	expect(parseTranscript(text(extended), id).entries.at(0)).toHaveProperty("added");
	const broken = (change: (row: Record<string, unknown>) => void, at: number) =>
		lines.map((row, index) => {
			const copy: Record<string, unknown> = structuredClone(row);
			if (index === at) change(copy);
			return copy;
		});
	for (const rows of [
		broken((row) => Object.assign(row, { version: 2 }), 0),
		broken((row) => Object.assign(row, { parentSession: 5 }), 0),
		broken((row) => Object.assign(row, { id: "" }), 1),
		broken((row) => Object.assign(row, { timestamp: "not a date" }), 1),
		broken((row) => Object.assign(row, { message: { role: "user", timestamp: 1, content: 5 } }), 1),
		broken((row) => Object.assign(row, { type: "unknown" }), 2),
		broken((row) => Object.assign(row, { parentId: "missing" }), 2),
	]) {
		expect(() => parseTranscript(text(rows), id)).toThrow(DelegationError);
	}
	expect(() => parseTranscript(`${text(lines)}\n`, id)).toThrow("Malformed transcript JSONL");
});

test("a transcript refuses each bad field, for every entry type and message role", () => {
	const usage = {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const content = [{ type: "text", text: "a" }];
	const message = (fields: Record<string, unknown>) => ({
		type: "message",
		message: { timestamp: 1, ...fields },
	});
	const reply = {
		role: "assistant",
		content,
		api: "a",
		provider: "p",
		model: "m",
		stopReason: "stop",
		usage,
	};
	const toolResult = {
		role: "toolResult",
		toolCallId: "c",
		toolName: "read",
		content,
		isError: false,
	};
	const bash = {
		role: "bashExecution",
		command: "",
		output: "",
		cancelled: false,
		truncated: false,
	};
	const compaction = { type: "compaction", summary: "", firstKeptEntryId: "e1", tokensBefore: 1 };
	const cases: [Record<string, unknown>, Record<string, unknown>[]][] = [
		[
			message(reply),
			[
				message({ ...reply, usage: { ...usage, input: "1" } }),
				message({ ...reply, usage: { ...usage, cost: { ...usage.cost, total: null } } }),
				message({ ...reply, stopReason: "done" }),
				message({ ...reply, model: "" }),
				message({ ...reply, content: "text" }),
				message({ ...reply, content: [{ type: "image", data: "", mimeType: "image/png" }] }),
				message({ ...reply, content: [{ type: "toolCall", id: "", name: "n", arguments: {} }] }),
				message({ ...reply, content: [{ type: "toolCall", id: "i", name: "n", arguments: [] }] }),
				message({ ...reply, errorMessage: null }),
				message({ ...reply, deferred: { provider: "p" } }),
				message({ ...reply, timestamp: "1" }),
			],
		],
		[
			message(toolResult),
			[
				message({ ...toolResult, isError: "no" }),
				message({ ...toolResult, toolCallId: "" }),
				message({ ...toolResult, content: "text" }),
			],
		],
		[message(bash), [message({ ...bash, cancelled: 0 }), message({ ...bash, exitCode: null })]],
		[
			message({
				role: "system",
				content: "",
				sections: { a: null },
				toolsRemoved: [{ name: "t" }],
			}),
			[
				message({ role: "system", content: "", sections: { a: 1 } }),
				message({ role: "system", content: "", toolsRemoved: [{ name: "" }] }),
				message({ role: "system", content: "", toolsAdded: [{ name: "t" }] }),
			],
		],
		[
			message({ role: "custom", customType: "c", content: "", display: true }),
			[message({ role: "custom", customType: "c", content: "" })],
		],
		[
			message({ role: "branchSummary", summary: "", fromId: "x" }),
			[message({ role: "branchSummary", summary: "", fromId: "" })],
		],
		[
			message({ role: "compactionSummary", summary: "", tokensBefore: 1 }),
			[message({ role: "compactionSummary", summary: "" })],
		],
		[
			compaction,
			[
				{ ...compaction, tokensBefore: "1" },
				{ ...compaction, summary: null },
				{ ...compaction, fromHook: 1 },
				{ ...compaction, systemMessage: { role: "system" } },
				{ ...compaction, systemMessage: { role: "user", content: "hi", timestamp: 1 } },
			],
		],
		[
			{ type: "model_change", provider: "p", modelId: "m" },
			[{ type: "model_change", provider: "p", modelId: "" }],
		],
		[
			{ type: "thinking_level_change", thinkingLevel: "low" },
			[{ type: "thinking_level_change", thinkingLevel: "huge" }],
		],
		[
			{ type: "usage", kind: "k", provider: "p", model: "m", usage },
			[{ type: "usage", kind: "k", provider: "p", model: "m" }],
		],
		[
			{ type: "branch_summary", summary: "", fromId: "x" },
			[{ type: "branch_summary", summary: "", fromId: "x", usage: {} }],
		],
		[{ type: "label", targetId: "e1" }, [{ type: "label", targetId: "e1", label: null }]],
		[{ type: "session_info" }, [{ type: "session_info", name: 1 }]],
		[{ type: "custom", customType: "c" }, [{ type: "custom", customType: "" }]],
		[
			{ type: "custom_message", customType: "c", content, display: false },
			[{ type: "custom_message", customType: "c", content: [{ type: "text" }], display: false }],
		],
		[
			{ type: "context_edit", targetId: "e1", replacement: null },
			[
				{ type: "context_edit", targetId: "e1" },
				{ type: "context_edit", targetId: "e1", replacement: [] },
			],
		],
	];
	const at = "2026-01-01T00:00:00.000Z";
	const parse = (entry: Record<string, unknown>) =>
		parseTranscript(
			[
				{ type: "session", version: 3, id: "s", cwd: "/", timestamp: at },
				{
					id: "e1",
					parentId: null,
					timestamp: at,
					type: "message",
					message: { role: "user", content: "hi", timestamp: 1 },
				},
				{ id: "e2", parentId: "e1", timestamp: at, ...entry },
			]
				.map((row) => `${JSON.stringify(row)}\n`)
				.join(""),
			"s",
		);
	for (const [valid, refused] of cases) {
		expect(parse(valid).entries).toHaveLength(2);
		for (const entry of refused) expect(() => parse(entry)).toThrow("Invalid entry");
	}
});
