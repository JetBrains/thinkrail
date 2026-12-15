/**
 * Closed diagnostics for a review subagent that did not complete.
 *
 * The run's error text is free text from the provider or the delegation runtime, and a provider can
 * echo request content in it (a validation error that quotes a tool result, for example). That text
 * must not reach the worker's context, the `review.failed` payload or the support log (log/SPEC.md,
 * "Failure & privacy boundary"). So the host never forwards it: it reads a few bounded facts from it
 * and builds the message from fixed words only.
 */

const CATEGORIES: ReadonlyArray<readonly [label: string, pattern: RegExp]> = [
	["rate limited", /\brate[ _-]?limit|too many requests/i],
	["provider overloaded", /\boverloaded\b/i],
	[
		"quota or billing limit",
		/\binsufficient[ _]quota\b|\bquota exceeded\b|\bbilling\b|\bcredit balance\b/i,
	],
	[
		"authentication failed",
		/\bunauthori[sz]ed\b|\binvalid[ _]api[ _]key\b|\bauthentication[ _]error\b/i,
	],
	[
		"context window exceeded",
		/\bcontext[ _](?:length|window)\b|\bprompt is too long\b|\bmaximum context\b/i,
	],
	["request timed out", /\btimed? ?out\b|\bETIMEDOUT\b/i],
	["network error", /\bECONNRESET\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bfetch failed\b/i],
];

const STATUS_CATEGORY: Readonly<Record<number, string>> = {
	401: "authentication failed",
	403: "authentication failed",
	408: "request timed out",
	413: "context window exceeded",
	429: "rate limited",
	503: "provider overloaded",
	529: "provider overloaded",
};

/** An HTTP status is trusted only where providers put it: at the start of the message. */
const LEADING_STATUS = /^\s*(?:error:?\s*)?(?:http\s*)?([45]\d\d)\b/i;
const RETRY_DELAY =
	/\b(?:retry|try again)\s+(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i;

/**
 * A bounded description of why the run stopped, like "rate limited (HTTP 429), retry in 20s", or
 * `undefined` when nothing in the text is recognized. Every word of the result comes from this module;
 * only the status and the delay are numbers read from the input.
 */
export function reviewFailureDiagnostic(errorMessage: string | undefined): string | undefined {
	if (!errorMessage) return undefined;
	const statusMatch = LEADING_STATUS.exec(errorMessage);
	const status = statusMatch ? Number(statusMatch[1]) : undefined;
	const category =
		CATEGORIES.find(([, pattern]) => pattern.test(errorMessage))?.[0] ??
		(status !== undefined ? STATUS_CATEGORY[status] : undefined);
	const retry = retrySeconds(errorMessage);
	if (category === undefined && status === undefined) return undefined;
	const parts = [category ?? "provider error"];
	if (status !== undefined) parts[0] += ` (HTTP ${status})`;
	if (retry !== undefined) parts.push(`retry in ${retry}s`);
	return parts.join(", ");
}

function retrySeconds(text: string): number | undefined {
	const m = RETRY_DELAY.exec(text);
	if (!m) return undefined;
	const value = Number(m[1]);
	const seconds = m[2]?.toLowerCase().startsWith("m") ? value / 1000 : value;
	if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) return undefined;
	return Math.ceil(seconds);
}
