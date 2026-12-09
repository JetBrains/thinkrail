import {
	ACCESS_REQUEST_HEADER,
	GATEWAY_API_ROUTE,
	type GatewayApiParams,
	type GatewayApiResult,
	type GatewayApiRoute,
	type GatewayErrorCode,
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

async function send<T>(route: string, init: RequestInit = {}): Promise<T> {
	let response: Response;
	try {
		response = await fetch(`${GATEWAY_API_ROUTE}${route}`, {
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
	return send<GatewayState>("state");
}

export function postGateway<R extends GatewayApiRoute>(
	route: R,
	params: GatewayApiParams[R],
): Promise<GatewayApiResult<R>> {
	return send<GatewayApiResult<R>>(route, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
		},
		body: JSON.stringify(params),
	});
}
