import type { WsErrorCode, WsErrorDetail } from "@thinkrail/contracts";

export class RequestError extends Error {
	readonly code: WsErrorCode;
	readonly detail: WsErrorDetail | undefined;

	constructor(code: WsErrorCode, message: string, detail?: WsErrorDetail) {
		super(message);
		this.name = "RequestError";
		this.code = code;
		this.detail = detail;
	}
}

export function wsErrorCode(err: unknown): WsErrorCode | undefined {
	return err instanceof RequestError ? err.code : undefined;
}

export function wsErrorDetail(err: unknown): WsErrorDetail | undefined {
	return err instanceof RequestError ? err.detail : undefined;
}

/** The host did not answer within the request's `timeoutMs`; a sent request may still complete there. */
export class RequestTimeoutError extends Error {
	/** Whether it went out on any connection, so the host may have it. */
	readonly sent: boolean;

	constructor(message: string, sent = true) {
		super(message);
		this.name = "RequestTimeoutError";
		this.sent = sent;
	}
}
