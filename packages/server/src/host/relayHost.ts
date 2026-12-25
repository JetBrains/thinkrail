import { isDeepStrictEqual } from "node:util";
import type { ChannelKeys, ChannelStream, ChannelTransport } from "@thinkrail/channel";
import { type AccessRelayLink, type AccessRelayStatus, parseRelayUrl } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import {
	openRelayLink,
	type RelayAssignment,
	type RelayLink,
	type RelayLinkRecord,
	type RelayLinkState,
	readLinkRecord,
	relayDir,
	writeLinkRecord,
} from "../relay";

const log = logger("host");

export interface RelayHostingOptions {
	readonly name: () => string;
	readonly keys: () => Promise<ChannelKeys>;
	readonly onStream: (stream: ChannelStream, assignment: RelayAssignment) => void;
	/** Called on every change of the link, for `access.changed`. */
	readonly onChange: () => void;
	readonly dir?: string;
	/** The relay to start with instead of the remembered one. */
	readonly link?: { readonly url: string; readonly token?: string };
	readonly connect?: (url: string) => ChannelTransport;
	readonly standbyMs?: number;
}

/** The host's side of its relay: one link at a time, kept up and remembered once admitted. */
export interface RelayHosting {
	status(): AccessRelayLink | null;
	/** The relay's port for this host, once the relay admitted it. */
	browserUrl(): string | null;
	/** Pairs with (or returns to) the relay at `url`, replacing any other link. */
	link(url: string, token?: string): void;
	unlink(): void;
	/** Asks the relay, over the open link, to forget this host, then forgets the link here too. */
	unpair(): Promise<void>;
	stop(): void;
}

export class RelayUrlError extends CodedError {
	constructor() {
		super("RELAY_URL_INVALID", "Not a relay URL: paste the wss://… URL `thinkrail relay` printed.");
		this.name = "RelayUrlError";
	}
}

export class RelayUnpairError extends CodedError {
	constructor() {
		super(
			"RELAY_UNPAIR_FAILED",
			"The relay did not confirm the unpairing: it is not connected now. Try again once it is, or stop using it here.",
		);
		this.name = "RelayUnpairError";
	}
}

function statusOf(state: RelayLinkState, opened: boolean): AccessRelayStatus {
	switch (state.kind) {
		case "open":
			return "connected";
		case "connecting":
			return state.attempt === 0 && !opened ? "connecting" : "retrying";
		case "waiting":
			return "retrying";
		case "replaced":
			return "replaced";
		case "stopped":
			return state.reason === "identity_mismatch" ? "mismatch" : "refused";
	}
}

export function createRelayHosting(options: RelayHostingOptions): RelayHosting {
	const dir = options.dir ?? relayDir();
	let record: RelayLinkRecord | null = null;
	let link: RelayLink | null = null;
	let opened = false;

	/** Drops the link now and closes it once a reply that travels over it has gone out. */
	const detach = (next: RelayLink | null): void => {
		const previous = link;
		link = next;
		if (previous) setTimeout(() => previous.close(), 0);
	};
	const remember = (next: RelayLinkRecord): void => {
		if (isDeepStrictEqual(readLinkRecord(dir), next)) return;
		try {
			writeLinkRecord(next, dir);
		} catch (error) {
			log.warn("could not remember the relay link", error);
		}
	};

	const start = (url: string, token?: string): void => {
		const relay = parseRelayUrl(url);
		if (!relay) throw new RelayUrlError();
		const known = record?.url === relay.url ? record.assignment : undefined;
		record = known ? { url: relay.url, assignment: known } : { url: relay.url };
		opened = false;
		const current = openRelayLink({
			relay,
			keys: options.keys,
			name: options.name(),
			...(token ? { token } : {}),
			onStream: options.onStream,
			...(options.connect ? { connect: options.connect } : {}),
			...(options.standbyMs ? { standbyMs: options.standbyMs } : {}),
		});
		detach(current);
		current.onState((state) => {
			if (link !== current) return;
			if (state.kind === "open") {
				opened = true;
				record = { url: relay.url, assignment: state.assignment };
				remember(record);
			}
			options.onChange();
		});
		options.onChange();
	};

	record = readLinkRecord(dir);
	const first = options.link ?? record;
	if (first) start(first.url, options.link?.token);

	return {
		status() {
			if (!record || !link) return null;
			const { assignment } = record;
			return {
				url: record.url,
				status: statusOf(link.state, opened),
				...(assignment
					? { browserUrl: assignment.browserUrl, clientUrl: assignment.clientUrl }
					: {}),
			};
		},
		browserUrl: () => record?.assignment?.browserUrl ?? null,
		link: start,
		unlink() {
			writeLinkRecord(null, dir);
			detach(null);
			record = null;
			options.onChange();
		},
		async unpair() {
			const current = link;
			if (!current || !(await current.unpair())) throw new RelayUnpairError();
			if (link !== current) return;
			link = null;
			record = null;
			writeLinkRecord(null, dir);
			options.onChange();
		},
		stop() {
			const current = link;
			link = null;
			current?.close();
		},
	};
}
