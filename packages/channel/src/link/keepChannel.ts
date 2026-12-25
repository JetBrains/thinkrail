import type { ChannelCloseEvent, SecureChannel } from "../channel";
import { ChannelError } from "../errors";

export interface LinkBackoff {
	/** The first retry waits up to this long; each failed attempt doubles it. */
	readonly initialMs?: number;
	readonly maxMs?: number;
}

const DEFAULT_BACKOFF = { initialMs: 500, maxMs: 30_000 };
const DEFAULT_STANDBY_MS = 60_000;

/** Full jitter: a uniform wait up to the attempt's exponential ceiling. */
export function reconnectDelay(
	attempt: number,
	backoff: LinkBackoff,
	random: () => number,
): number {
	const initial = backoff.initialMs ?? DEFAULT_BACKOFF.initialMs;
	const max = backoff.maxMs ?? DEFAULT_BACKOFF.maxMs;
	return Math.floor(random() * Math.min(max, initial * 2 ** attempt));
}

/** Why a kept channel ended for good: closed here, refused, not the pinned peer, or the caller's own reason. */
export type KeptStop<Stop> = "closed" | "refused" | "identity_mismatch" | Stop;

export type KeptState<Open, Stop> =
	| { readonly kind: "connecting"; readonly attempt: number }
	| { readonly kind: "open"; readonly channel: SecureChannel; readonly value: Open }
	| {
			readonly kind: "waiting";
			readonly attempt: number;
			readonly delayMs: number;
			readonly error: ChannelError;
	  }
	| { readonly kind: "stopped"; readonly stop: KeptStop<Stop> };

export interface KeepChannelOptions<Open, Stop> {
	/** Opens one channel, its handshake payload the greeting; `standby` asks without taking it from its holder. */
	dial(standby: boolean): Promise<SecureChannel>;
	/** Reads the peer's answer to the greeting: use the channel, stop for good, or try again. */
	answer(
		channel: SecureChannel,
	): { readonly open: Open } | { readonly stop: Stop } | { readonly retry: ChannelError };
	/** What a close of the open channel means, unless it is a drop to reconnect from. */
	ended?(event: ChannelCloseEvent): { readonly stop: Stop } | "standby" | undefined;
	/** Called on every change, before the open channel's close is watched. */
	onState(state: KeptState<Open, Stop>): void;
	/** Called instead once on `standby`: another process holds the channel, and this one asks now and then whether it is free. */
	onStandby?(): void;
	/** The refusal reason that means the holder still has the channel; any other refusal ends a standby. */
	readonly inUse?: string;
	readonly backoff?: LinkBackoff;
	/** A uniform number in [0, 1), for the jitter. */
	readonly random?: () => number;
	/** How often a standby asks. */
	readonly standbyMs?: number;
}

/** Keeps one channel up, reconnecting with jittered backoff until it is refused, stopped or closed. */
export function keepChannel<Open, Stop>(
	options: KeepChannelOptions<Open, Stop>,
): { close(): void } {
	const random = options.random ?? Math.random;
	let stopped = false;
	let standingBy = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let current: SecureChannel | undefined;

	const stop = (reason: KeptStop<Stop>): void => {
		stopped = true;
		options.onState({ kind: "stopped", stop: reason });
	};
	const later = (delayMs: number, attempt: number): void => {
		timer = setTimeout(() => {
			timer = undefined;
			void connect(attempt);
		}, delayMs);
	};
	const retry = (attempt: number, error: ChannelError): void => {
		standingBy = false;
		const delayMs = reconnectDelay(attempt, options.backoff ?? {}, random);
		options.onState({ kind: "waiting", attempt, delayMs, error });
		if (!stopped) later(delayMs, attempt + 1);
	};
	const standBy = (): void => {
		if (!standingBy) {
			standingBy = true;
			options.onStandby?.();
		}
		if (!stopped) later(options.standbyMs ?? DEFAULT_STANDBY_MS, 0);
	};

	const connect = async (attempt: number): Promise<void> => {
		if (stopped) return;
		if (!standingBy) options.onState({ kind: "connecting", attempt });
		let channel: SecureChannel;
		try {
			channel = await options.dial(standingBy);
		} catch (error) {
			if (stopped) return;
			const failure =
				error instanceof ChannelError ? error : new ChannelError("closed", String(error));
			const held = standingBy && failure.code === "refused" && failure.reason === options.inUse;
			if (!held && (failure.code === "refused" || failure.code === "identity_mismatch")) {
				stop(failure.code);
			} else if (standingBy) standBy();
			else retry(attempt, failure);
			return;
		}
		if (stopped) {
			channel.close();
			return;
		}
		const answer = options.answer(channel);
		if (!("open" in answer)) {
			channel.close();
			if ("stop" in answer) stop(answer.stop);
			else retry(attempt, answer.retry);
			return;
		}
		standingBy = false;
		current = channel;
		options.onState({ kind: "open", channel, value: answer.open });
		channel.onClose((event) => {
			if (current !== channel) return;
			current = undefined;
			const end = options.ended?.(event);
			if (end === "standby") standBy();
			else if (end) stop(end.stop);
			else {
				retry(
					0,
					event.error ?? new ChannelError("closed", event.reason || `closed (${event.code})`),
				);
			}
		});
	};

	void connect(0);

	return {
		close() {
			if (stopped) return;
			clearTimeout(timer);
			stop("closed");
			const open = current;
			current = undefined;
			open?.close();
		},
	};
}
