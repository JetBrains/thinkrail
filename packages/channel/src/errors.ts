export type ChannelErrorCode = "identity_mismatch" | "refused" | "timeout" | "protocol" | "closed";

/** A channel failure; `reason` is the peer's refusal text when it arrived inside an encrypted close. */
export class ChannelError extends Error {
	readonly code: ChannelErrorCode;
	readonly reason: string | undefined;

	constructor(code: ChannelErrorCode, message: string = code, reason?: string) {
		super(message);
		this.name = "ChannelError";
		this.code = code;
		this.reason = reason;
	}
}

/** Thrown by a stream's `onData` handler to choose the RESET its peer gets. */
export class StreamFailure extends Error {
	readonly code: number;

	constructor(code: number, reason: string) {
		super(reason);
		this.name = "StreamFailure";
		this.code = code;
	}
}

export const CloseCode = {
	normal: 1000,
	internal: 1011,
	protocol: 4400,
	identityMismatch: 4401,
	refused: 4403,
	timeout: 4408,
} as const;

export function closeCodeFor(error: ChannelError): number {
	switch (error.code) {
		case "protocol":
			return CloseCode.protocol;
		case "identity_mismatch":
			return CloseCode.identityMismatch;
		case "refused":
			return CloseCode.refused;
		case "timeout":
			return CloseCode.timeout;
		case "closed":
			return CloseCode.normal;
	}
}

export function errorForCloseCode(code: number, reason?: string): ChannelError {
	switch (code) {
		case CloseCode.protocol:
			return new ChannelError("protocol", "the peer rejected the handshake as malformed");
		case CloseCode.identityMismatch:
			return new ChannelError("identity_mismatch", "the peer rejected the pinned identity");
		case CloseCode.refused:
			return new ChannelError("refused", "the peer refused the channel", reason);
		case CloseCode.timeout:
			return new ChannelError("timeout", "the peer timed out");
		default:
			return new ChannelError("closed", `the transport closed (${code})`);
	}
}
