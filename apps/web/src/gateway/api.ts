import {
	ACCESS_LINK_TOKEN_KEY,
	ACCESS_REQUEST_HEADER,
	GATEWAY_API_ROUTE,
	GATEWAY_HANDOFF_NEXT_FIELD,
	GATEWAY_HANDOFF_ROUTE,
	GATEWAY_HANDOFF_TOKEN_FIELD,
	GATEWAY_HOST_PORT_PARAM,
	GATEWAY_HOST_SIGN_IN_PATH,
	GATEWAY_NEXT_PARAM,
	type GatewayApiParams,
	type GatewayApiResult,
	type GatewayApiRoute,
	type GatewayErrorCode,
	type GatewayHandoff,
	type GatewayHandoffRequest,
	type GatewayState,
	isGatewayErrorCode,
	isGatewayNextPath,
} from "@thinkrail/contracts";
import { tokenIdOf } from "@/access";

/** A refused admin request, by the gateway's closed code; `unreachable` when no answer came. */
export class GatewayRequestError extends Error {
	readonly code: GatewayErrorCode | "unreachable";

	constructor(code: GatewayErrorCode | "unreachable") {
		super(`gateway request failed: ${code}`);
		this.name = "GatewayRequestError";
		this.code = code;
	}
}

async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
	let response: Response;
	try {
		response = await fetch(path, {
			credentials: "same-origin",
			cache: "no-store",
			...init,
		});
	} catch {
		throw new GatewayRequestError("unreachable");
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new GatewayRequestError("unreachable");
	}
	if (response.ok) return body as T;
	const code =
		typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
	throw new GatewayRequestError(isGatewayErrorCode(code) ? code : "unreachable");
}

export function fetchGatewayState(): Promise<GatewayState> {
	return send<GatewayState>(`${GATEWAY_API_ROUTE}state`);
}

const post = <T>(path: string, params: unknown): Promise<T> =>
	send<T>(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
		},
		body: JSON.stringify(params),
	});

export function postGateway<R extends GatewayApiRoute>(
	route: R,
	params: GatewayApiParams[R],
): Promise<GatewayApiResult<R>> {
	return post<GatewayApiResult<R>>(`${GATEWAY_API_ROUTE}${route}`, params);
}

/** A host port this page was sent from (a share link, a session that ended), the path there, and the link's fragment. */
export interface HostDestination {
	readonly port: number;
	readonly next?: string;
	/** The fragment the link carried (`#k=…`), which rides to the host origin and never reaches a server. */
	readonly fragment: string;
}

/** The destination named by this page's URL, or null when it names none. */
export function hostDestination(
	location: Pick<Location, "search" | "hash">,
): HostDestination | null {
	const params = new URLSearchParams(location.search);
	const port = Number(params.get(GATEWAY_HOST_PORT_PARAM));
	if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
	const next = params.get(GATEWAY_NEXT_PARAM);
	return { port, ...(isGatewayNextPath(next) ? { next } : {}), fragment: location.hash };
}

function hiddenField(name: string, value: string): HTMLInputElement {
	const field = document.createElement("input");
	field.type = "hidden";
	field.name = name;
	field.value = value;
	return field;
}

/** Leaves for a host origin — the person's own, or another's they were shared — signed in there by a one-time token posted from this origin. */
export async function openHost(destination: HostDestination | null = null): Promise<void> {
	const token = destination
		? new URLSearchParams(destination.fragment.replace(/^#/, "")).get(ACCESS_LINK_TOKEN_KEY)
		: null;
	const request: GatewayHandoffRequest = destination
		? { port: destination.port, ...(token ? { inviteId: await tokenIdOf(token) } : {}) }
		: {};
	const handoff = await post<GatewayHandoff>(GATEWAY_HANDOFF_ROUTE, request);
	const form = document.createElement("form");
	form.method = "POST";
	form.action = `${handoff.origin}${GATEWAY_HOST_SIGN_IN_PATH}${destination?.fragment ?? ""}`;
	form.append(hiddenField(GATEWAY_HANDOFF_TOKEN_FIELD, handoff.token));
	if (destination?.next) form.append(hiddenField(GATEWAY_HANDOFF_NEXT_FIELD, destination.next));
	document.body.append(form);
	form.submit();
}
