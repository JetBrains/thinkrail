import type { WsErrorCode, WsErrorDetail, WsErrorDetailFor } from "@thinkrail/contracts";

export class CodedError<C extends WsErrorCode = WsErrorCode> extends Error {
	readonly code: C;
	readonly detail: WsErrorDetail | undefined;

	constructor(code: C, message: string, detail?: WsErrorDetailFor<C>) {
		super(message);
		this.name = "CodedError";
		this.code = code;
		this.detail = detail;
	}
}

export function errorCodeOf(err: unknown): WsErrorCode | undefined {
	return err instanceof CodedError ? err.code : undefined;
}

export function errorDetailOf(err: unknown): WsErrorDetail | undefined {
	return err instanceof CodedError ? err.detail : undefined;
}

export function errnoCodeOf(err: unknown): unknown {
	return typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
}
