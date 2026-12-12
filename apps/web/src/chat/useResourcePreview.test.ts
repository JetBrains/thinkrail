import { expect, test } from "bun:test";
import type { TranscriptMessage } from "@thinkrail/contracts";
import { subagentGlimpse } from "./useResourcePreview";

const assistant = (content: unknown[], timestamp: number) =>
	({
		role: "assistant",
		content,
		timestamp,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse",
	}) as unknown as TranscriptMessage;

test("a subagent glimpse is its latest tool call with the first string argument and its latest assistant text", () => {
	const messages: TranscriptMessage[] = [
		{ role: "user", content: [{ type: "text", text: "Implement the island" }], timestamp: 1 },
		assistant([{ type: "text", text: "Reading the composer first." }], 2),
		assistant(
			[
				{ type: "toolCall", id: "a", name: "read", arguments: { path: "Composer.tsx" } },
				{
					type: "toolCall",
					id: "b",
					name: "edit",
					arguments: { limit: 3, path: "IslandBubbles.tsx\nmore" },
				},
			],
			3,
		),
	];
	expect(subagentGlimpse(messages)).toEqual({
		now: "edit · IslandBubbles.tsx",
		message: "Reading the composer first.",
	});
	expect(
		subagentGlimpse([assistant([{ type: "toolCall", id: "c", name: "list", arguments: {} }], 1)]),
	).toEqual({ now: "list", message: null });
	expect(subagentGlimpse([])).toEqual({ now: null, message: null });
});
