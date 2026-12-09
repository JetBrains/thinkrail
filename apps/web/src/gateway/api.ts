import {
	ACCESS_REQUEST_HEADER,
	GATEWAY_API_ROUTE,
	GATEWAY_HANDOFF_ROUTE,
	GATEWAY_HANDOFF_TOKEN_FIELD,
	GATEWAY_HOST_SIGN_IN_PATH,
	type GatewayApiParams,
	type GatewayApiResult,
	type GatewayApiRoute,
	type GatewayErrorCode,
	type GatewayHandoff,
	type GatewayState,
	isGatewayErrorCode,
} from "@thinkrail/contracts";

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

/** Leaves for the person's own host origin, signed in there by a one-time token posted from this origin. */
export async function openMyHost(): Promise<void> {
	const { origin, token } = await post<GatewayHandoff>(GATEWAY_HANDOFF_ROUTE, {});
	const form = document.createElement("form");
	form.method = "POST";
	form.action = `${origin}${GATEWAY_HOST_SIGN_IN_PATH}`;
	const field = document.createElement("input");
	field.type = "hidden";
	field.name = GATEWAY_HANDOFF_TOKEN_FIELD;
	field.value = token;
	form.append(field);
	document.body.append(form);
	form.submit();
}
