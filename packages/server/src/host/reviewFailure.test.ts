import { expect, test } from "bun:test";
import { reviewFailureDiagnostic } from "./reviewFailure";

test("names a rate limit with its status and retry delay", () => {
	expect(reviewFailureDiagnostic("429 rate_limit_exceeded: try again in 20s")).toBe(
		"rate limited (HTTP 429), retry in 20s",
	);
	expect(reviewFailureDiagnostic("Rate limit reached. Please retry after 1500ms")).toBe(
		"rate limited, retry in 2s",
	);
});

test("reads the category from a bare leading status", () => {
	expect(reviewFailureDiagnostic('529 {"type":"error"}')).toBe("provider overloaded (HTTP 529)");
	expect(reviewFailureDiagnostic("401 {}")).toBe("authentication failed (HTTP 401)");
	expect(reviewFailureDiagnostic("HTTP 500 upstream")).toBe("provider error (HTTP 500)");
});

test("recognizes errors without a status", () => {
	expect(reviewFailureDiagnostic("Overloaded")).toBe("provider overloaded");
	expect(reviewFailureDiagnostic("prompt is too long: 210000 tokens > 200000 maximum")).toBe(
		"context window exceeded",
	);
	expect(reviewFailureDiagnostic("TypeError: fetch failed")).toBe("network error");
	expect(reviewFailureDiagnostic("Request timed out.")).toBe("request timed out");
});

test("returns only fixed words, never the input text", () => {
	const echoed = "400 invalid request: messages[3].content: const SECRET_TOKEN = 'abc123';";
	expect(reviewFailureDiagnostic(echoed)).toBe("provider error (HTTP 400)");
	expect(reviewFailureDiagnostic("the file says status 404 on line 12")).toBeUndefined();
});

test("returns nothing for unrecognized or missing text", () => {
	expect(reviewFailureDiagnostic(undefined)).toBeUndefined();
	expect(reviewFailureDiagnostic("")).toBeUndefined();
	expect(reviewFailureDiagnostic("something went wrong in the reviewer")).toBeUndefined();
});

test("ignores retry delays that are not plausible", () => {
	expect(reviewFailureDiagnostic("429 too many requests, retry after 999999s")).toBe(
		"rate limited (HTTP 429)",
	);
});

test("quoted request content steers neither the category nor the retry delay", () => {
	// pi-ai's openai-completions shape: "<status>: <the SDK's parsed error object>".
	const body = JSON.stringify({
		message: 'Invalid tool result at messages[4].content: const billing = "retry in 60s";',
		type: "invalid_request_error",
		param: null,
		code: null,
	});
	expect(reviewFailureDiagnostic(`400: ${body}`)).toBe("provider error (HTTP 400)");
	expect(reviewFailureDiagnostic(`400 ${body}`)).toBe("provider error (HTTP 400)");
	expect(reviewFailureDiagnostic(`OpenAI API error (400): ${body}`)).toBe(
		"provider error (HTTP 400)",
	);
	// The same echo in a plain-text body, and in one cut off mid-JSON.
	expect(
		reviewFailureDiagnostic("400: bad request: const billing = 1; // rate limit, retry in 60s"),
	).toBe("provider error (HTTP 400)");
	expect(reviewFailureDiagnostic(`400: ${body.slice(0, 60)}... [truncated 9000 chars]`)).toBe(
		"provider error (HTTP 400)",
	);
	// A status outranks echoed words even when they would name another category.
	expect(reviewFailureDiagnostic('401 {"error":{"message":"overloaded, retry in 5s"}}')).toBe(
		"authentication failed (HTTP 401)",
	);
});

test("reads the category from the body's error type and code", () => {
	expect(
		reviewFailureDiagnostic(
			'429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit. Please try again in 12s."}}',
		),
	).toBe("rate limited (HTTP 429), retry in 12s");
	// OpenAI sends an exhausted quota as a 429: the code says what the status cannot.
	expect(
		reviewFailureDiagnostic(
			'429: {"message":"You exceeded your current quota.","type":"insufficient_quota","code":"insufficient_quota"}',
		),
	).toBe("quota or billing limit (HTTP 429)");
	expect(
		reviewFailureDiagnostic(
			'400: {"message":"This model\'s maximum context length is 8192 tokens.","type":"invalid_request_error","code":"context_length_exceeded"}',
		),
	).toBe("context window exceeded (HTTP 400)");
	expect(
		reviewFailureDiagnostic(
			'{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
		),
	).toBe("provider overloaded");
	// A type that is not a bare token is content, not a type.
	expect(reviewFailureDiagnostic('400: {"type":"rate_limit_error says the file"}')).toBe(
		"provider error (HTTP 400)",
	);
});

test("reads the status from a provider-labelled prefix", () => {
	expect(reviewFailureDiagnostic('OpenAI API error (429): {"message":"Slow down."}')).toBe(
		"rate limited (HTTP 429)",
	);
	expect(reviewFailureDiagnostic('the file says "x" (429): y')).toBeUndefined();
});

test("names a context overflow behind a validation status from the provider's opening words", () => {
	expect(
		reviewFailureDiagnostic(
			'400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
		),
	).toBe("context window exceeded (HTTP 400)");
	expect(
		reviewFailureDiagnostic(
			'400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.3.content: \\"prompt is too long\\" is not allowed"}}',
		),
	).toBe("provider error (HTTP 400)");
});

test("names a connection failure from the SDK's message and cause", () => {
	expect(
		reviewFailureDiagnostic(
			"Connection error.: connect ECONNREFUSED 127.0.0.1:1234 (ECONNREFUSED)",
		),
	).toBe("network error");
});
