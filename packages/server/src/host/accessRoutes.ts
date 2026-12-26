import {
	ACCESS_REQUEST_HEADER,
	ACCESS_ROUTE,
	type AccessClaimLink,
	type AccessErrorCode,
	PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { hasHostAccess } from "../access";
import {
	AccessFlowError,
	claim,
	gatewayJoin,
	issueChallenge,
	join,
	joinStatus,
	mintClaimToken,
	mintOwnerLink,
	type PeopleState,
	pendingJoinPolled,
	peopleState,
	type Revoked,
	signIn,
	signOut,
	summaryOf,
	whoami,
} from "../people";
import {
	type AccessCookieNames,
	cookieValue,
	credentialCookie,
	type RequestAccess,
} from "./accessAuth";
import { RateWindow } from "./rateLimit";

const MINUTE_MS = 60_000;
const REQUESTS_PER_MINUTE = 30;
const CHALLENGES_PER_MINUTE = 300;
const FAILED_PROOFS_PER_MINUTE = 10;
const JOIN_POLLS_PER_MINUTE = 40;
export const MAX_ACCESS_BODY_BYTES = 16 * 1024;
const SESSION_COOKIE_MAX_AGE_S = 14 * 24 * 60 * 60;

const STATUS: { readonly [C in AccessErrorCode]: number } = {
	"invalid-request": 400,
	"missing-header": 403,
	"invalid-proof": 401,
	"unknown-device": 401,
	"device-registered": 409,
	"unknown-token": 404,
	expired: 410,
	"already-claimed": 409,
	"unknown-join": 404,
	"rate-limited": 429,
	"too-large": 413,
};

/** Refusals that may be someone guessing: they count against the address's failed-proof budget. */
const GUESSES: ReadonlySet<AccessErrorCode> = new Set([
	"invalid-proof",
	"unknown-device",
	"unknown-token",
	"unknown-join",
]);
const PROOF_ROUTES: ReadonlySet<string> = new Set([
	"session",
	"claim",
	"join",
	"gateway-join",
	"join-status",
]);

const JSON_HEADERS = {
	"Content-Type": "application/json",
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
} as const;

function reply(body: unknown, status = 200, cookies: readonly string[] = []): Response {
	const headers = new Headers(JSON_HEADERS);
	for (const cookie of cookies) headers.append("Set-Cookie", cookie);
	return new Response(JSON.stringify(body), { status, headers });
}

const refuse = (code: AccessErrorCode): Response => reply({ error: code }, STATUS[code]);

/** The JSON body, read as it arrives and cancelled once it passes the limit, whatever it declared. */
async function readBody(req: Request): Promise<unknown> {
	const declared = req.headers.get("content-length");
	if (declared !== null && Number(declared) > MAX_ACCESS_BODY_BYTES) {
		await req.body?.cancel();
		throw new AccessFlowError("too-large");
	}
	const chunks: Uint8Array[] = [];
	const reader = req.body?.getReader();
	let size = 0;
	for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
		size += read.value.byteLength;
		if (size > MAX_ACCESS_BODY_BYTES) {
			await reader?.cancel();
			throw new AccessFlowError("too-large");
		}
		chunks.push(read.value);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new AccessFlowError("invalid-request");
	}
}

export interface AccessRoutesOptions {
	/** Called after a sign-in, a claim or a join changed who may connect, who is waiting or who was seen. */
	readonly onChanged: () => void;
	/** Called with what a join or a sign-out ended, whose connections must close once the answer is out. */
	readonly onRevoked: (revoked: Revoked) => void;
	/** The origins people reach this host at now (a relay link adds one). */
	readonly publicUrls?: () => readonly string[];
	readonly now?: () => number;
	/** The people the routes sign in: the host's own by default, a gateway's for its team. */
	readonly state?: () => PeopleState;
}

/** Who sent an `/access/*` request, and the cookie names of the host it reached (none over a channel). */
export interface AccessRequest extends RequestAccess {
	readonly address: string;
	readonly cookies: AccessCookieNames | null;
}

export interface AccessRoutes {
	serve(req: Request, url: URL, request: AccessRequest): Promise<Response>;
}

/** The `/access/*` HTTP routes: who am I, a challenge, and the sign-in, claim and join flows. */
export function createAccessRoutes({
	onChanged,
	onRevoked,
	publicUrls = () => [],
	now,
	state: stateOf = peopleState,
}: AccessRoutesOptions): AccessRoutes {
	const requests = new RateWindow(REQUESTS_PER_MINUTE, MINUTE_MS, now);
	const challenges = new RateWindow(CHALLENGES_PER_MINUTE, MINUTE_MS, now);
	const guesses = new RateWindow(FAILED_PROOFS_PER_MINUTE, MINUTE_MS, now);
	const polls = new RateWindow(JOIN_POLLS_PER_MINUTE, MINUTE_MS, now);

	const post = async (
		req: Request,
		url: URL,
		route: string,
		{ principal, cookies, gatewayGuest }: AccessRequest,
		body: unknown,
	): Promise<Response> => {
		const state = stateOf();
		switch (route) {
			case "session": {
				const { principal, session } = signIn(state, body);
				onChanged();
				return reply(
					{ principal: summaryOf(state, principal) },
					200,
					cookies
						? [credentialCookie(url, cookies.session, session.value, SESSION_COOKIE_MAX_AGE_S)]
						: [],
				);
			}
			case "claim": {
				const claimed = claim(state, body);
				onChanged();
				return reply({ principal: summaryOf(state, claimed) });
			}
			case "join": {
				const joined = join(state, body, principal);
				onChanged();
				if (joined.revoked) onRevoked(joined.revoked);
				return reply(joined.result);
			}
			case "gateway-join": {
				if (gatewayGuest === undefined) return refuse("invalid-request");
				const joined = gatewayJoin(state, gatewayGuest, body);
				onChanged();
				if (joined.revoked) onRevoked(joined.revoked);
				return reply(joined.result);
			}
			case "join-status":
				return reply(joinStatus(state, body));
			case "claim-link": {
				if (!hasHostAccess(principal, "admin")) return new Response("forbidden", { status: 403 });
				const minted = mintClaimToken(state);
				if (!minted) return refuse("already-claimed");
				return reply({
					token: minted.token,
					expiresAt: minted.expiresAt,
					linkFingerprint: state.identity.linkFingerprint,
				} satisfies AccessClaimLink);
			}
			case "owner-link": {
				if (!hasHostAccess(principal, "admin")) return new Response("forbidden", { status: 403 });
				const link = mintOwnerLink(state);
				if (link.kind === "join") onChanged();
				return reply(link);
			}
			case "sign-out":
				if (!cookies) return reply({ principal: { kind: "anonymous", role: null } });
				onRevoked(
					signOut(state, {
						session: cookieValue(req, cookies.session),
						ownerSession: cookieValue(req, cookies.owner),
					}),
				);
				return reply({ principal: { kind: "anonymous", role: null } }, 200, [
					credentialCookie(url, cookies.session, "", 0),
					credentialCookie(url, cookies.owner, "", 0),
				]);
			default:
				return refuse("invalid-request");
		}
	};

	return {
		async serve(req, url, request) {
			const { address, principal, tailnet, gatewayGuest, viaGateway } = request;
			const route = url.pathname.slice(ACCESS_ROUTE.length);
			const anonymous = principal.kind === "anonymous";
			const polling = anonymous && req.method === "POST" && route === "join-status";
			const signingIn = anonymous && req.method === "POST" && route === "session";
			const reading = req.method === "GET" || req.method === "HEAD";
			const asking = reading && (route === "whoami" || route === "challenge");
			if (anonymous && !polling && !signingIn && !asking && !requests.hit(address)) {
				return refuse("rate-limited");
			}
			const unlessOverBudget = (code: AccessErrorCode): Response =>
				refuse((polling || signingIn) && !requests.hit(address) ? "rate-limited" : code);
			if (reading) {
				if (route === "whoami") {
					return reply(
						await whoami(stateOf(), principal, PROTOCOL_VERSION, publicUrls(), {
							...(tailnet ? { tailnet } : {}),
							...(gatewayGuest !== undefined ? { gatewayGuest: true } : {}),
							...(viaGateway ? { viaGateway } : {}),
						}),
					);
				}
				if (route === "challenge") {
					if (anonymous && !challenges.hit(address)) return refuse("rate-limited");
					return reply(issueChallenge(stateOf()));
				}
				return refuse("invalid-request");
			}
			if (req.method !== "POST") {
				return new Response("method not allowed", {
					status: 405,
					headers: { Allow: "GET, HEAD, POST" },
				});
			}
			if (req.headers.get(ACCESS_REQUEST_HEADER.name) !== ACCESS_REQUEST_HEADER.value) {
				return unlessOverBudget("missing-header");
			}
			const guessing = () => PROOF_ROUTES.has(route) && guesses.exhausted(address);
			const blocked = () => guessing() || (signingIn && requests.exhausted(address));
			if (!polling && blocked()) return refuse("rate-limited");
			let body: unknown;
			try {
				body = await readBody(req);
			} catch (error) {
				if (!(error instanceof AccessFlowError)) throw error;
				return unlessOverBudget(error.code);
			}
			if (polling) {
				const joinId = pendingJoinPolled(stateOf(), body);
				if (joinId === null ? !requests.hit(address) || guessing() : !polls.hit(joinId)) {
					return refuse("rate-limited");
				}
			}
			if (signingIn && blocked()) return refuse("rate-limited");
			try {
				return await post(req, url, route, request, body);
			} catch (error) {
				if (!(error instanceof AccessFlowError)) throw error;
				if (GUESSES.has(error.code)) guesses.hit(address);
				if (signingIn) requests.hit(address);
				return refuse(error.code);
			}
		},
	};
}
