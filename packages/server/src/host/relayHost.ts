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
const FOLLOW_MS = 60_000;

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

/** The host's side of its relay: one link at a time, kept up while the data folder chooses it. */
export interface RelayHosting {
	status(): AccessRelayLink | null;
	/** The relay's port for this host, once the relay admitted it. */
	browserUrl(): string | null;
	/** Pairs with (or returns to) the relay at `url`, replacing any other link; throws, changing nothing, when another choice stays on disk. */
	link(url: string, token?: string): void;
	/** Always ends the link; throws after that when the choice stays on disk. */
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

/** The data folder could not record the owner's choice of relay. */
export class RelayNotSavedError extends CodedError {
	constructor(message: string) {
		super("RELAY_NOT_SAVED", message);
		this.name = "RelayNotSavedError";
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
	/** Another process holds the relay, and this one only asks for it now and then. */
	let waiting = false;
	/** The relay `link.json` named when this process last chose or saved; undefined while it cannot be read. */
	let named: string | null | undefined;
	let unpairing: RelayLink | null = null;
	let started = false;

	const stored = (): RelayLinkRecord | null | undefined => {
		try {
			return readLinkRecord(dir);
		} catch (error) {
			log.debug("could not read the relay choice", error);
			return undefined;
		}
	};
	const save = (next: RelayLinkRecord, file: RelayLinkRecord | null | undefined): boolean => {
		if (isDeepStrictEqual(file, next)) return true;
		try {
			writeLinkRecord(next, dir);
			return true;
		} catch (error) {
			log.debug("could not save the relay choice", error);
			return false;
		}
	};
	const forget = (url: string): void => {
		const file = stored();
		if (file === null || (file && file.url !== url)) return;
		try {
			writeLinkRecord(null, dir);
		} catch (error) {
			log.warn("could not forget the relay", error);
			throw new RelayNotSavedError(
				"This host left the relay but could not forget it: it goes back there at its next start, or when another ThinkRail with the same data folder takes over. Check that the data folder can be written.",
			);
		}
	};

	/** Drops the link now; an open one is closed once a reply that travels over it has gone out. */
	const detach = (next: RelayLink | null): void => {
		const previous = link;
		link = next;
		if (previous?.state.kind === "open") setTimeout(() => previous.close(), 0);
		else previous?.close();
	};
	const leave = (): void => {
		const left = record;
		detach(null);
		record = null;
		options.onChange();
		if (left) forget(left.url);
	};

	/** Ends the link when the folder has chosen otherwise since; else the holder saves what the file still lacks. */
	const follow = (): void => {
		if (!link || !record) return;
		const file = stored();
		if (file === undefined) return;
		const url = file?.url ?? null;
		if (named === undefined) named = url;
		if (url !== record.url && (waiting || url !== named)) {
			const ended = link;
			link = null;
			record = null;
			ended.close();
			options.onChange();
			return;
		}
		if (link.state.kind === "open" && save(record, file)) named = record.url;
	};

	const start = (url: string, token?: string): void => {
		const relay = parseRelayUrl(url);
		if (!relay) throw new RelayUrlError();
		const known = record?.url === relay.url ? record.assignment : undefined;
		const next = known ? { url: relay.url, assignment: known } : { url: relay.url };
		const file = stored();
		const saved = save(next, file);
		if (!saved && started && file && file.url !== relay.url) {
			throw new RelayNotSavedError(
				"The new relay could not be saved, so nothing changed. Check that the data folder can be written, then try again.",
			);
		}
		if (!saved) log.warn("the relay choice could not be saved; this process keeps to it meanwhile");
		named = saved ? relay.url : file === null ? null : file?.url;
		record = next;
		opened = false;
		waiting = false;
		const current = openRelayLink({
			relay,
			keys: options.keys,
			name: options.name(),
			...(token ? { token } : {}),
			onStream: options.onStream,
			...(options.connect ? { connect: options.connect } : {}),
			...(options.standbyMs ? { standbyMs: options.standbyMs } : {}),
			onStandbyDial() {
				if (link === current) follow();
				else current.close();
			},
		});
		detach(current);
		current.onState((state) => {
			if (link !== current || (state.kind === "stopped" && unpairing === current)) return;
			if (state.kind === "open") {
				opened = true;
				record = { url: relay.url, assignment: state.assignment };
				follow();
				if (link !== current) return;
			}
			waiting = state.kind === "replaced";
			options.onChange();
		});
		options.onChange();
	};

	const remembered = stored();
	record = remembered && parseRelayUrl(remembered.url) ? remembered : null;
	const first = options.link ?? record;
	if (first) start(first.url, options.link?.token);
	started = true;
	const following = setInterval(follow, options.standbyMs ?? FOLLOW_MS);
	following.unref();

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
		unlink: leave,
		async unpair() {
			const current = link;
			const left = record;
			if (!current || !left) throw new RelayUnpairError();
			unpairing = current;
			const unpaired = await current.unpair().finally(() => {
				unpairing = null;
			});
			if (!unpaired) throw new RelayUnpairError();
			if (link === current) leave();
			else if (!link) forget(left.url);
		},
		stop() {
			clearInterval(following);
			const current = link;
			link = null;
			current?.close();
		},
	};
}
