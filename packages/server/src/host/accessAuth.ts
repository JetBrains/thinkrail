import {
	type AccessTailnetWait,
	type accessCookieNames,
	OWNER_TOKEN_PARAM,
	SPEECH_SOCKET_ROUTE,
	sameOriginPath,
	WORKSPACE_VIEW_ROUTE,
} from "@thinkrail/contracts";
import { ANONYMOUS, type Principal } from "../access";
import { attributeTailnet, ownerSignIn, peopleState, principalFor, viewPrincipal } from "../people";
import { viewTargetOf, viewTokenOf } from "./fileRoutes";
import type { RequestPeer, TailnetIdentifier } from "./tailnetIdentity";

/** Browsers cap a cookie's lifetime at 400 days; the owner session itself ends with the host process. */
const OWNER_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
const SOCKET_ROUTES: ReadonlySet<string> = new Set(["/ws", SPEECH_SOCKET_ROUTE]);

/** The names of this host's credential cookies; another port's host never reads them. */
export type AccessCookieNames = ReturnType<typeof accessCookieNames>;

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

function credentialPrincipal(req: Request, url: URL, cookies: AccessCookieNames): Principal {
	return principalFor(peopleState(), {
		ownerTokens: [url.searchParams.get(OWNER_TOKEN_PARAM), bearerToken(req)],
		ownerSession: cookieValue(req, cookies.owner),
		session: cookieValue(req, cookies.session),
	});
}

/** Who a `/view/~<token>/…` request reads as (its token, never its cookies), or null for any other URL. */
export function viewTokenPrincipal(url: URL): Principal | null {
	if (!url.pathname.startsWith(WORKSPACE_VIEW_ROUTE)) return null;
	const view = viewTokenOf(url.pathname);
	if (!view) return null;
	const target = viewTargetOf(view.pathname);
	return target
		? viewPrincipal(peopleState(), view.token, target.workspaceId, target.path)
		: ANONYMOUS;
}

/** Whether the request proves a live sign-in of its own: an owner's, a device's session or a view token. */
export function isSignedIn(req: Request, url: URL, cookies: AccessCookieNames): boolean {
	const view = viewTokenPrincipal(url);
	return (
		(view !== null && view.kind !== "anonymous") ||
		credentialPrincipal(req, url, cookies).kind !== "anonymous"
	);
}

export interface RequestAccess {
	readonly principal: Principal;
	/** An anonymous tailnet login waiting for an owner, or refused, which whoami tells the page. */
	readonly tailnet?: AccessTailnetWait;
	/** The gateway person this request was signed for on a gateway-spawned host's socket, when it is not the host's own person. */
	readonly gatewayGuest?: string;
	/** The request was signed by the gateway that spawned this host. */
	readonly viaGateway?: true;
}

export interface TailnetAttributionOptions {
	readonly identifier: TailnetIdentifier;
	/** A reverse proxy in front of the host passes a stranger's headers on, so serve trust never counts. */
	readonly behindProxy: boolean;
	/** Called when a tailnet login became a person or a waiting join. */
	readonly onChanged: () => void;
}

/** Who the request acts as: its owner or device credentials, else (in Tailscale mode) its tailnet login, else nobody. */
export async function requestAccess(
	req: Request,
	url: URL,
	cookies: AccessCookieNames,
	peer: RequestPeer | null,
	tailnet: TailnetAttributionOptions,
): Promise<RequestAccess> {
	const principal = credentialPrincipal(req, url, cookies);
	if (principal.kind !== "anonymous") return { principal };
	const settings = peopleState().store.tailscale();
	if (!settings.enabled) return { principal };
	const trustServe = settings.serve && !tailnet.behindProxy;
	const identity = await tailnet.identifier.identify(req.headers, peer, trustServe);
	if (!identity) return { principal };
	const attributed = attributeTailnet(peopleState(), identity);
	if (attributed.changed) tailnet.onChanged();
	return attributed.waiting
		? { principal: attributed.principal, tailnet: attributed.waiting }
		: { principal: attributed.principal };
}

/** Redirects a `?owner=<token>` page load to the same URL without it, setting an owner-session cookie. */
export function ownerRedirect(req: Request, url: URL, cookies: AccessCookieNames): Response | null {
	if (req.method !== "GET" || SOCKET_ROUTES.has(url.pathname)) return null;
	const token = url.searchParams.get(OWNER_TOKEN_PARAM);
	if (token === null) return null;
	const target = new URL(url);
	target.searchParams.delete(OWNER_TOKEN_PARAM);
	const headers = new Headers({
		Location: sameOriginPath(target),
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
	});
	const session = ownerSignIn(peopleState(), token, cookieValue(req, cookies.owner));
	if (session !== null) {
		headers.append(
			"Set-Cookie",
			credentialCookie(url, cookies.owner, session, OWNER_COOKIE_MAX_AGE_S),
		);
	}
	return new Response(null, { status: 302, headers });
}
