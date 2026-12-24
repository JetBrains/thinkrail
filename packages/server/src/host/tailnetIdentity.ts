import { networkInterfaces } from "node:os";
import type { AccessTailscaleStatus } from "@thinkrail/contracts";
import type { TailnetIdentity } from "../people";
import {
	createTailscaleDetector,
	identityFromServeHeaders,
	type LocalApi,
	type TailscaleWhois,
	tailnetWhoisAddress,
} from "../tailscale";

const WHOIS_TTL_MS = 30_000;
const WHOIS_CACHE_MAX = 1024;

/** The TCP peer of a request, as `Bun.Server.requestIP` reports it. */
export interface RequestPeer {
	readonly address: string;
	readonly port: number;
}

export interface TailnetIdentifier {
	/** Who a request comes from by its tailnet peer (WhoIs) or, when `trustServe`, a loopback `tailscale serve`. */
	identify(
		headers: Headers,
		peer: RequestPeer | null,
		trustServe: boolean,
	): Promise<TailnetIdentity | null>;
	/** Whether a logged-in tailscaled runs here, at most one LocalAPI probe per 30 s. */
	status(): Promise<AccessTailscaleStatus>;
}

const fromWhois = (whois: TailscaleWhois | null): TailnetIdentity | null =>
	whois
		? { loginName: whois.loginName, displayName: whois.displayName, nodeName: whois.nodeName }
		: null;

const hostAddresses = (): string[] =>
	Object.values(networkInterfaces()).flatMap((entries) =>
		(entries ?? []).map((entry) => entry.address),
	);

/** Asks LocalAPI who a tailnet peer is, at most once per 30 s per peer address; this machine's own addresses are nobody. */
export function createTailnetIdentifier(
	localApi: LocalApi,
	{
		now = Date.now,
		ownAddresses = hostAddresses,
	}: { now?: () => number; ownAddresses?: () => readonly string[] } = {},
): TailnetIdentifier {
	const detect = createTailscaleDetector({ localApi, now });
	const whoisByIp = new Map<string, { at: number; answer: Promise<TailnetIdentity | null> }>();

	const whois = (ip: string, address: string): Promise<TailnetIdentity | null> => {
		const at = now();
		const cached = whoisByIp.get(ip);
		if (cached && at - cached.at < WHOIS_TTL_MS) return cached.answer;
		whoisByIp.delete(ip);
		if (whoisByIp.size >= WHOIS_CACHE_MAX) {
			const oldest = whoisByIp.keys().next().value;
			if (oldest !== undefined) whoisByIp.delete(oldest);
		}
		const answer = localApi.whois(address).then(fromWhois);
		whoisByIp.set(ip, { at, answer });
		return answer;
	};

	return {
		async identify(headers, peer, trustServe) {
			if (!peer) return null;
			const served = trustServe ? identityFromServeHeaders(headers, peer.address) : null;
			if (served) return { loginName: served.loginName, displayName: served.displayName };
			const address = tailnetWhoisAddress(peer.address, peer.port);
			if (!address) return null;
			const fromHere = ownAddresses().some(
				(own) => tailnetWhoisAddress(own, peer.port) === address,
			);
			return fromHere ? null : whois(address.slice(0, address.lastIndexOf(":")), address);
		},
		status: detect,
	};
}
