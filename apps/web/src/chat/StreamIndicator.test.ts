import { expect, spyOn, test } from "bun:test";
import { currentTranslator } from "@thinkrail/locales/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatElapsed } from "./SessionStatsBar";
import {
	elapsedText,
	nextElapsedTickMs,
	phaseLabel,
	StreamIndicator,
	StreamStatusSlot,
	streamStatus,
} from "./StreamIndicator";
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

test("the status slot keeps one fixed shell while idle content stays inaccessible", () => {
	const idle = renderToStaticMarkup(createElement(StreamStatusSlot, { status: null }));
	const active = renderToStaticMarkup(
		createElement(StreamStatusSlot, { status: { phase: "working" } }),
	);

	expect(idle).toContain('data-testid="chat-status-slot"');
	expect(idle).toContain('data-active="false"');
	expect(idle).toContain('aria-hidden="true"');
	expect(idle).not.toContain('data-testid="stream-indicator"');
	expect(active).toContain('data-active="true"');
	expect(active).toContain('data-testid="stream-indicator"');
});

test("phaseLabel names every phase (and falls back to a generic tool label)", () => {
	const t = currentTranslator();
	expect(phaseLabel(t, { phase: "working" })).toBe("Working…");
	expect(phaseLabel(t, { phase: "thinking" })).toBe("Thinking…");
	expect(phaseLabel(t, { phase: "writing" })).toBe("Writing…");
	expect(phaseLabel(t, { phase: "running-tool", toolName: "bash" })).toBe("Running bash…");
	expect(phaseLabel(t, { phase: "running-tool" })).toBe("Running tool…");
	expect(phaseLabel(t, { phase: "compacting" })).toBe("Compacting context…");
});

const indicator = (status: Parameters<typeof StreamIndicator>[0]["status"]) =>
	renderToStaticMarkup(createElement(StreamIndicator, { status }));
const meta = (html: string) =>
	html.match(/<span data-testid="stream-meta" aria-hidden="true"[^>]*>(.*?)<\/span>/)?.[1] ?? null;

test("the indicator puts the run's time and output tokens in brackets after the phase, hidden from assistive tech", () => {
	const now = spyOn(Date, "now").mockReturnValue(83_000);
	try {
		const html = indicator({
			phase: "running-tool",
			toolName: "read",
			startedAt: 0,
			outputTokens: 3_200,
		});
		expect(html).toContain("Running read…");
		expect(meta(html)).toBe("(1m 23s · ↓ 3.2k tokens)");
		expect(html).toMatch(/data-testid="stream-meta" aria-hidden="true"[^>]*tabular-nums/);
		expect(meta(indicator({ phase: "thinking", startedAt: 0 }))).toBe("(1m 23s)");
		expect(meta(indicator({ phase: "writing", outputTokens: 12 }))).toBe("(↓ 12 tokens)");
	} finally {
		now.mockRestore();
	}
});

test("no time and no tokens yet means no brackets (the phase label still renders)", () => {
	const html = indicator({ phase: "working", outputTokens: 0 });
	expect(html).toContain("Working…");
	expect(html).not.toContain('data-testid="stream-meta"');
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
