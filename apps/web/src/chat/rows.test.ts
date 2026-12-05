import { describe, expect, test } from "bun:test";
import type {
	AssistantMessage,
	TurnChangeSet,
	WorkspaceArtifactsSnapshot,
} from "@thinkrail/contracts";
import {
	type ChatRow,
	deriveRows,
	liveRun,
	matchTurnReceipt,
	projectRows,
	sessionRoundArtifacts,
	stabilizeRows,
	turnDivider,
} from "./rows";
import { registerToolRenderer } from "./toolRegistry";
import type { ChatTurn, ToolResultState } from "./types";

registerToolRenderer("primary-tool", () => null, { prominence: "primary" });
registerToolRenderer("bare-tool", () => null, { chrome: "bare" });
registerToolRenderer("suggest-tool", () => null, { composerSuggestions: () => ["Next"] });

type Block =
	| { type: "text"; text: string }
	| { type: "thinking"; thinking: string }
	| { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

function user(id: string, timestamp = 0): ChatTurn {
	return { kind: "user", id, message: { role: "user", content: "hi", timestamp } } as ChatTurn;
}

function userWithAttachment(id: string, names: string[]): ChatTurn {
	return {
		kind: "user",
		id,
		message: {
			role: "user",
			content: [
				{ type: "text", text: "hi" },
				...names.map(() => ({ type: "image" as const, data: "AA==", mimeType: "image/png" })),
			],
			timestamp: 0,
		},
		attachmentNames: names,
	} as ChatTurn;
}

function assistant(
	id: string,
	blocks: Block[],
	opts: {
		streaming?: boolean;
		stopReason?: AssistantMessage["stopReason"];
		timestamp?: number;
	} = {},
): ChatTurn {
	return {
		kind: "assistant",
		id,
		streaming: opts.streaming ?? false,
		message: {
			role: "assistant",
			content: blocks,
			stopReason: opts.stopReason ?? "stop",
			timestamp: opts.timestamp ?? 0,
		},
	} as unknown as ChatTurn;
}

function done(id: string, endedAt = 0): ChatTurn {
	return { kind: "system", id, endedAt } as ChatTurn;
}

const tc = (id: string, name = "bash"): Block => ({ type: "toolCall", id, name, arguments: {} });
const think = (thinking: string): Block => ({ type: "thinking", thinking });
const text = (t: string): Block => ({ type: "text", text: t });

const kinds = (rows: ReturnType<typeof deriveRows>) => rows.map((r) => r.kind);

function commandResult(
	id: string,
	timestamp: number,
	status: "completed" | "stopped" = "completed",
): ChatTurn {
	return {
		kind: "backgroundCommandCompletion",
		id,
		timestamp,
		details: {
			id: `bg-${id}`,
			sessionId: "s",
			name: "e2e",
			status,
			startedAt: 0,
			finishedAt: timestamp,
			exitCode: status === "completed" ? 0 : null,
			output: { text: "", truncated: false },
		},
	};
}

function messageRow(id: string, kind: "user" | "markdown"): ChatRow {
	return kind === "user"
		? { kind, id, message: { role: "user", content: id, timestamp: 0 } }
		: { kind, id, text: id };
}

describe("projectRows message order", () => {
	test("newest-first reverses both request groups and their rows while keeping a prelude separate", () => {
		const rows: ChatRow[] = [
			{ kind: "system", id: "prelude", text: "connected" },
			messageRow("u1", "user"),
			messageRow("a1", "markdown"),
			{ kind: "system", id: "s1", text: "done" },
			messageRow("u2", "user"),
			messageRow("a2", "markdown"),
			{ kind: "system", id: "s2", text: "done" },
		];

		expect(projectRows(rows, "newest-first").map((row) => row.id)).toEqual([
			"s2",
			"a2",
			"u2",
			"s1",
			"a1",
			"u1",
			"prelude",
		]);
	});

	test("oldest-first preserves canonical row order and newest-first preserves row objects", () => {
		const activity: ChatRow = { kind: "activity", id: "work", steps: [], live: false };
		const user = messageRow("u1", "user");
		const rows: ChatRow[] = [user, activity];
		expect(projectRows(rows, "oldest-first")).toBe(rows);
		expect(projectRows(rows, "newest-first")).toEqual([activity, user]);
		expect(projectRows(rows, "newest-first")[0]).toBe(activity);
	});
});

describe("deriveRows grouping", () => {
	test("keeps one outer activity run and nests tools under the preceding thinking block", () => {
		const turns = [
			user("u1"),
			assistant("a1", [tc("t0", "read"), think("plan"), tc("t1", "bash")]),
			assistant("a2", [tc("t2", "read"), think("revise"), tc("t3", "edit")]),
			assistant("a3", [text("the answer")]),
			done("s1"),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual(["user", "activity", "markdown", "divider"]);
		const activity = rows[1];
		if (activity?.kind !== "activity") throw new Error("expected one activity row");
		expect(activity).toMatchObject({ id: "activity:t0", live: false });
		expect(activity.steps).toMatchObject([
			{ kind: "tool", id: "t0" },
			{
				kind: "thinking",
				id: "a1:thinking:1",
				text: "plan",
				tools: [{ id: "t1" }, { id: "t2" }],
			},
			{
				kind: "thinking",
				id: "a2:thinking:1",
				text: "revise",
				tools: [{ id: "t3" }],
			},
		]);
	});

	test("non-empty text splits the run; empty/whitespace text and empty thinking do not", () => {
		const turns = [
			user("u1"),
			assistant("a1", [
				tc("t1"),
				text("  "),
				think(""),
				tc("t2"),
				text("interim narration"),
				tc("t3"),
			]),
			done("s1"),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual(["user", "activity", "markdown", "activity", "divider"]);
		const first = rows[1];
		const second = rows[3];
		if (first?.kind !== "activity" || second?.kind !== "activity") throw new Error("bad rows");
		expect(first.steps.map((s) => s.id)).toEqual(["t1", "t2"]);
		expect(second.steps.map((s) => s.id)).toEqual(["t3"]);
	});

	test("keeps one multi-paragraph assistant text block as one unchanged markdown row", () => {
		const content = [
			"The first paragraph explains the result without changing its Markdown structure.",
			"The second paragraph preserves the exact text inside the same assistant block.",
			"The third paragraph is still part of that one canonical row.",
		].join("\n\n");
		const rows = deriveRows([assistant("assistant-long", [text(content)])], {}, false);

		expect(rows).toEqual([{ kind: "markdown", id: "assistant-long:text:0", text: content }]);
	});

	test("a primary tool escapes the fold as its own row and breaks the run (bare implies primary)", () => {
		const turns = [
			user("u1"),
			assistant("a1", [tc("t1"), tc("v1", "primary-tool"), tc("t2"), tc("q1", "bare-tool")]),
			done("s1"),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual(["user", "activity", "tool", "activity", "tool", "divider"]);
		const primary = rows[2];
		if (primary?.kind !== "tool") throw new Error("expected tool row");
		expect(primary.toolCallId).toBe("v1");
		expect(rows[4]?.id).toBe("q1");
	});

	test("a user turn's attachmentNames pass through to its row (echo-only; hydrated turns carry none)", () => {
		const rows = deriveRows([userWithAttachment("u1", ["shot.png"]), user("u2")], {}, false);
		expect(rows[0]?.kind === "user" ? rows[0].attachmentNames : null).toEqual(["shot.png"]);
		expect(rows[1]?.kind === "user" ? "attachmentNames" in rows[1] : null).toBe(false);
	});

	test("non-assistant turns (user/system/error/retry) break runs and map 1:1", () => {
		const turns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [tc("t1")]),
			{ kind: "error", id: "e1", text: "boom", recovery: "try-again" },
			{
				kind: "retry",
				id: "r1",
				source: "summarization",
				attempt: 1,
				maxAttempts: 3,
				delayMs: 500,
			},
			assistant("a2", [tc("t2")]),
		];
		const rows = deriveRows(turns, {}, true);
		expect(kinds(rows)).toEqual(["user", "activity", "error", "retry", "activity"]);
		expect(rows[2]?.kind === "error" ? rows[2].recovery : undefined).toBe("try-again");
		expect(rows[3]?.kind === "retry" && rows[3].source).toBe("summarization");
		expect(rows[1]?.kind === "activity" && rows[1].steps.length).toBe(1);
		expect(rows[4]?.kind === "activity" && rows[4].steps.length).toBe(1);
	});

	test("a subagentCompletion turn closes the run's round and maps 1:1 to its own row", () => {
		const details = {
			childSessionId: "child-1",
			roleName: "scout",
			task: "map",
			status: "completed",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				cost: 0,
				turns: 1,
				contextTokens: 2,
			},
			durationMs: 1000,
		} as const;
		const turns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [tc("t1")]),
			{ kind: "subagentCompletion", id: "sc1", details, text: "the report", timestamp: 0 },
			assistant("a2", [tc("t2")]),
		];
		const rows = deriveRows(turns, {}, true);
		expect(kinds(rows)).toEqual(["user", "activity", "divider", "subagentCompletion", "activity"]);
		const row = rows[3];
		expect(row?.kind === "subagentCompletion" && row.details.childSessionId).toBe("child-1");
		expect(row?.kind === "subagentCompletion" && row.text).toBe("the report");
	});

	test("steps are dead when the owning assistant could not execute its tool calls", () => {
		for (const stopReason of ["aborted", "error", "length"] as const) {
			const turns = [
				user("u1"),
				assistant("a1", [tc("t1")]),
				assistant("a2", [tc("t2")], { stopReason }),
			];
			const rows = deriveRows(turns, {}, false);
			const activity = rows[1];
			if (activity?.kind !== "activity") throw new Error("expected activity row");
			const [s1, s2] = activity.steps;
			expect(s1?.kind === "tool" && s1.dead).toBe(false);
			expect(s2?.kind === "tool" && s2.dead).toBe(true);
		}
	});

	test("pairs each tool step with its result state by toolCallId", () => {
		const results: Record<string, ToolResultState> = {
			t1: { status: "done", raw: "ok" },
			t2: { status: "error", raw: "bad" },
		};
		const rows = deriveRows(
			[user("u1"), assistant("a1", [tc("t1"), tc("t2"), tc("t3")])],
			results,
			true,
		);
		const activity = rows[1];
		if (activity?.kind !== "activity") throw new Error("expected activity row");
		const [s1, s2, s3] = activity.steps;
		expect(s1?.kind === "tool" && s1.tool?.status).toBe("done");
		expect(s2?.kind === "tool" && s2.tool?.status).toBe("error");
		expect(s3?.kind === "tool" && s3.tool).toBeUndefined();
	});
});

describe("deriveRows compaction notices", () => {
	test("a compaction turn maps 1:1 to its own row and breaks the activity run (never folded)", () => {
		const turns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [tc("t1", "bash")]),
			{ kind: "compaction", id: "c1", status: "done", tokensBefore: 268_909, tokensAfter: 12_000 },
			assistant("a2", [tc("t2", "read")]),
			done("s1"),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual(["user", "activity", "compaction", "activity", "divider"]);
		expect(rows[2]).toMatchObject({
			kind: "compaction",
			id: "c1",
			status: "done",
			tokensBefore: 268_909,
			tokensAfter: 12_000,
		});
	});

	test("a running compaction notice renders while the transcript streams (no dead air)", () => {
		const turns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [], { stopReason: "length" }),
			{ kind: "compaction", id: "c1", status: "running" },
		];
		expect(kinds(deriveRows(turns, {}, true))).toEqual(["user", "compaction"]);
	});
});

describe("deriveRows live trailing run", () => {
	test("the one trailing outer activity run is live while its nested groups stay structural", () => {
		const turns = [
			user("u1"),
			assistant("a1", [think("first"), tc("t1"), think("second"), tc("t2")], {
				streaming: true,
			}),
		];
		const rows = deriveRows(turns, {}, true);
		expect(kinds(rows)).toEqual(["user", "activity"]);
		const activity = rows[1];
		if (activity?.kind !== "activity") throw new Error("expected activity row");
		expect(activity.live).toBe(true);
		expect(activity.steps.map((step) => step.kind)).toEqual(["thinking", "thinking"]);
		expect(
			activity.steps.every(
				(step) => step.kind === "thinking" && step.tools.every((tool) => tool.streaming),
			),
		).toBe(true);
	});

	test("the run stops being live the moment answer text starts (auto-collapse trigger)", () => {
		const turns = [
			user("u1"),
			assistant("a1", [think("hmm"), tc("t1"), text("The answer is")], { streaming: true }),
		];
		const rows = deriveRows(turns, {}, true);
		expect(kinds(rows)).toEqual(["user", "activity", "markdown"]);
		expect(rows[1]?.kind === "activity" && rows[1].live).toBe(false);
	});

	test("a finished transcript has no live run (aborted mid-run folds plainly)", () => {
		const turns = [user("u1"), assistant("a1", [tc("t1")], { stopReason: "aborted" })];
		const rows = deriveRows(turns, {}, false);
		const activity = rows[1];
		if (activity?.kind !== "activity") throw new Error("expected activity row");
		expect(activity.live).toBe(false);
	});

	test("a run broken by a mid-round user boundary is never live even while streaming", () => {
		const turns = [
			user("u1"),
			assistant("a1", [tc("t1")]),
			done("s1"),
			user("u2"),
			assistant("a2", [tc("t2")], { streaming: true }),
		];
		const rows = deriveRows(turns, {}, true);
		expect(kinds(rows)).toEqual(["user", "activity", "divider", "user", "activity"]);
		expect(rows[1]?.kind === "activity" && rows[1].live).toBe(false);
		expect(rows[4]?.kind === "activity" && rows[4].live).toBe(true);
	});

	test("row and step ids are stable across streaming snapshots (fold-state keys)", () => {
		const early = deriveRows(
			[user("u1"), assistant("a1", [think("h"), tc("t1")], { streaming: true })],
			{},
			true,
		);
		const late = deriveRows(
			[
				user("u1"),
				assistant("a1", [think("hmm more"), tc("t1"), tc("t2")], { streaming: false }),
				assistant("a2", [tc("t3")], { streaming: true }),
			],
			{},
			true,
		);
		const a1 = early[1];
		const a2 = late[1];
		if (a1?.kind !== "activity" || a2?.kind !== "activity") throw new Error("bad rows");
		expect(a2.id).toBe(a1.id);
		const firstEarly = a1.steps[0];
		const firstLate = a2.steps[0];
		if (firstEarly?.kind !== "thinking" || firstLate?.kind !== "thinking")
			throw new Error("expected nested thinking");
		expect(firstLate.id).toBe(firstEarly.id);
		expect(firstLate.tools.slice(0, 1).map((step) => step.id)).toEqual(
			firstEarly.tools.map((step) => step.id),
		);
	});
});

describe("deriveRows dividers", () => {
	test("a divider row closes the round at its done marker, which folds into it as the outcome", () => {
		const turns = [user("u1", 1_000), assistant("a1", [tc("t1", "write")]), done("s1", 3_000)];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual(["user", "activity", "divider"]);
		const divider = rows[2];
		if (divider?.kind !== "divider") throw new Error("expected divider row");
		expect(divider.data).toMatchObject({ outcome: "done", toolCount: 1, elapsedMs: 2_000 });
		expect(divider.id).toBe("s1:divider");
	});

	test("an extension notice with text keeps its own system row", () => {
		const notice: ChatTurn = { kind: "system", id: "n1", text: "Heads up" };
		const rows = deriveRows(
			[user("u1"), notice, assistant("a1", [text("ok")]), done("s1")],
			{},
			false,
		);
		expect(kinds(rows)).toEqual(["user", "system", "markdown", "divider"]);
	});

	test("a round a suggestions call ended is done after a reload too, with no closer to read", () => {
		const outcomes = (turns: ChatTurn[], results: Record<string, ToolResultState>) =>
			deriveRows(turns, results, false).flatMap((row) =>
				row.kind === "divider" ? [row.data.outcome] : [],
			);
		const suggested = assistant("a1", [text("Fixed."), tc("s1", "suggest-tool")], {
			stopReason: "toolUse",
		});
		const ok: ToolResultState = { status: "done", raw: {} };
		expect(outcomes([user("u1"), suggested], { s1: ok })).toEqual(["done"]);
		expect(outcomes([user("u1"), suggested], { s1: { status: "error", raw: {} } })).toEqual([null]);
		const plainTool = assistant("a1", [text("Running."), tc("b1")], { stopReason: "toolUse" });
		expect(outcomes([user("u1"), plainTool], { b1: ok })).toEqual([null]);
	});

	test("the divider outcome follows the round's last reply and closer", () => {
		const outcomes = (turns: ChatTurn[], streaming = false) =>
			deriveRows(turns, {}, streaming).flatMap((row) =>
				row.kind === "divider" ? [row.data.outcome] : [],
			);
		const failed = assistant("a1", [text("hi")], { stopReason: "error" });
		const closer: ChatTurn = {
			kind: "error",
			id: "e1",
			text: "529",
			failure: "error",
			recovery: "try-again",
		};
		const notice: ChatTurn = { kind: "error", id: "e2", text: "rename failed" };
		expect(outcomes([user("u1"), failed, closer])).toEqual(["error"]);
		expect(outcomes([user("u1"), closer])).toEqual(["error"]);
		expect(
			outcomes([user("u1"), assistant("a1", [text("hi")], { stopReason: "length" }), done("s1")]),
		).toEqual(["error"]);
		expect(outcomes([user("u1"), assistant("a1", [text("hi")]), closer])).toEqual(["error"]);
		expect(outcomes([user("u1"), assistant("a1", [text("hi")]), done("s1"), closer])).toEqual([
			"error",
		]);
		expect(outcomes([user("u1"), assistant("a1", [text("hi")]), closer, done("s1")])).toEqual([
			"done",
		]);
		expect(
			outcomes([user("u1"), assistant("a1", [text("hi")], { stopReason: "aborted" }), done("s1")]),
		).toEqual(["stopped"]);
		expect(outcomes([user("u1"), assistant("a1", [text("hi")]), done("s1"), notice])).toEqual([
			"done",
		]);
		expect(outcomes([user("u1"), assistant("a1", [text("hi")]), notice])).toEqual(["done"]);
		expect(outcomes([user("u1"), failed, user("u2"), assistant("a2", [text("ok")])])).toEqual([
			"error",
			"done",
		]);
		expect(
			outcomes(
				[
					user("u1"),
					assistant("a1", [tc("t1")], { stopReason: "toolUse" }),
					user("u2"),
					assistant("a2", [text("on it")], { streaming: true }),
				],
				true,
			),
		).toEqual([null]);
	});

	test("a result after a settled round keeps that round's divider and opens its own round", () => {
		const turns: ChatTurn[] = [
			user("u1", 1_000),
			assistant("a1", [tc("t1")], { timestamp: 3_000 }),
			commandResult("r1", 600_000),
			assistant("a2", [text("e2e is green")], { timestamp: 612_000 }),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual([
			"user",
			"activity",
			"divider",
			"backgroundCommandCompletion",
			"markdown",
			"divider",
		]);
		const [first, second] = rows.filter((row) => row.kind === "divider");
		if (first?.kind !== "divider" || second?.kind !== "divider") throw new Error("dividers");
		expect(first.data).toMatchObject({ toolCount: 1, elapsedMs: 2_000 });
		expect(second.data).toMatchObject({ toolCount: 0, elapsedMs: 12_000 });
	});

	test("a review-fix request and a subagent result open rounds too", () => {
		const turns: ChatTurn[] = [
			user("u1", 0),
			assistant("a1", [text("done")], { timestamp: 1_000 }),
			{
				kind: "reviewFix",
				id: "f1",
				details: { itemId: "i", itemTitle: "t", comments: [] },
				text: "",
				timestamp: 5_000,
			},
			assistant("a2", [text("fixed")], { timestamp: 8_000 }),
		];
		const rows = deriveRows(turns, {}, false);
		expect(kinds(rows)).toEqual([
			"user",
			"markdown",
			"divider",
			"reviewFix",
			"markdown",
			"divider",
		]);
		const last = rows.at(-1);
		expect(last?.kind === "divider" && last.data.elapsedMs).toBe(3_000);
	});

	test("a result nobody reacts to (a user stop) gets no divider of its own", () => {
		const turns: ChatTurn[] = [
			user("u1", 0),
			assistant("a1", [text("started")], { timestamp: 1_000 }),
			commandResult("r1", 9_000, "stopped"),
		];
		expect(kinds(deriveRows(turns, {}, false))).toEqual([
			"user",
			"markdown",
			"divider",
			"backgroundCommandCompletion",
		]);
	});

	test("a result delivered while the agent reacts closes the earlier round at once", () => {
		const turns: ChatTurn[] = [
			user("u1", 0),
			assistant("a1", [text("renamed")], { timestamp: 1_000 }),
			commandResult("r1", 2_000),
			assistant("a2", [text("by the way…")], { streaming: true, timestamp: 2_500 }),
		];
		expect(kinds(deriveRows(turns, {}, true))).toEqual([
			"user",
			"markdown",
			"divider",
			"backgroundCommandCompletion",
			"markdown",
		]);
	});

	test("no divider while the round still streams", () => {
		const rows = deriveRows(
			[user("u1"), assistant("a1", [text("answering…")], { streaming: true })],
			{},
			true,
		);
		expect(kinds(rows)).toEqual(["user", "markdown"]);
	});
});

function assistantWithPaths(
	id: string,
	toolCalls: Array<{ name: string; path?: string }>,
	timestamp = 0,
): ChatTurn {
	return assistant(
		id,
		toolCalls.map((t, i) => ({
			type: "toolCall",
			id: `${id}-${i}`,
			name: t.name,
			arguments: t.path ? { path: t.path } : {},
		})),
		{ timestamp },
	);
}

test("turnDivider is null with no turn to open the round (nothing to summarize)", () => {
	expect(turnDivider([done("s1", 1000)], 0)).toBeNull();
});

test("turnDivider counts tools, collects only edit/write files, and measures user→end elapsed", () => {
	const turns: ChatTurn[] = [
		user("u1", 1_000),
		assistantWithPaths("a1", [
			{ name: "bash" },
			{ name: "write", path: "a.ts" },
			{ name: "edit", path: "a.ts" },
			{ name: "read", path: "b.ts" },
		]),
		done("s1", 73_000),
	];
	const d = turnDivider(turns, 2);
	expect(d?.toolCount).toBe(4);
	expect(d?.changedFiles).toEqual(["a.ts"]);
	expect(d?.elapsedMs).toBe(72_000);
});

test("turnDivider spans multiple assistant turns in the round and dedupes files", () => {
	const turns: ChatTurn[] = [
		user("u1", 0),
		assistantWithPaths("a1", [{ name: "write", path: "x.ts" }]),
		assistantWithPaths("a2", [
			{ name: "edit", path: "x.ts" },
			{ name: "write", path: "y.ts" },
		]),
		done("s1", 5_000),
	];
	const d = turnDivider(turns, 3);
	expect(d?.toolCount).toBe(3);
	expect(d?.changedFiles).toEqual(["x.ts", "y.ts"]);
	expect(d?.elapsedMs).toBe(5_000);
});

test("turnDivider falls back to the last assistant timestamp when there is no done marker (hydrated)", () => {
	const turns: ChatTurn[] = [
		user("u1", 1_000),
		assistantWithPaths("a1", [{ name: "write", path: "x.ts" }], 6_000),
	];
	const d = turnDivider(turns, 1);
	expect(d?.toolCount).toBe(1);
	expect(d?.changedFiles).toEqual(["x.ts"]);
	expect(d?.elapsedMs).toBe(5_000);
});

test("turnDivider reports no changed files / zero tools for a plain Q&A round", () => {
	const turns: ChatTurn[] = [user("u1", 0), assistantWithPaths("a1", [], 2_000), done("s1", 2_000)];
	const d = turnDivider(turns, 2);
	expect(d?.toolCount).toBe(0);
	expect(d?.specs).toEqual([]);
	expect(d?.changedFiles).toEqual([]);
	expect(d?.elapsedMs).toBe(2_000);
});

test("turnDivider splits specs from code changes via isSpec, each path on exactly one side", () => {
	const turns: ChatTurn[] = [
		user("u1", 0),
		assistantWithPaths("a1", [
			{ name: "write", path: "packages/pi-todos/SPEC.md" },
			{ name: "edit", path: "packages/pi-todos/core/store.ts" },
		]),
		done("s1", 5_000),
	];
	const d = turnDivider(turns, 2, (p) => p.endsWith("SPEC.md"));
	expect(d?.specs).toEqual(["packages/pi-todos/SPEC.md"]);
	expect(d?.changedFiles).toEqual(["packages/pi-todos/core/store.ts"]);
});

test("turnDivider counts a gitignored scratch spec as a spec, not as a (never-visible) change", () => {
	const path = ".thinkrail/context/TASK-todo-linear-groups.md";
	const turns: ChatTurn[] = [
		user("u1", 0),
		assistantWithPaths("a1", [
			{ name: "spec_create", path },
			{ name: "write", path },
			{ name: "edit", path },
		]),
		done("s1", 5_000),
	];
	const d = turnDivider(turns, 2, () => false);
	expect(d?.toolCount).toBe(3);
	expect(d?.specs).toEqual([path]);
	expect(d?.changedFiles).toEqual([]);
});

test("turnDivider lets the spec side win a tie — a path reached by both routes is never double-counted", () => {
	const path = "docs/SPEC.md";
	const turns: ChatTurn[] = [
		user("u1", 0),
		assistantWithPaths("a1", [
			{ name: "edit", path },
			{ name: "spec_create", path },
		]),
		done("s1", 5_000),
	];
	const d = turnDivider(turns, 2);
	expect(d?.specs).toEqual([path]);
	expect(d?.changedFiles).toEqual([]);
});

test("a round's artifacts are the ones a run of this chat created or changed within the round", () => {
	const snapshot: WorkspaceArtifactsSnapshot = {
		workspaceId: "w1",
		dir: ".thinkrail/context",
		outputs: null,
		artifacts: [
			{
				path: ".thinkrail/context/mockups/a.html",
				state: "live",
				size: 1,
				changedAt: 1,
				firstSeenAt: 1,
				role: "result",
				published: true,
				rounds: [
					{ sessionId: "s1", startedAt: 1_500 },
					{ sessionId: "s1", startedAt: 20_500 },
				],
			},
			{
				path: ".thinkrail/context/mockups/b.html",
				state: "live",
				size: 1,
				changedAt: 1,
				firstSeenAt: 1,
				role: "result",
				rounds: [{ sessionId: "s1", startedAt: 1_700 }],
			},
			{
				path: ".thinkrail/context/mockups/_scratch/a.png",
				state: "live",
				size: 1,
				changedAt: 1,
				firstSeenAt: 1,
				role: "working",
				rounds: [{ sessionId: "s1", startedAt: 1_600 }],
			},
			{
				path: ".thinkrail/context/other-chat.md",
				state: "live",
				size: 1,
				changedAt: 1,
				firstSeenAt: 1,
				role: "result",
				rounds: [{ sessionId: "s2", startedAt: 1_600 }],
			},
			{
				path: ".thinkrail/context/gone.md",
				state: "deleted",
				size: 1,
				changedAt: 1,
				firstSeenAt: 1,
				role: "result",
				rounds: [{ sessionId: "s1", startedAt: 1_600 }],
			},
		],
	};
	const turns: ChatTurn[] = [
		user("u1", 1_000),
		assistantWithPaths("a1", [], 5_000),
		user("u2", 10_000),
		assistantWithPaths("a2", [], 12_000),
		user("u3", 20_000),
		assistantWithPaths("a3", [], 22_000),
	];
	const published = sessionRoundArtifacts(snapshot, "s1", "published");
	expect(turnDivider(turns, 1, undefined, [], undefined, published)?.artifacts).toEqual([
		{ path: ".thinkrail/context/mockups/a.html", label: "mockups/a.html" },
	]);
	expect(turnDivider(turns, 3, undefined, [], undefined, published)?.artifacts).toEqual([]);
	expect(turnDivider(turns, 5, undefined, [], undefined, published)?.artifacts).toHaveLength(1);
	const results = sessionRoundArtifacts(snapshot, "s1", "results");
	expect(
		turnDivider(turns, 1, undefined, [], undefined, results)?.artifacts.map((a) => a.label),
	).toEqual(["mockups/a.html", "mockups/b.html"]);
	const everything = sessionRoundArtifacts(snapshot, "s1", "all");
	expect(
		turnDivider(turns, 1, undefined, [], undefined, everything)?.artifacts.map((a) => a.label),
	).toEqual(["mockups/_scratch/a.png", "mockups/a.html", "mockups/b.html"]);
	expect(sessionRoundArtifacts(undefined, "s1", "results")).toEqual([]);
});

describe("stabilizeRows identity", () => {
	test("reuses the prior object for unchanged rows and keeps the new one for changed rows", () => {
		const turns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [text("first answer")]),
			user("u2"),
			assistant("a2", [text("partial")], { streaming: true }),
		];
		const first = deriveRows(turns, {}, true);

		// Next delta only grows the live assistant text; earlier rows are structurally unchanged.
		const nextTurns: ChatTurn[] = [
			user("u1"),
			assistant("a1", [text("first answer")]),
			user("u2"),
			assistant("a2", [text("partial answer growing")], { streaming: true }),
		];
		const second = deriveRows(nextTurns, {}, true);
		const stable = stabilizeRows(first, second);

		expect(stable.length).toBe(second.length);
		for (let i = 0; i < stable.length; i++) {
			const id = stable[i]?.id;
			const prior = first.find((r) => r.id === id);
			if (id === "a2:text:0") {
				expect(stable[i]).toBe(second[i]); // changed row keeps the fresh object
			} else {
				expect(stable[i]).toBe(prior); // unchanged rows reuse the prior reference
			}
		}
	});

	test("returns the new array unchanged when there is no prior", () => {
		const rows = deriveRows([user("u1"), assistant("a1", [text("hi")])], {}, false);
		expect(stabilizeRows([], rows)).toBe(rows);
	});
});

test("turnDivider treats every written file as a change when no classifier is supplied", () => {
	const turns: ChatTurn[] = [
		user("u1", 0),
		assistantWithPaths("a1", [{ name: "write", path: "SPEC.md" }]),
		done("s1", 5_000),
	];
	const d = turnDivider(turns, 2);
	expect(d?.specs).toEqual([]);
	expect(d?.changedFiles).toEqual(["SPEC.md"]);
});

function agentTurn(id: string, startedAt: number, paths: string[], head = "b"): TurnChangeSet {
	return {
		id,
		workspaceId: "ws",
		sessionId: "s",
		startedAt,
		settledAt: startedAt + 1_000,
		baseTree: "a".repeat(40),
		headTree: head.repeat(40),
		changes: paths.map((path) => ({ path, status: "modified" as const, added: 2, removed: 1 })),
	};
}

test("a host turn receipt replaces the tool-argument file list for the round it falls into", () => {
	const turns: ChatTurn[] = [
		user("u1", 10_000),
		assistantWithPaths("a1", [{ name: "write", path: "x.ts" }], 12_000),
		done("s1", 15_000),
		user("u2", 20_000),
		assistantWithPaths("a2", [{ name: "write", path: "y.ts" }], 22_000),
		done("s2", 25_000),
	];
	const records = [
		agentTurn("r1", 10_400, ["x.ts", "generated.ts"]),
		agentTurn("r2", 20_300, ["y.ts"], "c"),
	];
	const first = turnDivider(turns, 2, () => false, records);
	expect(first?.changedFiles).toEqual(["generated.ts", "x.ts"]);
	expect(first?.receipt?.scope).toEqual({
		kind: "turn",
		id: "r1",
		baseTree: "a".repeat(40),
		headTree: "b".repeat(40),
		startedAt: 10_400,
	});
	const second = turnDivider(turns, 5, () => false, records);
	expect(second?.changedFiles).toEqual(["y.ts"]);
	expect(second?.receipt?.scope.id).toBe("r2");
	// without a record the divider keeps the argument-derived list and offers no receipt
	expect(turnDivider(turns, 5, () => false, [])?.receipt).toBeNull();
	expect(turnDivider(turns, 5, () => false, [])?.changedFiles).toEqual(["y.ts"]);
});

test("several runs inside one round merge into one receipt spanning first base to last head", () => {
	const receipt = matchTurnReceipt(
		[agentTurn("r1", 1_000, ["a.ts"]), agentTurn("r2", 4_000, ["a.ts", "b.ts"], "c")],
		800,
		null,
	);
	expect(receipt?.changes.map((change) => change.path)).toEqual(["a.ts", "b.ts"]);
	// a merged range is its own scope: it must not share a tab with the last run on its own
	expect(receipt?.scope).toMatchObject({
		id: "r1..r2",
		baseTree: "a".repeat(40),
		headTree: "c".repeat(40),
		startedAt: 1_000,
	});
	expect(matchTurnReceipt([agentTurn("r1", 1_000, ["a.ts"])], 20_000, 30_000)).toBeNull();
	expect(matchTurnReceipt([agentTurn("r1", 1_000, ["a.ts"])], null, 30_000)).toBeNull();
});

test("each run belongs to the round whose prompt started it, even across a quick follow-up", () => {
	const turns: ChatTurn[] = [
		user("u1", 10_000),
		done("s1", 11_500),
		user("u2", 12_000),
		done("s2", 25_000),
	];
	const records = [agentTurn("r1", 10_200, ["x.ts"]), agentTurn("r2", 12_100, ["y.ts"], "c")];
	expect(turnDivider(turns, 1, () => false, records)?.receipt?.scope.id).toBe("r1");
	expect(turnDivider(turns, 3, () => false, records)?.receipt?.scope.id).toBe("r2");
	// a round that failed before any assistant message still ends at the next prompt
	const failed: ChatTurn[] = [user("u1", 10_000), user("u2", 12_000), done("s2", 25_000)];
	expect(turnDivider(failed, 2, () => false, records)?.receipt?.scope.id).toBe("r2");
});

test("a result splits receipts: the earlier run stays with its prompt, the wake-up run with the result", () => {
	const turns: ChatTurn[] = [
		user("u1", 10_000),
		assistantWithPaths("a1", [{ name: "write", path: "x.ts" }], 12_000),
		commandResult("r1", 60_000),
		assistantWithPaths("a2", [{ name: "edit", path: "y.ts" }], 65_000),
	];
	const records = [agentTurn("run1", 10_200, ["x.ts"]), agentTurn("run2", 60_050, ["y.ts"], "c")];
	expect(turnDivider(turns, 1, () => false, records)?.receipt?.scope.id).toBe("run1");
	const reaction = turnDivider(turns, 3, () => false, records);
	expect(reaction?.receipt?.scope.id).toBe("run2");
	expect(reaction?.changedFiles).toEqual(["y.ts"]);
	expect(reaction?.elapsedMs).toBe(5_000);
});

test("prompts less than one second apart cannot steal one another's receipts", () => {
	const turns: ChatTurn[] = [
		user("u1", 10_000),
		done("s1", 10_300),
		user("u2", 10_500),
		done("s2", 10_900),
	];
	const records = [agentTurn("r1", 10_010, ["x.ts"]), agentTurn("r2", 10_510, ["y.ts"], "c")];
	expect(turnDivider(turns, 1, () => false, records)?.receipt?.scope.id).toBe("r1");
	expect(turnDivider(turns, 3, () => false, records)?.receipt?.scope.id).toBe("r2");
});

test("receipt paths and absolute spec-tool paths share one canonical specs entry", () => {
	const turns: ChatTurn[] = [
		user("u1", 1_000),
		assistantWithPaths("a1", [{ name: "spec_create", path: "/worktree/docs/SPEC.md" }], 1_500),
		done("s1", 3_000),
	];
	for (const classified of [false, true]) {
		const divider = turnDivider(
			turns,
			2,
			() => classified,
			[agentTurn("r1", 1_200, ["docs/SPEC.md"])],
			"/worktree",
		);
		expect(divider?.specs).toEqual(["docs/SPEC.md"]);
		expect(divider?.changedFiles).toEqual([]);
	}
});

test("receipt paths the spec matcher claims land on the specs side", () => {
	const turns: ChatTurn[] = [user("u1", 1_000), done("s1", 3_000)];
	const d = turnDivider(turns, 1, (path) => path.endsWith("SPEC.md"), [
		agentTurn("r1", 1_200, ["src/a.ts", "docs/SPEC.md"]),
	]);
	expect(d?.specs).toEqual(["docs/SPEC.md"]);
	expect(d?.changedFiles).toEqual(["src/a.ts"]);
});

describe("background results follow how they reached the agent", () => {
	const runDetails = {
		childSessionId: "child-1",
		roleName: "reviewer",
		task: "review",
		status: "completed",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0,
			turns: 1,
			contextTokens: 2,
		},
		durationMs: 1000,
	} as const;

	function pushed(delivery?: "wake" | "run" | "appended"): ChatTurn {
		return {
			kind: "subagentCompletion",
			id: "pushed",
			details: { ...runDetails, ...(delivery ? { delivery } : {}) },
			text: "report",
			timestamp: 5,
		};
	}

	function pull(id: string): Block {
		return {
			type: "toolCall",
			id,
			name: "get_subagent_result",
			arguments: { session_id: "child-1" },
		};
	}

	function pullResult(status: "completed" | "running"): ToolResultState {
		return {
			status: "done",
			raw: {
				content: [
					{ type: "text", text: status === "completed" ? "PULLED_REPORT" : "Still running." },
				],
				details: { ...runDetails, status },
			},
		};
	}

	test("a result delivered mid-run stays inside the round instead of opening one", () => {
		const turns = [
			user("u1"),
			assistant("a1", [tc("t1")]),
			pushed("run"),
			assistant("a2", [text("reacted")]),
		];
		expect(kinds(deriveRows(turns, {}, false))).toEqual([
			"user",
			"activity",
			"subagentCompletion",
			"markdown",
			"divider",
		]);
	});

	test("a result that woke the agent opens its round, like a result without a marker", () => {
		for (const delivery of ["wake", undefined] as const) {
			const turns = [
				user("u1"),
				assistant("a1", [text("done")]),
				pushed(delivery),
				assistant("a2", [text("reacted")]),
			];
			expect(kinds(deriveRows(turns, {}, false))).toEqual([
				"user",
				"markdown",
				"divider",
				"subagentCompletion",
				"markdown",
				"divider",
			]);
		}
	});

	test("a finished result the agent pulled renders as the same result row, once per run", () => {
		const turns = [
			user("u1"),
			assistant("a1", [tc("t1"), pull("p1")]),
			assistant("a2", [pull("p2"), text("done")]),
		];
		const rows = deriveRows(
			turns,
			{ p1: pullResult("completed"), p2: pullResult("completed") },
			false,
		);
		expect(kinds(rows)).toEqual([
			"user",
			"activity",
			"subagentCompletion",
			"activity",
			"markdown",
			"divider",
		]);
		const row = rows[2];
		expect(row?.id).toBe("p1");
		expect(row?.kind === "subagentCompletion" && row.text).toBe("PULLED_REPORT");
		expect(row?.kind === "subagentCompletion" && row.details.delivery).toBe("run");
	});

	test("a status check or a pull of an already pushed result stays a routine step", () => {
		const running = deriveRows(
			[user("u1"), assistant("a1", [pull("p1")])],
			{ p1: pullResult("running") },
			true,
		);
		expect(kinds(running)).toEqual(["user", "activity"]);
		const alreadyPushed = deriveRows(
			[user("u1"), assistant("a1", [pull("p1")]), pushed("run"), assistant("a2", [text("ok")])],
			{ p1: pullResult("completed") },
			false,
		);
		expect(kinds(alreadyPushed)).toEqual([
			"user",
			"activity",
			"subagentCompletion",
			"markdown",
			"divider",
		]);
		expect(alreadyPushed[2]?.id).toBe("pushed");
	});

	test("a finished command read through background_command output renders as its result row", () => {
		const read = (id: string): Block => ({
			type: "toolCall",
			id,
			name: "background_command",
			arguments: { action: "output", id: "cmd-1" },
		});
		const snapshot = (finished: boolean) => ({
			id: "cmd-1",
			sessionId: "s",
			command: "bun test",
			name: "tests",
			status: finished ? "error" : "running",
			startedAt: 0,
			...(finished
				? { finishedAt: 9, exitCode: 1, errorMessage: "Command exited with code 1" }
				: {}),
		});
		const result = (finished: boolean): ToolResultState => ({
			status: "done",
			raw: {
				content: [{ type: "text", text: "out" }],
				details: {
					snapshot: snapshot(finished),
					output: { text: `${"x\n".repeat(60)}FAIL`, truncated: false },
				},
			},
		});
		const rows = deriveRows(
			[user("u1"), assistant("a1", [read("r1"), read("r2")])],
			{ r1: result(false), r2: result(true) },
			false,
		);
		expect(kinds(rows)).toEqual(["user", "activity", "backgroundCommandCompletion", "divider"]);
		const row = rows[2];
		if (row?.kind !== "backgroundCommandCompletion") throw new Error("expected a command row");
		expect(row.details).toMatchObject({
			id: "cmd-1",
			status: "error",
			exitCode: 1,
			delivery: "run",
		});
		expect(row.details.output.text.endsWith("FAIL")).toBe(true);
		expect(row.details.output.text.split("\n").length).toBeLessThanOrEqual(40);
		expect(row.details.output.truncated).toBe(true);
	});
});

const withOutput = (turn: ChatTurn, output: number): ChatTurn =>
	turn.kind === "assistant"
		? ({ ...turn, message: { ...turn.message, usage: { output } } } as unknown as ChatTurn)
		: turn;

const failed = (id: string): ChatTurn =>
	({ kind: "error", id, text: "boom", failure: "error" }) as ChatTurn;

describe("liveRun", () => {
	const start = (
		turns: ChatTurn[],
		runStartedAt: number | null = null,
		idleTurnCount: number | null = null,
	) => liveRun(turns, runStartedAt, idleTurnCount).startedAt;

	test("the round starts at its opener's timestamp (the send time)", () => {
		expect(start([user("u1", 5_000)], 4_000)).toBe(5_000);
	});

	test("the latest opener wins, so a follow-up sent mid-run restarts the clock", () => {
		const turns = [user("u1", 1_000), assistant("a1", [text("working")]), user("u2", 9_000)];
		expect(start(turns)).toBe(9_000);
	});

	test("tool calls and phase changes inside the round do not move the start", () => {
		const turns = [
			user("u1", 1_000),
			assistant("a1", [think("hmm")]),
			assistant("a2", [tc("t1", "read")]),
			assistant("a3", [text("draft")]),
		];
		expect(start(turns)).toBe(1_000);
	});

	test("an opener without a timestamp shows no start, never an older round's, as its divider does", () => {
		const turns = [
			user("u1", 1_000),
			assistant("a1", [text("first")]),
			done("s1", 2_000),
			user("u2", Number.NaN),
			assistant("a2", [text("second")]),
		];
		expect(start(turns, 8_000)).toBeNull();
		expect(turnDivider([...turns, done("s2", 9_000)], 5)?.elapsedMs).toBeNull();
	});

	test("the live start is the start the round's divider times from", () => {
		const turns = [
			user("u1", 1_000),
			assistant("a1", [text("first")]),
			done("s1", 2_000),
			user("u2", 4_000),
			assistant("a2", [tc("t1", "read")]),
		];
		expect(start(turns, 4_200)).toBe(4_000);
		expect(turnDivider([...turns, done("s2", 9_000)], 5)?.elapsedMs).toBe(9_000 - 4_000);
	});

	test("a run with no opener of its own (a TODO nudge, a late question answer) starts when the run did, not at the closed round's prompt", () => {
		const settled = [user("u1", 1_000), assistant("a1", [text("done")]), done("s1", 2_000)];
		expect(start(settled, 7_200_000)).toBe(7_200_000);
		expect(start([...settled, assistant("a2", [tc("t1", "todo")])], 7_200_000)).toBe(7_200_000);
		const afterFailure = [user("u1", 1_000), assistant("a1", [text("x")]), failed("e1")];
		expect(start(afterFailure, 5_000)).toBe(5_000);
		expect(start([], 3_000)).toBe(3_000);
		expect(start(settled, null)).toBeNull();
	});

	test("a hydrated transcript has no success closers, so the idle boundary decides what belongs to the run", () => {
		const hydrated = [user("u1", 1_000), withOutput(assistant("a1", [text("old")]), 900)];
		const nudged = [...hydrated, withOutput(assistant("a2", [tc("t1", "todo")]), 300)];
		expect(liveRun(hydrated, 7_200_000, 2)).toEqual({
			startIndex: 2,
			startedAt: 7_200_000,
			outputTokens: 0,
		});
		expect(liveRun(nudged, 7_200_000, 2)).toEqual({
			startIndex: 2,
			startedAt: 7_200_000,
			outputTokens: 300,
		});
		const sent = [
			...hydrated,
			user("u2", 7_100_000),
			withOutput(assistant("a3", [text("new")]), 40),
		];
		expect(liveRun(sent, 7_100_200, 2)).toEqual({
			startIndex: 2,
			startedAt: 7_100_000,
			outputTokens: 40,
		});
	});

	test("a request error inside the run is not a round closer", () => {
		const turns = [
			user("u1", 1_000),
			assistant("a1", [text("working")]),
			{ kind: "error", id: "e1", text: "steer failed" } as ChatTurn,
		];
		expect(start(turns, 1_300)).toBe(1_000);
	});

	test("output tokens add up the live run's replies only", () => {
		const turns = [
			user("u1", 1_000),
			withOutput(assistant("a1", [text("old")]), 900),
			done("s1", 2_000),
			user("u2", 3_000),
			withOutput(assistant("a2", [tc("t1", "read")]), 1_200),
			withOutput(assistant("a3", [text("draft")]), 2_000),
		];
		expect(liveRun(turns, 3_100, 3)).toEqual({
			startIndex: 3,
			startedAt: 3_000,
			outputTokens: 3_200,
		});
		const nudged = [...turns.slice(0, 3), withOutput(assistant("a4", [text("todo")]), 450)];
		expect(liveRun(nudged, 9_000, 3)).toEqual({
			startIndex: 3,
			startedAt: 9_000,
			outputTokens: 450,
		});
		expect(liveRun(nudged, 9_000, null)).toEqual({
			startIndex: 3,
			startedAt: 9_000,
			outputTokens: 450,
		});
	});

	test("a reply still streaming adds nothing, so a provider's placeholder output count never shows", () => {
		const turns = [
			user("u1", 1_000),
			withOutput(assistant("a1", [tc("t1", "read")]), 1_200),
			withOutput(assistant("a2", [text("dra")], { streaming: true }), 1),
		];
		expect(liveRun(turns, 1_100, null).outputTokens).toBe(1_200);
		expect(liveRun([user("u1", 1_000), turns[2] as ChatTurn], 1_100, null).outputTokens).toBe(0);
	});
});
