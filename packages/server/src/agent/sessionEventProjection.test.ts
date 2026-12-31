import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSessionEvent,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionFactory,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { PiEvent } from "@thinkrail/contracts";
import { projectSessionEvent } from "./sessionEventProjection";

test("compaction_end serializes only the versioned token-count allowlist", () => {
	const source: Extract<AgentSessionEvent, { type: "compaction_end" }> = {
		type: "compaction_end",
		reason: "threshold",
		result: {
			summary: "private conversation summary",
			firstKeptEntryId: "entry-42",
			tokensBefore: 148_000,
			estimatedTokensAfter: 12_000,
			details: { extensionSecret: "not-for-the-wire" },
		},
		aborted: false,
		willRetry: false,
	};

	expect(JSON.stringify(projectSessionEvent(source, null, "session-1"))).toBe(
		JSON.stringify({
			type: "compaction_end",
			reason: "threshold",
			result: { tokensBefore: 148_000, estimatedTokensAfter: 12_000 },
			aborted: false,
			willRetry: false,
		}),
	);
});

test("tool_execution_end drops the programmatic structuredContent and keeps the rest", () => {
	const source: Extract<AgentSessionEvent, { type: "tool_execution_end" }> = {
		type: "tool_execution_end",
		toolCallId: "call-1",
		toolName: "bash",
		result: {
			content: [{ type: "text", text: "ok" }],
			details: { truncation: undefined },
			structuredContent: { output: "x".repeat(1024), truncated: false, exit_code: 0 },
		},
		isError: false,
	};

	expect(projectSessionEvent(source, null, "session-1")).toEqual({
		type: "tool_execution_end",
		toolCallId: "call-1",
		toolName: "bash",
		result: { content: [{ type: "text", text: "ok" }], details: { truncation: undefined } },
		isError: false,
	});
});

test("tool_execution_update drops structuredContent from the partial result", () => {
	const source: Extract<AgentSessionEvent, { type: "tool_execution_update" }> = {
		type: "tool_execution_update",
		toolCallId: "call-2",
		toolName: "stream_tool",
		args: { q: 1 },
		partialResult: {
			content: [{ type: "text", text: "partial" }],
			details: {},
			structuredContent: { rows: ["large"] },
		},
	};

	expect(projectSessionEvent(source, null, "session-1")).toEqual({
		type: "tool_execution_update",
		toolCallId: "call-2",
		toolName: "stream_tool",
		args: { q: 1 },
		partialResult: { content: [{ type: "text", text: "partial" }], details: {} },
	});
});

test("tool results without structuredContent pass through by identity", () => {
	const result = { content: [{ type: "text", text: "ok" }], details: {} };
	const projected = projectSessionEvent(
		{ type: "tool_execution_end", toolCallId: "call-3", toolName: "read", result, isError: false },
		null,
		"session-1",
	);
	expect(projected.type === "tool_execution_end" && projected.result).toBe(result);
});

test("session_info_changed drops terminal escapes and keeps a visible title past the write cap", () => {
	const visible = "x".repeat(100);
	const raw = `\u001b[31m${visible}\u001b[0m`;
	expect(raw.length).toBeGreaterThan(80);
	expect(
		projectSessionEvent({ type: "session_info_changed", name: raw }, null, "session-1"),
	).toEqual({ type: "session_info_changed", name: visible });
	expect(
		projectSessionEvent(
			{ type: "session_info_changed", name: "\u001b[31mred\u001b[0m name" },
			null,
			"session-1",
		),
	).toEqual({ type: "session_info_changed", name: "red name" });
	expect(
		projectSessionEvent({ type: "session_info_changed", name: undefined }, null, "session-1"),
	).toEqual({ type: "session_info_changed", name: undefined });
});

test("entry_appended carries only the appended entry's type", () => {
	const projected = projectSessionEvent(
		{
			type: "entry_appended",
			entry: {
				type: "custom",
				id: "entry-1",
				parentId: null,
				timestamp: "2026-10-24T00:00:00.000Z",
				customType: "extension-state",
				data: { secret: "not-for-the-wire" },
			},
		},
		null,
		"session-1",
	);
	expect(projected).toEqual({ type: "entry_appended", entryType: "custom" });
});

test("only a displayed extension notice leaves an appended entry, as a message without its details", () => {
	const project = (customType: string, display: boolean) =>
		projectSessionEvent(
			{
				type: "entry_appended",
				entry: {
					type: "custom_message",
					id: "entry-1",
					parentId: null,
					timestamp: "2026-10-24T00:00:00.000Z",
					customType,
					content: "checks passed",
					display,
					details: { secret: "not-for-the-wire" },
				},
			},
			null,
			"session-1",
		);
	expect(project("my-ext", true)).toEqual({
		type: "message_end",
		message: {
			role: "custom",
			customType: "my-ext",
			content: "checks passed",
			display: true,
			timestamp: Date.parse("2026-10-24T00:00:00.000Z"),
		},
	});
	const hidden: PiEvent = { type: "entry_appended", entryType: "custom_message" };
	expect(project("my-ext", false)).toEqual(hidden);
	expect(project("todo-review-fix", true)).toEqual(hidden);
});

test("pi announces each notice once, whether an extension sends it or commits it at a boundary", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "thinkrail-notices-"));
	const notice = (customType: string) => ({ customType, content: customType, display: true });
	const extension: ExtensionFactory = (pi) => {
		let turns = 0;
		let settling = false;
		pi.on("turn_end", () => {
			if (turns++ > 0) return;
			pi.sendMessage(notice("sent"), { triggerTurn: false });
			return { entries: [{ type: "custom_message", ...notice("turn-end") }], continue: true };
		});
		pi.on("agent_before_settle", () => {
			if (settling) return;
			settling = true;
			return { entries: [{ type: "custom_message", ...notice("before-settle") }] };
		});
	};
	const model = {
		id: "notices",
		name: "Notices",
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 100,
	};
	const faux = createFauxCore({ provider: "notices", api: "notices", models: [model] });
	faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
	const modelRuntime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	modelRuntime.registerProvider("notices", {
		api: faux.api,
		baseUrl: "http://faux.local",
		apiKey: "faux",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: cwd,
		settingsManager,
		extensionFactories: [extension],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		model: faux.getModel(),
		modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
	});
	const announced: string[] = [];
	session.subscribe((event) => {
		const projected = projectSessionEvent(event, null, session.sessionId);
		if (projected.type === "message_end" && projected.message.role === "custom")
			announced.push(projected.message.customType);
	});
	try {
		await session.prompt("go");
		const persisted = session.sessionManager
			.getBranch()
			.flatMap((entry) => (entry.type === "custom_message" ? [entry.customType] : []));
		expect(persisted.toSorted()).toEqual(["before-settle", "sent", "turn-end"]);
		expect(announced).toEqual(persisted);
	} finally {
		session.dispose();
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("every image an event carries leaves as a reference, while pi's own objects keep their bytes", () => {
	const image = { type: "image" as const, data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" };
	const toolResult = {
		role: "toolResult" as const,
		toolCallId: "call-9",
		toolName: "read",
		content: [{ type: "text" as const, text: "shot.png" }, image],
		isError: false,
		timestamp: 1,
	};
	const sources: AgentSessionEvent[] = [
		{
			type: "tool_execution_end",
			toolCallId: "call-9",
			toolName: "read",
			result: { content: [image], details: {} },
			isError: false,
		},
		{ type: "message_start", message: toolResult },
		{ type: "message_end", message: toolResult },
		{
			type: "turn_end",
			message: {
				role: "assistant",
				content: [],
				api: "x",
				provider: "x",
				model: "x",
				usage: {} as never,
				stopReason: "toolUse",
				timestamp: 1,
			},
			toolResults: [toolResult],
		},
		{ type: "agent_end", messages: [toolResult], willRetry: false },
	];
	for (const source of sources) {
		const wire = JSON.stringify(projectSessionEvent(source, null, "session-1"));
		expect(wire).not.toContain(image.data);
		expect(wire).toContain("/images/session-1/");
	}
	expect(toolResult.content[1]).toBe(image);
	expect(image.data).toBe("iVBORw0KGgoAAAANSUhEUg==");
});
