import {
	OWNER_COOKIE,
	OWNER_TOKEN_PARAM,
	SESSION_COOKIE,
	SPEECH_SOCKET_ROUTE,
} from "@thinkrail/contracts";
import type { Principal } from "../access";
import { peopleState, principalFor } from "../people";

/** Browsers cap a cookie's lifetime at 400 days; the owner cookie lives that long unless rotated away. */
const OWNER_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
const SOCKET_ROUTES: ReadonlySet<string> = new Set(["/ws", SPEECH_SOCKET_ROUTE]);

export function cookieValue(req: Request, name: string): string | null {
	const header = req.headers.get("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const separator = part.indexOf("=");
		if (separator === -1 || part.slice(0, separator).trim() !== name) continue;
		const value = part.slice(separator + 1).trim();
		return value === "" ? null : value;
	}
	return null;
}

function bearerToken(req: Request): string | null {
	const header = req.headers.get("authorization");
	const match = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
	return match?.[1] ?? null;
}

const isHttps = (url: URL): boolean => url.protocol === "https:";

/** A `Set-Cookie` value the page's script never reads and no other site's request carries. */
export function credentialCookie(
	url: URL,
	name: string,
	value: string,
	maxAgeSeconds: number,
): string {
	return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${isHttps(url) ? "; Secure" : ""}`;
}

/** Who the request acts as: an owner token (query, cookie or bearer), else a device session, else nobody. */
export function requestPrincipal(req: Request, url: URL): Principal {
	return principalFor(peopleState(), {
		ownerTokens: [
			url.searchParams.get(OWNER_TOKEN_PARAM),
			cookieValue(req, OWNER_COOKIE),
			bearerToken(req),
		],
		session: cookieValue(req, SESSION_COOKIE),
	});
}

/** Redirects a `?owner=<token>` page load to the same URL without it, setting the owner cookie. */
export function ownerRedirect(req: Request, url: URL): Response | null {
	if (req.method !== "GET" || SOCKET_ROUTES.has(url.pathname)) return null;
	const token = url.searchParams.get(OWNER_TOKEN_PARAM);
	if (token === null) return null;
	const target = new URL(url);
	target.searchParams.delete(OWNER_TOKEN_PARAM);
	const headers = new Headers({
		Location: `${target.pathname}${target.search}`,
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
	});
	if (peopleState().ownerToken.matches(token)) {
		headers.append(
			"Set-Cookie",
			credentialCookie(url, OWNER_COOKIE, token, OWNER_COOKIE_MAX_AGE_S),
		);
	}
	return new Response(null, { status: 302, headers });
}
