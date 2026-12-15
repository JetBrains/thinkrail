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
