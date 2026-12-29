import { describe, expect, test } from "bun:test";
import { TODO_NUDGE_PREFIX } from "@thinkrail/contracts";
import { extractSession, locateEntry } from "./extract";

const line = (obj: unknown) => JSON.stringify(obj);

const message = (
	id: string,
	parentId: string | null,
	role: string,
	content: unknown,
	timestamp: number,
	extra: object = {},
) => line({ type: "message", id, parentId, message: { role, content, timestamp, ...extra } });

const header = (cwd = "/tmp/x") =>
	line({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd });

const entriesOf = (jsonl: string) => {
	const session = extractSession(jsonl);
	expect(session).not.toBeNull();
	return session?.entries.map(({ entryId: _, ...entry }) => entry);
};

describe("extractSession", () => {
	test("extracts user + assistant text with getMessages-aligned messageIndex", () => {
		const jsonl = [
			header(),
			line({ type: "session_info", id: "a", parentId: null, name: "My chat" }),
			message("b", "a", "user", "fix the flaky test", 100),
			message(
				"c",
				"b",
				"assistant",
				[
					{ type: "thinking", thinking: "hmm" },
					{ type: "text", text: "It fails because of the debounce." },
					{ type: "toolCall", id: "t1", name: "bash", arguments: {} },
				],
				200,
			),
			message("d", "c", "toolResult", [], 300, { toolCallId: "t1" }),
			line({
				type: "custom_message",
				id: "e",
				parentId: "d",
				customType: "x",
				content: "ignored",
				timestamp: "2026-01-01T00:00:00.000Z",
				display: false,
			}),
			message("f", "e", "user", [{ type: "text", text: "try again" }], 500),
			"not json at all",
		].join("\n");
		expect(extractSession(jsonl)?.entries.map((entry) => entry.entryId)).toEqual(["b", "c", "f"]);
		expect(entriesOf(jsonl)).toEqual([
			{ text: "fix the flaky test", role: "user", timestamp: 100, messageIndex: 0 },
			{
				text: "It fails because of the debounce.",
				role: "assistant",
				timestamp: 200,
				messageIndex: 1,
			},
			{ text: "try again", role: "user", timestamp: 500, messageIndex: 4 },
		]);
	});

	test("carries the header's identity and the latest session_info name (a clear wins too)", () => {
		const jsonl = [
			line({
				type: "session",
				version: 3,
				id: "sess-42",
				timestamp: "2026-01-01T00:00:00.000Z",
				cwd: "/repo/a",
			}),
			line({ type: "session_info", id: "i0", parentId: null, name: "First name" }),
			line({ type: "session_info", id: "i1", parentId: "i0", name: "Renamed chat" }),
			message("m0", "i1", "user", "hello", 100),
		].join("\n");
		expect(extractSession(jsonl)).toMatchObject({
			id: "sess-42",
			cwd: "/repo/a",
			title: "Renamed chat",
		});

		const cleared = [
			line({
				type: "session",
				version: 3,
				id: "sess-43",
				timestamp: "2026-01-01T00:00:00.000Z",
				cwd: "/repo/a",
			}),
			line({ type: "session_info", id: "i0", parentId: null, name: "Named" }),
			line({ type: "session_info", id: "i1", parentId: "i0", name: "" }),
		].join("\n");
		expect(extractSession(cleared)?.title).toBeUndefined();
	});

	test("strips terminal escapes from the latest session name without the write cap", () => {
		const named = [
			header(),
			line({ type: "session_info", id: "i0", parentId: null, name: "\u001b[31mred\u001b[0m name" }),
		].join("\n");
		expect(extractSession(named)?.title).toBe("red name");

		const visible = "x".repeat(100);
		const raw = `\u001b[31m${visible}\u001b[0m`;
		const long = [
			header(),
			line({ type: "session_info", id: "i0", parentId: null, name: raw }),
		].join("\n");
		expect(raw.length).toBeGreaterThan(80);
		expect(extractSession(long)?.title).toBe(visible);

		const onlyEscapes = [
			header(),
			line({ type: "session_info", id: "i0", parentId: null, name: "Named" }),
			line({ type: "session_info", id: "i1", parentId: "i0", name: "\u001b[31m\u001b[0m" }),
		].join("\n");
		expect(extractSession(onlyEscapes)?.title).toBeUndefined();
	});

	test("rejects a file whose first parseable entry is not a session header (pi's own rule)", () => {
		expect(
			extractSession(
				line({ type: "message", id: "a", message: { role: "user", content: "x", timestamp: 1 } }),
			),
		).toBeNull();
		expect(
			extractSession(line({ type: "session", version: 3, timestamp: "2026-01-01T00:00:00.000Z" })),
		).toBeNull();
		const afterGarbage = ["not json at all", header()].join("\n");
		expect(extractSession(afterGarbage)).toMatchObject({ id: "s1", cwd: "/tmp/x" });
	});

	test("preserves full text — a prompt far beyond 4k chars is never truncated — and skips empty text", () => {
		const big = `${"x".repeat(10_000)} needle-at-the-end`;
		const jsonl = [
			header(),
			message("a", null, "user", big, 1),
			message("b", "a", "assistant", [{ type: "text", text: "   " }], 2),
		].join("\n");
		const entries = entriesOf(jsonl);
		expect(entries).toHaveLength(1);
		expect(entries?.[0]?.text).toBe(big);
	});

	test("a message entry with role='custom' is counted (renderable) but never extracted", () => {
		const jsonl = [
			header(),
			message("a", null, "user", "real user msg", 100),
			message("b", "a", "custom", "should not appear", 200),
			line({
				type: "custom_message",
				id: "c",
				parentId: "b",
				customType: "x",
				content: "custom via type",
				timestamp: "2026-01-01T00:00:00.000Z",
				display: false,
			}),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "real user msg", role: "user", timestamp: 100, messageIndex: 0 },
		]);
	});

	test("a mid-file garbage line doesn't disturb messageIndex continuity", () => {
		const jsonl = [
			header(),
			message("a", null, "user", "first", 100),
			"not json at all, sitting mid-file",
			message("c", "a", "assistant", "second", 200),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "first", role: "user", timestamp: 100, messageIndex: 0 },
			{ text: "second", role: "assistant", timestamp: 200, messageIndex: 1 },
		]);
	});

	test("indexes only the active branch — abandoned-branch messages are neither indexed nor counted", () => {
		const jsonl = [
			header(),
			message("u0", null, "user", "first question", 100),
			message("a0", "u0", "assistant", [{ type: "text", text: "first answer" }], 200),
			message("u1x", "a0", "user", "abandoned edit", 300),
			message("a1x", "u1x", "assistant", [{ type: "text", text: "abandoned reply" }], 400),
			message("u1", "a0", "user", "real followup", 500),
			message("a1", "u1", "assistant", [{ type: "text", text: "real reply" }], 600),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "first question", role: "user", timestamp: 100, messageIndex: 0 },
			{ text: "first answer", role: "assistant", timestamp: 200, messageIndex: 1 },
			{ text: "real followup", role: "user", timestamp: 500, messageIndex: 2 },
			{ text: "real reply", role: "assistant", timestamp: 600, messageIndex: 3 },
		]);
	});

	test("keeps summarized turns for review; the compaction summary still isn't a hit", () => {
		const jsonl = [
			header(),
			message("u0", null, "user", "dropped question", 100),
			message("a0", "u0", "assistant", [{ type: "text", text: "dropped answer" }], 200),
			message("u1", "a0", "user", "kept question", 300),
			line({
				type: "compaction",
				id: "c0",
				parentId: "u1",
				firstKeptEntryId: "u1",
				summary: "earlier conversation summarized",
				tokensBefore: 1000,
				timestamp: "2026-01-01T00:00:01.000Z",
			}),
			message("a1", "c0", "assistant", [{ type: "text", text: "post-compaction answer" }], 400),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "dropped question", role: "user", timestamp: 100, messageIndex: 0 },
			{ text: "dropped answer", role: "assistant", timestamp: 200, messageIndex: 1 },
			{ text: "kept question", role: "user", timestamp: 300, messageIndex: 3 },
			{ text: "post-compaction answer", role: "assistant", timestamp: 400, messageIndex: 4 },
		]);
	});

	test("excludes the internal todo-nudge prompt but still consumes its index slot", () => {
		const jsonl = [
			header(),
			message("u0", null, "user", "real prompt", 100),
			message("n0", "u0", "user", `${TODO_NUDGE_PREFIX}A TODO was added to the list: "x".`, 200),
			message("u1", "n0", "user", "next prompt", 300),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "real prompt", role: "user", timestamp: 100, messageIndex: 0 },
			{ text: "next prompt", role: "user", timestamp: 300, messageIndex: 2 },
		]);
	});

	test("excludes a superseded auto-retry attempt but still consumes its index slot", () => {
		const jsonl = [
			header(),
			message("u0", null, "user", "what is 2+2", 100),
			message("a0", "u0", "assistant", [{ type: "text", text: "unique failed partial" }], 200, {
				stopReason: "error",
				errorMessage: "fetch failed",
			}),
			message("a1", "a0", "assistant", [{ type: "text", text: "the answer is 4" }], 300, {
				stopReason: "stop",
			}),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "what is 2+2", role: "user", timestamp: 100, messageIndex: 0 },
			{ text: "the answer is 4", role: "assistant", timestamp: 300, messageIndex: 2 },
		]);
	});

	test("a terminal failed attempt (no retry after it) stays searchable", () => {
		const jsonl = [
			header(),
			message("a0", null, "assistant", [{ type: "text", text: "terminal failure partial" }], 100, {
				stopReason: "error",
				errorMessage: "retries exhausted",
			}),
			message("u0", "a0", "user", "try again", 200),
		].join("\n");
		expect(entriesOf(jsonl)).toEqual([
			{ text: "terminal failure partial", role: "assistant", timestamp: 100, messageIndex: 0 },
			{ text: "try again", role: "user", timestamp: 200, messageIndex: 1 },
		]);
	});
});

describe("locateEntry", () => {
	const jsonl = [
		header(),
		message("u1", null, "user", "fix the flaky test", 100),
		message(
			"a1",
			"u1",
			"assistant",
			[
				{ type: "text", text: "Running it." },
				{ type: "toolCall", id: "t1", name: "bash", arguments: {} },
			],
			200,
		),
		message("r1", "a1", "toolResult", [], 300, { toolCallId: "t1" }),
		line({ type: "usage", id: "x1", parentId: "r1", kind: "warm", usage: {} }),
		message("off", "u1", "assistant", [{ type: "text", text: "Abandoned." }], 250),
		message("a2", "x1", "assistant", [{ type: "text", text: "Done." }], 400),
		message(
			"a3",
			"a2",
			"assistant",
			[
				{ type: "thinking", thinking: "Lint next." },
				{ type: "toolCall", id: "t2", name: "bash", arguments: {} },
				{ type: "toolCall", id: "t3", name: "read", arguments: {} },
			],
			500,
		),
	].join("\n");

	test("maps a shown entry to its display index and text", () => {
		expect(locateEntry(jsonl, "u1")).toEqual({
			messageIndex: 0,
			anchorText: "fix the flaky test",
			entryId: "u1",
			exact: true,
		});
		expect(locateEntry(jsonl, "a1")).toMatchObject({ messageIndex: 1, anchorText: "Running it." });
		expect(locateEntry(jsonl, "a2")).toMatchObject({ messageIndex: 3, exact: true });
		expect(locateEntry(jsonl, "a1")).not.toHaveProperty("toolCallId");
	});

	test("names the tool call of a message without text", () => {
		expect(locateEntry(jsonl, "a3")).toEqual({
			messageIndex: 4,
			anchorText: "",
			entryId: "a3",
			exact: true,
			toolCallId: "t2",
		});
		expect(locateEntry(jsonl, "r1")).toEqual({
			messageIndex: 2,
			anchorText: "",
			entryId: "r1",
			exact: true,
			toolCallId: "t1",
		});
	});

	test("falls back to the nearest shown ancestor, and to nothing for an unknown entry", () => {
		expect(locateEntry(jsonl, "x1")).toMatchObject({
			entryId: "r1",
			messageIndex: 2,
			exact: false,
			toolCallId: "t1",
		});
		expect(locateEntry(jsonl, "off")).toMatchObject({ entryId: "u1", exact: false });
		expect(locateEntry(jsonl, "missing")).toBeNull();
		expect(locateEntry("not a session", "u1")).toBeNull();
	});
});
