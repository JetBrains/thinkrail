import { isIP } from "node:net";
import { domainToASCII } from "node:url";

export const ALLOWED_HOSTS_ENV = "THINKRAIL_ALLOWED_HOSTS";
const REFUSAL_WARNING_INTERVAL_MS = 60_000;

const DEFAULT_ALLOWED_HOSTS = ["localhost", ".ts.net"];
const HOST_HEADER = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i;

export type RequestRefusalCode = "HOST_NAME_NOT_ALLOWED" | "HOST_FOREIGN_ORIGIN";

export type RequestRefusal =
	| { code: "HOST_NAME_NOT_ALLOWED"; hostname?: string }
	| { code: "HOST_FOREIGN_ORIGIN" };

export interface RequestGuardOptions {
	bindHost: string;
	allowedHosts: readonly string[];
}

/** `checkOrigin`: a socket upgrade or a state-changing `/access/*` request, which must come from its own origin. */
export type RequestGuard = (headers: Headers, checkOrigin: boolean) => RequestRefusal | null;

const REFUSAL_LOG: Record<RequestRefusalCode, string> = {
	HOST_NAME_NOT_ALLOWED: `refused a request for a host name outside ${ALLOWED_HOSTS_ENV}`,
	HOST_FOREIGN_ORIGIN: "refused a WebSocket upgrade or access request from another origin",
};

export class RequestRefusedError extends Error {
	readonly code: RequestRefusalCode;

	constructor(code: RequestRefusalCode) {
		super(REFUSAL_LOG[code]);
		this.name = "RequestRefusedError";
		this.code = code;
	}
}

export function allowedHostsFromEnv(
	env: Record<string, string | undefined> = process.env,
): string[] {
	return (env[ALLOWED_HOSTS_ENV] ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");
}

function normalizeName(name: string): string {
	const lower = name.toLowerCase();
	return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

function isIpLiteral(hostname: string): boolean {
	const bare =
		hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
	return isIP(bare) !== 0;
}

function hostnameOf(hostHeader: string): string | null {
	if (!HOST_HEADER.test(hostHeader)) return null;
	try {
		const hostname = normalizeName(new URL(`http://${hostHeader}`).hostname);
		return hostname === "" ? null : hostname;
	} catch {
		return null;
	}
}

function allowListName(entry: string): string {
	const listed = entry.trim().replace(/^\*\./, ".");
	if (isIpLiteral(listed)) return "";
	const suffix = listed.startsWith(".") ? "." : "";
	const name = normalizeName(domainToASCII(listed.slice(suffix.length).replace(/:\d+$/, "")));
	return name === "" || isIpLiteral(name) ? "" : `${suffix}${name}`;
}

function sameOrigin(origin: string, hostHeader: string | null): boolean {
	if (hostHeader === null) return false;
	try {
		const source = new URL(origin);
		if (source.protocol !== "http:" && source.protocol !== "https:") return false;
		return new URL(`${source.protocol}//${hostHeader}`).host === source.host;
	} catch {
		return false;
	}
}

export function createRequestGuard({ bindHost, allowedHosts }: RequestGuardOptions): RequestGuard {
	const exact = new Set<string>();
	const suffixes: string[] = [];
	for (const entry of [...DEFAULT_ALLOWED_HOSTS, bindHost, ...allowedHosts]) {
		const name = allowListName(entry);
		if (name === "") continue;
		if (name.startsWith(".")) suffixes.push(name);
		else exact.add(name);
	}
	const allows = (hostname: string): boolean =>
		isIpLiteral(hostname) ||
		exact.has(hostname) ||
		suffixes.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix));

	return (headers, checkOrigin) => {
		const host = headers.get("host");
		if (host !== null) {
			const hostname = hostnameOf(host);
			if (hostname === null) return { code: "HOST_NAME_NOT_ALLOWED" };
			if (!allows(hostname)) return { code: "HOST_NAME_NOT_ALLOWED", hostname };
		}
		const origin = checkOrigin ? headers.get("origin") : null;
		if (origin !== null && !sameOrigin(origin, host)) return { code: "HOST_FOREIGN_ORIGIN" };
		return null;
	};
}

function refusalText(refusal: RequestRefusal): string {
	if (refusal.code === "HOST_FOREIGN_ORIGIN") {
		return "ThinkRail refused this request: it was sent by another website.";
	}
	if (refusal.hostname === undefined) {
		return "ThinkRail refused this request: its Host header is not a valid host name.";
	}
	return `ThinkRail refused this request: "${refusal.hostname}" is not an allowed host name. To reach ThinkRail by this name, restart it with ${ALLOWED_HOSTS_ENV}=${refusal.hostname}.`;
}

export function refusalResponse(refusal: RequestRefusal): Response {
	return new Response(refusalText(refusal), {
		status: 403,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

export function throttledRefusalWarning(
	warn: (message: string, error: RequestRefusedError) => void,
	intervalMs: number = REFUSAL_WARNING_INTERVAL_MS,
	now: () => number = () => performance.now(),
): (code: RequestRefusalCode) => void {
	const lastWarned = new Map<RequestRefusalCode, number>();
	return (code) => {
		const at = now();
		const previous = lastWarned.get(code);
		if (previous !== undefined && at - previous < intervalMs) return;
		lastWarned.set(code, at);
		const error = new RequestRefusedError(code);
		warn(error.message, error);
	};
}
