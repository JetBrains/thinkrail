import { expect, spyOn, test } from "bun:test";
import type { TurnChangeSet } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	elapsedText,
	LiveActivity,
	nextElapsedTickMs,
	phaseLabel,
	RoundOutcomeFlash,
	roundOutcomeOf,
	streamStatus,
} from "./LiveActivity";
import { liveRoundToolCount, liveRunModel, turnDivider } from "./rows";
import { formatElapsed } from "./SessionStatsBar";
import type { ChatTurn } from "./types";

type Block =
	| { type: "text"; text: string }
	| { type: "thinking"; thinking: string }
	| { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

function assistant(id: string, content: Block[]): ChatTurn {
	return {
		kind: "assistant",
		id,
		streaming: true,
		message: { role: "assistant", content },
	} as unknown as ChatTurn;
}

const user: ChatTurn = {
	kind: "user",
	id: "u1",
	message: { role: "user", content: "hi", timestamp: 0 },
};

test("no in-flight assistant turn → working (the post-send gap)", () => {
	expect(streamStatus([user], null)).toEqual({ phase: "working" });
	expect(streamStatus([user], "a1")).toEqual({ phase: "working" });
});

test("an empty (content-less) in-flight turn is still just working", () => {
	expect(streamStatus([assistant("a1", [])], "a1")).toEqual({ phase: "working" });
});

test("thinking / writing come from the active turn's last block", () => {
	expect(streamStatus([assistant("a1", [{ type: "thinking", thinking: "hmm" }])], "a1")).toEqual({
		phase: "thinking",
	});
	expect(streamStatus([assistant("a1", [{ type: "text", text: "Here is" }])], "a1")).toEqual({
		phase: "writing",
	});
});

test("blank thinking/text hasn't really started → working (avoids a phantom label)", () => {
	expect(streamStatus([assistant("a1", [{ type: "thinking", thinking: "  " }])], "a1")).toEqual({
		phase: "working",
	});
	expect(streamStatus([assistant("a1", [{ type: "text", text: "" }])], "a1")).toEqual({
		phase: "working",
	});
});

test("a trailing tool call surfaces the tool name for the loader", () => {
	const turn = assistant("a1", [
		{ type: "thinking", thinking: "let me look" },
		{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
	]);
	expect(streamStatus([turn], "a1")).toEqual({ phase: "running-tool", toolName: "bash" });
});

test("after message_end (no current id) the phase falls back to the round's trailing assistant turn", () => {
	const turn = assistant("a1", [
		{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
	]);
	expect(streamStatus([turn], null)).toEqual({ phase: "running-tool", toolName: "bash" });
	expect(streamStatus([turn, user], null)).toEqual({ phase: "working" });
	const userRun: ChatTurn = {
		kind: "userAgentRun",
		id: "r1",
		details: { childSessionId: "c1", roleName: "scout", task: "Look." },
		timestamp: 1,
		pending: true,
	};
	expect(streamStatus([turn, userRun], null)).toEqual({ phase: "running-tool", toolName: "bash" });
});

test("status tracks the turn named by currentAssistantId, not merely the last turn", () => {
	const turns = [
		assistant("a1", [{ type: "toolCall", id: "t1", name: "read", arguments: {} }]),
		assistant("a2", [{ type: "text", text: "answering" }]),
	];
	expect(streamStatus(turns, "a2")).toEqual({ phase: "writing" });
});

test("a trailing running compaction outranks assistant fallbacks — the footer names the beat", () => {
	const turns: ChatTurn[] = [
		assistant("a1", [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }]),
		{ kind: "compaction", id: "c1", status: "running" },
	];
	expect(streamStatus(turns, null)).toEqual({ phase: "compacting" });
	const settled: ChatTurn[] = [
		assistant("a1", [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }]),
		{ kind: "compaction", id: "c1", status: "done" },
	];
	expect(streamStatus(settled, null)).toEqual({ phase: "working" });
});

test("an extension notice does not hide a running compaction, a retry or a tool call", () => {
	const notice: ChatTurn = { kind: "system", id: "n1", text: "Heads up", label: "ext" };
	const retry: ChatTurn = {
		kind: "retry",
		id: "r1",
		source: "turn",
		attempt: 2,
		maxAttempts: 3,
		delayMs: 4000,
	};
	const call = assistant("a1", [{ type: "toolCall", id: "t1", name: "bash", arguments: {} }]);
	const phase = (turn: ChatTurn) => streamStatus([turn, notice], null).phase;
	expect(phase({ kind: "compaction", id: "c1", status: "running" })).toBe("compacting");
	expect(phase(retry)).toBe("retrying");
	expect(phase(call)).toBe("running-tool");
});

test("a trailing retry, an awaited answer and a subagent call each name their own beat", () => {
	const retry: ChatTurn = {
		kind: "retry",
		id: "r1",
		source: "turn",
		attempt: 2,
		maxAttempts: 3,
		delayMs: 4000,
	};
	expect(streamStatus([user, retry], null)).toEqual({
		phase: "retrying",
		retry: { source: "turn", attempt: 2, maxAttempts: 3 },
	});
	expect(streamStatus([user, retry], null, true)).toEqual({ phase: "awaiting" });
	const delegating = assistant("a1", [
		{ type: "toolCall", id: "t1", name: "Agent", arguments: { task: "scout" } },
	]);
	expect(streamStatus([delegating], "a1")).toEqual({ phase: "waiting-subagents" });
});

test("only a foreground subagent call still running waits for subagents", () => {
	const call = (args: Record<string, unknown>) =>
		assistant("a1", [{ type: "toolCall", id: "t1", name: "Agent", arguments: args }]);
	expect(streamStatus([call({ task: "scout" })], "a1")).toEqual({ phase: "waiting-subagents" });
	expect(streamStatus([call({ task: "scout", run_in_background: true })], "a1")).toEqual({
		phase: "running-tool",
		toolName: "Agent",
	});
	const settled = { t1: { status: "done" as const, raw: {} } };
	expect(streamStatus([call({ task: "scout" })], "a1", false, settled)).toEqual({
		phase: "working",
	});
	expect(
		streamStatus([call({ task: "scout", run_in_background: true })], "a1", false, settled),
	).toEqual({ phase: "working" });
});

test("the live run names the model and effort its latest response used", () => {
	const reply = {
		kind: "assistant",
		id: "a1",
		streaming: true,
		message: {
			role: "assistant",
			content: [{ type: "text", text: "on it" }],
			provider: "anthropic",
			model: "claude-a",
			thinkingLevel: "high",
		},
	} as unknown as ChatTurn;
	expect(liveRunModel([user, reply], null)).toEqual({ model: "anthropic/claude-a", level: "high" });
	expect(liveRunModel([user], null)).toBeNull();
});

test("the live round counts its own tool calls, not the previous round's", () => {
	const previous = assistant("a0", [{ type: "toolCall", id: "t0", name: "read", arguments: {} }]);
	const current = assistant("a1", [
		{ type: "toolCall", id: "t1", name: "read", arguments: {} },
		{ type: "text", text: "and" },
		{ type: "toolCall", id: "t2", name: "bash", arguments: {} },
	]);
	expect(liveRoundToolCount([previous, user, current], null)).toBe(2);
});

test("a run with no opener of its own counts from where the elapsed timer starts it, not the closed round's prompt", () => {
	const previous = assistant("a0", [{ type: "toolCall", id: "t0", name: "read", arguments: {} }]);
	const closed: ChatTurn[] = [user, previous, { kind: "system", id: "s0", endedAt: 2_000 }];
	const nudged = assistant("a1", [{ type: "toolCall", id: "t1", name: "todo", arguments: {} }]);
	expect(liveRoundToolCount(closed, 3)).toBe(0);
	expect(liveRoundToolCount([...closed, nudged], 3)).toBe(1);
	expect(liveRoundToolCount([...closed, nudged], null)).toBe(1);
	const hydrated = [user, previous];
	expect(liveRoundToolCount(hydrated, 2)).toBe(0);
	expect(liveRoundToolCount([...hydrated, nudged], 2)).toBe(1);
});

test("phaseLabel names every phase (and falls back to a generic tool label)", () => {
	const t = currentTranslator();
	expect(phaseLabel(t, { phase: "working" })).toBe("Working…");
	expect(phaseLabel(t, { phase: "thinking" })).toBe("Thinking…");
	expect(phaseLabel(t, { phase: "writing" })).toBe("Writing…");
	expect(phaseLabel(t, { phase: "running-tool", toolName: "bash" })).toBe("Running bash…");
	expect(phaseLabel(t, { phase: "running-tool" })).toBe("Running tool…");
	expect(phaseLabel(t, { phase: "compacting" })).toBe("Compacting context…");
	expect(
		phaseLabel(t, {
			phase: "retrying",
			retry: { source: "turn", attempt: 2, maxAttempts: 3 },
		}),
	).toBe("Retrying (2/3)…");
	expect(phaseLabel(t, { phase: "awaiting" })).toBe("Waiting for your answer");
	expect(phaseLabel(t, { phase: "waiting-subagents" })).toBe("Waiting for subagents…");
});

const indicator = (status: Parameters<typeof LiveActivity>[0]["status"], labelled = true) =>
	renderToStaticMarkup(createElement(LiveActivity, { status, labelled }));
const brackets = (html: string) =>
	html.match(/<span data-testid="stream-elapsed" aria-hidden="true"[^>]*>(.*?)<\/span>/)?.[1] ??
	null;

test("the indicator puts the run's time in subtle brackets after the phase, hidden from assistive tech", () => {
	const now = spyOn(Date, "now").mockReturnValue(83_000);
	try {
		const html = indicator({ phase: "running-tool", toolName: "read", startedAt: 0 });
		expect(html).toContain("Running read…");
		expect(brackets(html)).toBe("(1m 23s)");
		expect(html).toMatch(/data-testid="stream-elapsed" aria-hidden="true"[^>]*tabular-nums/);
	} finally {
		now.mockRestore();
	}
});

test("no run start means no brackets (the phase label still renders)", () => {
	const html = indicator({ phase: "working" });
	expect(html).toContain("Working…");
	expect(html).not.toContain('data-testid="stream-elapsed"');
});

test("the time reads like the round's divider and appears from the first rounded second", () => {
	const t = currentTranslator();
	expect(elapsedText(t, null, 10_000)).toBeNull();
	expect(elapsedText(t, 10_000, 10_000)).toBeNull();
	expect(elapsedText(t, 10_000, 10_499)).toBeNull();
	expect(elapsedText(t, 10_000, 10_500)).toBe("1s");
	expect(elapsedText(t, 10_000, 9_000)).toBeNull();
	expect(elapsedText(t, 0, 83_000)).toBe(formatElapsed(t, 83_000));
	expect(elapsedText(t, 0, 3_725_000)).toBe("62m 5s");
});

test("each tick lands when the rounded second changes, so no second is skipped or shown twice", () => {
	expect(nextElapsedTickMs(0, 0)).toBe(500);
	expect(nextElapsedTickMs(0, 499)).toBe(1);
	expect(nextElapsedTickMs(0, 500)).toBe(1_000);
	expect(nextElapsedTickMs(0, 1_200)).toBe(300);
	expect(nextElapsedTickMs(5_000, 3_000)).toBe(500);
	const t = currentTranslator();
	let now = 0;
	const shown: string[] = [];
	for (let tick = 0; tick < 5; tick += 1) {
		now += nextElapsedTickMs(0, now);
		shown.push(elapsedText(t, 0, now) ?? "");
	}
	expect(shown).toEqual(["1s", "2s", "3s", "4s", "5s"]);
	expect(now).toBe(4_500);
});

test("the island's compact form keeps the phase for assistive tech and drops the brackets", () => {
	const now = spyOn(Date, "now").mockReturnValue(42_000);
	try {
		const html = indicator({ phase: "running-tool", toolName: "bash", startedAt: 0 }, false);
		expect(html).toMatch(/class="sr-only">Running bash…</);
		expect(brackets(html)).toBe("42s");
	} finally {
		now.mockRestore();
	}
});

test("a settled round flashes its outcome, time and changed files", () => {
	const flash = (outcome: "done" | "stopped" | "error", changedFiles: number | null) =>
		renderToStaticMarkup(
			createElement(RoundOutcomeFlash, { outcome, elapsedMs: 6_000, changedFiles }),
		);
	expect(flash("done", 1)).toContain("Done in 6s · 1 file changed");
	expect(flash("done", 0)).toContain("Done in 6s<");
	expect(flash("done", null)).toContain("Done in 6s<");
	expect(flash("stopped", 0)).toContain("Stopped after 6s");
	expect(flash("error", 0)).toMatch(/data-outcome="error"[^>]*text-feedback-error/);
});

test("the flash counts the files the divider's receipt reports, and none while the receipt is pending", () => {
	const turns: ChatTurn[] = [
		{ kind: "user", id: "u1", message: { role: "user", content: "fix it", timestamp: 10_000 } },
		assistant("a1", [
			{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "a.ts" } },
			{ type: "toolCall", id: "t2", name: "bash", arguments: { command: "bun run fmt" } },
		]),
		assistant("a2", [{ type: "text", text: "Done." }]),
		{ kind: "system", id: "s1", endedAt: 16_000 },
	];
	const receipt: TurnChangeSet = {
		id: "r1",
		workspaceId: "ws",
		sessionId: "s",
		startedAt: 10_200,
		settledAt: 16_000,
		baseTree: "a".repeat(40),
		headTree: "b".repeat(40),
		changes: ["a.ts", "b.ts"].map((path) => ({ path, status: "modified" as const })),
	};
	const pending = turnDivider(turns, 3);
	expect(pending?.changedFiles).toEqual(["a.ts"]);
	expect(roundOutcomeOf(pending)).toEqual({
		outcome: "done",
		elapsedMs: 6_000,
		changedFiles: null,
	});
	const settled = turnDivider(turns, 3, () => false, [receipt]);
	expect(roundOutcomeOf(settled)?.changedFiles).toBe(settled?.changedFiles.length ?? -1);
	expect(roundOutcomeOf(settled)?.changedFiles).toBe(2);
});

test("a run with no visible opener times its outcome on the browser clock and matches only its own receipt", () => {
	const reply = (id: string, timestamp: number | undefined) =>
		({
			kind: "assistant",
			id,
			streaming: false,
			message: { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp },
		}) as unknown as ChatTurn;
	const turns: ChatTurn[] = [
		{ kind: "user", id: "u1", message: { role: "user", content: "go", timestamp: 0 } },
		reply("a1", 1_000),
		{ kind: "system", id: "s1", endedAt: 2_000 },
		reply("a2", 590_500),
		{ kind: "error", id: "e2", text: "boom", failure: { kind: "provider" } } as unknown as ChatTurn,
	];
	const receipt = (id: string, startedAt: number, path: string): TurnChangeSet => ({
		id,
		workspaceId: "ws",
		sessionId: "s",
		startedAt,
		settledAt: startedAt + 500,
		baseTree: "a".repeat(40),
		headTree: "b".repeat(40),
		changes: [{ path, status: "modified" }],
	});
	const receipts = [receipt("r0", 0, "old.ts"), receipt("r1", 589_990, "new.ts")];
	const divider = (
		list: ChatTurn[],
		run: { from: number; startedAt: number | null; settledAt: number },
	) => turnDivider(list, 4, undefined, receipts, undefined, undefined, undefined, undefined, run);
	const own = divider(turns, { from: 3, startedAt: 600_000, settledAt: 601_000 });
	expect(roundOutcomeOf(own)).toMatchObject({
		outcome: "error",
		elapsedMs: 1_000,
		changedFiles: 1,
	});
	expect(own?.changedFiles).toEqual(["new.ts"]);
	const unanchored = divider(
		[turns[0], reply("a1", undefined), turns[2], turns[3], turns[4]] as ChatTurn[],
		{ from: 3, startedAt: 600_000, settledAt: 601_000 },
	);
	expect(roundOutcomeOf(unanchored)).toMatchObject({ elapsedMs: 1_000, changedFiles: null });
	const appended = {
		kind: "backgroundCommandCompletion",
		id: "c1",
		details: { delivery: "appended" },
		timestamp: 2_100,
	} as unknown as ChatTurn;
	const pastCompletion = turnDivider(
		[turns[0], turns[1], turns[2], appended, turns[3], turns[4]] as ChatTurn[],
		5,
		undefined,
		receipts,
		undefined,
		undefined,
		undefined,
		undefined,
		{ from: 4, startedAt: 600_000, settledAt: 601_000 },
	);
	expect(pastCompletion?.changedFiles).toEqual(["new.ts"]);
	expect(
		roundOutcomeOf(
			turnDivider(turns, 2, undefined, receipts, undefined, undefined, undefined, undefined, {
				from: 0,
				startedAt: 0,
				settledAt: 2_000,
			}),
		)?.elapsedMs,
	).toBe(2_000);
});
