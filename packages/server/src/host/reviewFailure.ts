/**
 * Closed diagnostics for a review subagent that did not complete.
 *
 * The run's error text is free text from the provider or the delegation runtime, and a provider can
 * echo request content in it (a validation error that quotes a tool result, for example). That text
 * must not reach the worker's context, the `review.failed` payload or the support log (log/SPEC.md,
 * "Failure & privacy boundary"). So the host never forwards it: it reads a few bounded facts from it
 * and builds the message from fixed words only.
 *
 * Echoed content must not steer those facts either, so they are read only from where the provider
 * itself speaks, in this order of trust:
 *   1. the error type/code tokens of a JSON body (`error.type`, `error.code`, `error.status`);
 *   2. the HTTP status in the message's prefix (pi-ai: "<status> <body>", "<status>: <body>",
 *      "<label> (<status>): <body>");
 *   3. the opening words of the message, up to the first quote or bracket. With a status they can
 *      only name a context overflow on a 400/413/422; without one (network errors, timeouts, bare
 *      SDK messages) they can name any category.
 * A retry delay is read only for a rate limit or an overload: nowhere else is it the provider's.
 */

type Category =
	| "rate limited"
	| "provider overloaded"
	| "quota or billing limit"
	| "authentication failed"
	| "context window exceeded"
	| "request timed out"
	| "network error";

/** Machine-readable error types and codes, lowercased, as Anthropic, OpenAI, Google and local servers send them. */
const TOKEN_CATEGORY: Readonly<Record<string, Category>> = {
	rate_limit_error: "rate limited",
	rate_limit_exceeded: "rate limited",
	too_many_requests: "rate limited",
	resource_exhausted: "rate limited",
	overloaded_error: "provider overloaded",
	server_overloaded: "provider overloaded",
	unavailable: "provider overloaded",
	insufficient_quota: "quota or billing limit",
	quota_exceeded: "quota or billing limit",
	billing_error: "quota or billing limit",
	billing_not_active: "quota or billing limit",
	authentication_error: "authentication failed",
	invalid_api_key: "authentication failed",
	permission_error: "authentication failed",
	unauthenticated: "authentication failed",
	permission_denied: "authentication failed",
	context_length_exceeded: "context window exceeded",
	exceed_context_size_error: "context window exceeded",
	request_too_large: "context window exceeded",
	timeout_error: "request timed out",
	deadline_exceeded: "request timed out",
};

const STATUS_CATEGORY: Readonly<Record<number, Category>> = {
	401: "authentication failed",
	403: "authentication failed",
	408: "request timed out",
	413: "context window exceeded",
	429: "rate limited",
	503: "provider overloaded",
	529: "provider overloaded",
};

const CONTEXT_WINDOW =
	/\bcontext[ _](?:length|window|size)\b|\bprompt is too long\b|\bmaximum context\b/i;
const LEAD_CATEGORIES: ReadonlyArray<readonly [Category, RegExp]> = [
	["rate limited", /\brate[ _-]?limit|\btoo many requests\b/i],
	["provider overloaded", /\boverloaded\b/i],
	["quota or billing limit", /\binsufficient[ _]quota\b|\bquota exceeded\b|\bcredit balance\b/i],
	[
		"authentication failed",
		/\bunauthori[sz]ed\b|\binvalid[ _]api[ _]key\b|\bauthentication[ _]error\b|\bNo API key\b/i,
	],
	["context window exceeded", CONTEXT_WINDOW],
	["request timed out", /\btimed? ?out\b|\bETIMEDOUT\b/i],
	[
		"network error",
		/\bECONNRESET\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bfetch failed\b|\bConnection error\b/i,
	],
];

/** A status is trusted only in the message's prefix, never further in, where content can sit. */
const PREFIX_STATUS =
	/^\s*(?:(?:error:?\s*)?(?:http\s*)?([45]\d\d)\b:?|[^(){}[\]"'`\n]{1,60}\(([45]\d\d)\):)/i;
const RETRY_DELAY =
	/\b(?:retry|try again)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i;
const TOKEN = /^[\w.-]{1,64}$/;
const LEAD_END = /["`{[\n]/;
const LEAD_MAX = 120;

/**
 * A bounded description of why the run stopped, like "rate limited (HTTP 429), retry in 20s", or
 * `undefined` when nothing in the text is recognized. Every word of the result comes from this module;
 * only the status and the delay are numbers read from the input.
 */
export function reviewFailureDiagnostic(errorMessage: string | undefined): string | undefined {
	if (!errorMessage) return undefined;
	const prefix = PREFIX_STATUS.exec(errorMessage);
	const status = prefix ? Number(prefix[1] ?? prefix[2]) : undefined;
	const rest = prefix ? errorMessage.slice(prefix[0].length) : errorMessage;
	const body = jsonBody(rest);
	// The provider's own sentence: the body's message when there is a body, else the text itself.
	const words = body ? body.message : rest;
	const lead = words.slice(0, LEAD_MAX).split(LEAD_END, 1)[0] ?? "";

	const category =
		body?.tokens.map((t) => TOKEN_CATEGORY[t]).find((c) => c !== undefined) ??
		(status !== undefined ? STATUS_CATEGORY[status] : undefined) ??
		leadCategory(lead, status);
	if (category === undefined && status === undefined) return undefined;

	const parts = [category ?? "provider error"];
	if (status !== undefined) parts[0] += ` (HTTP ${status})`;
	if (category === "rate limited" || category === "provider overloaded") {
		const retry = retrySeconds(words);
		if (retry !== undefined) parts.push(`retry in ${retry}s`);
	}
	return parts.join(", ");
}

function leadCategory(lead: string, status: number | undefined): Category | undefined {
	if (status === undefined) return LEAD_CATEGORIES.find(([, pattern]) => pattern.test(lead))?.[0];
	// A status outranks words. Only a context overflow hides behind a generic validation status.
	if (status === 400 || status === 422) {
		return CONTEXT_WINDOW.test(lead) ? "context window exceeded" : undefined;
	}
	return undefined;
}

/** The error tokens and message of a JSON error body, or `undefined` when the text holds none. */
function jsonBody(text: string): { tokens: string[]; message: string } | undefined {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end < start) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return undefined; // Truncated or not JSON: the status alone speaks.
	}
	if (!isRecord(parsed)) return undefined;
	// Anthropic and Google nest the error ({error: {type, message}}); the openai SDK hands it over flat.
	const inner = isRecord(parsed.error) ? parsed.error : undefined;
	const tokens: string[] = [];
	for (const source of inner ? [inner, parsed] : [parsed]) {
		for (const key of ["type", "code", "status"] as const) {
			const value = source[key];
			if (typeof value === "string" && TOKEN.test(value)) tokens.push(value.toLowerCase());
		}
	}
	const message = [inner?.message, parsed.message, parsed.error].find((v) => typeof v === "string");
	return { tokens, message: typeof message === "string" ? message : "" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function retrySeconds(text: string): number | undefined {
	const m = RETRY_DELAY.exec(text);
	if (!m) return undefined;
	const value = Number(m[1]);
	const seconds = m[2]?.toLowerCase().startsWith("m") ? value / 1000 : value;
	if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) return undefined;
	return Math.ceil(seconds);
}
