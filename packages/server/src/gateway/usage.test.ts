import { expect, test } from "bun:test";
import { UsageMeter } from "./usage";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function meter(contentType: string, chunks: readonly string[]) {
	const usage = new UsageMeter(contentType);
	for (const chunk of chunks) usage.feed(bytes(chunk));
	return usage.finish();
}

test("Anthropic's stream: message_start counts, then message_delta's cumulative output, across split chunks", () => {
	const stream =
		'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_creation_input_tokens":5,"cache_read_input_tokens":2,"output_tokens":1}}}\n\n' +
		'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":40}}\n\n';
	const middle = Math.floor(stream.length / 2);
	expect(meter("text/event-stream", [stream.slice(0, middle), stream.slice(middle)])).toEqual({
		inputTokens: 12,
		outputTokens: 40,
		cacheReadTokens: 2,
		cacheWriteTokens: 5,
	});
});

test("OpenAI's streams: the Chat Completions usage chunk and Responses' completed event", () => {
	expect(
		meter("text/event-stream; charset=utf-8", [
			'data: {"choices":[{"delta":{"content":"x"}}]}\n\n',
			'data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":8}}}\n\n',
			"data: [DONE]\n\n",
		]),
	).toEqual({ inputTokens: 30, outputTokens: 9, cacheReadTokens: 8, cacheWriteTokens: 0 });
	expect(
		meter("text/event-stream", [
			'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":7,"output_tokens":3,"input_tokens_details":{"cached_tokens":1}}}}',
		]),
	).toEqual({ inputTokens: 7, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 0 });
});

test("a JSON body's usage, and nothing for a body that reports none", () => {
	expect(meter("application/json", ['{"usage":{"input_tokens":4,', '"output_tokens":2}}'])).toEqual(
		{ inputTokens: 4, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
	);
	expect(meter("application/json", ['{"error":{"type":"overloaded"}}'])).toBeNull();
	expect(meter("text/event-stream", ["data: not json\n\n"])).toBeNull();
});
