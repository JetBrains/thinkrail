import {
	ACCESS_LINK_DEVICE_KEY,
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_NAME_KEY,
	ACCESS_LINK_TOKEN_KEY,
	type AccessWhoami,
	isAppRoute,
	OWNER_TOKEN_PARAM,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { AccessRequestError, fetchWhoami } from "./api";
import { hasDeviceCrypto } from "./deviceKey";
import { accessEndpoint } from "./endpoint";
import { accessErrorKey, type PendingShare, requestShare } from "./linkFlows";
import { announceSignedIn } from "./otherTabs";
import { keyFingerprintOf } from "./proofs";
import { signInWithStoredKey } from "./signIn";

/** What a claim or invite link carried in its fragment. */
export interface AccessLink {
	readonly kind: "claim" | "join";
	readonly token: string;
	/** The fingerprint of the host key the link was made on, or null when it names none. */
	readonly fingerprint: string | null;
	/** The invitee's name the owner typed, to start "Your name" with. */
	readonly name?: string;
	/** The invite adds a device to an existing person, who keeps their name. */
	readonly forPerson: boolean;
	/** The app route to open once signed in (Remote control's chat), always one of the app's own. */
	readonly route?: string;
}

/** Where the page goes once it knows who it is. */
export type AccessBoot =
	| { readonly kind: "app"; readonly who?: AccessWhoami }
	| {
			readonly kind: "link";
			readonly link: AccessLink;
			readonly who: AccessWhoami;
			/** Whether the host that answered is the one the link names. */
			readonly matches: boolean;
			/** What came of asking for it as the person this browser is already signed in as. */
			readonly share?: PendingShare | { readonly status: "refused"; readonly error: MessageKey };
	  }
	| { readonly kind: "locked"; readonly who: AccessWhoami };

const LINK_ROUTE_KEY = "to";

/** Reads a claim or join link's fragment and removes it from the address, so the token is not kept. */
export function takeAccessLink(location: Pick<Location, "pathname" | "hash">): AccessLink | null {
	const { claimPath, joinPath } = accessEndpoint();
	const kind =
		location.pathname === claimPath ? "claim" : location.pathname === joinPath ? "join" : null;
	if (!kind) return null;
	const fragment = new URLSearchParams(location.hash.replace(/^#/, ""));
	const token = fragment.get(ACCESS_LINK_TOKEN_KEY);
	if (!token) return null;
	const name = fragment.get(ACCESS_LINK_NAME_KEY);
	const route = fragment.get(LINK_ROUTE_KEY);
	return {
		kind,
		token,
		fingerprint: fragment.get(ACCESS_LINK_FINGERPRINT_KEY),
		...(name ? { name } : {}),
		forPerson: fragment.get(ACCESS_LINK_DEVICE_KEY) === "1",
		...(isAppRoute(route) ? { route } : {}),
	};
}

/** The link a joining device opens: the token and the host's key fingerprint in the fragment, which never reaches the host. */
export function inviteLink(
	origin: string,
	token: string,
	linkFingerprint: string,
	options: { name?: string; forPerson?: boolean; route?: string } = {},
): string {
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: token,
		[ACCESS_LINK_FINGERPRINT_KEY]: linkFingerprint,
	});
	if (options.name) fragment.set(ACCESS_LINK_NAME_KEY, options.name);
	if (options.forPerson) fragment.set(ACCESS_LINK_DEVICE_KEY, "1");
	if (isAppRoute(options.route)) fragment.set(LINK_ROUTE_KEY, options.route);
	return `${origin}${accessEndpoint().joinPath}#${fragment.toString()}`;
}

/** The origin a shared link opens: this page's when people reach the host there or nothing else is known, else its first public URL. */
export function linkOrigin(pageOrigin: string, publicUrls: readonly string[]): string {
	return publicUrls.includes(pageOrigin) ? pageOrigin : (publicUrls[0] ?? pageOrigin);
}

function takeOwnerToken(): string | undefined {
	const url = new URL(location.href);
	const token = url.searchParams.get(OWNER_TOKEN_PARAM);
	if (token === null) return undefined;
	url.searchParams.delete(OWNER_TOKEN_PARAM);
	history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
	return token;
}

/** A share link a signed-in person opened: what it names is added to them. The owner needs none, and a host invite adds nothing. */
const addsShare = (link: AccessLink | null, who: AccessWhoami): link is AccessLink =>
	link?.kind === "join" &&
	!link.forPerson &&
	link.route !== undefined &&
	who.principal.kind === "person" &&
	who.principal.role !== "owner";

/** Whether the person already reads what the link opens, so an old link still leads there. */
const reachesRoute = ({ principal }: AccessWhoami, route: string): boolean =>
	principal.role !== null ||
	(principal.grants ?? []).some(({ scope }) => route.split(/[/?]/).includes(scope.id));

const linkMatches = async (link: AccessLink, who: AccessWhoami): Promise<boolean> =>
	!hasDeviceCrypto() ||
	(link.fingerprint !== null && link.fingerprint === (await keyFingerprintOf(who.hostPublicKey)));

const isSpent = (error: unknown): boolean =>
	error instanceof AccessRequestError &&
	(error.code === "unknown-token" || error.code === "expired");

/** Asks for a share as the signed-in person; the page that waits or says why not, or null to open the app. */
async function openShare(link: AccessLink, who: AccessWhoami): Promise<AccessBoot | null> {
	const page = { kind: "link", link, who, matches: await linkMatches(link, who) } as const;
	const reaches = reachesRoute(who, link.route ?? "");
	if (!hasDeviceCrypto()) return reaches ? null : page;
	if (!page.matches) return page;
	try {
		const share = await requestShare(who, link);
		return share.status === "pending" ? { ...page, share } : null;
	} catch (error) {
		if (reaches && isSpent(error)) return null;
		return { ...page, share: { status: "refused", error: accessErrorKey(error) } };
	}
}

/** Whether this browser's device key says more about who it is than the host's answer does. */
const triesStoredKey = ({ principal, fromTailnet }: AccessWhoami): boolean =>
	principal.kind === "anonymous" || fromTailnet === true;

async function identify(ownerToken: string | undefined): Promise<AccessWhoami | null> {
	try {
		const who = await fetchWhoami(ownerToken);
		const returned = triesStoredKey(who) && (await signInWithStoredKey(who));
		return returned ? await fetchWhoami() : who;
	} catch {
		return null;
	}
}

/** Before the app connects: who this page is, signed in by its device key if it can be; see the SPEC. Without an answer it asks again after `retry`, told whether the page holds a link, or leaves the app to connect when there is nothing to wait on. */
export async function bootAccess(
	retry?: (holdsLink: boolean) => Promise<void> | null,
): Promise<AccessBoot> {
	const link = takeAccessLink(location);
	if (link) history.replaceState(history.state, "", location.pathname);
	const ownerToken = takeOwnerToken();
	let who = await identify(ownerToken);
	while (!who) {
		const waiting = retry?.(link !== null);
		if (!waiting) return { kind: "app" };
		await waiting;
		who = await identify(ownerToken);
	}
	if (who.principal.kind !== "anonymous") {
		announceSignedIn();
		const share = addsShare(link, who) ? await openShare(link, who) : null;
		if (share) return share;
		if (link) history.replaceState(history.state, "", link.route ?? accessEndpoint().home);
		return { kind: "app", who };
	}
	if (!link) return { kind: "locked", who };
	return { kind: "link", link, who, matches: await linkMatches(link, who) };
}

export type AccessRecheck =
	| { readonly kind: "known" }
	| { readonly kind: "unanswered" }
	| { readonly kind: "locked"; readonly who: AccessWhoami };

/** Asked each time the app's connection drops: signs in again after a host restart when a key can. */
export async function recheckAccess(): Promise<AccessRecheck> {
	try {
		const who = await fetchWhoami();
		const returned = triesStoredKey(who) && (await signInWithStoredKey(who));
		return returned || who.principal.kind !== "anonymous"
			? { kind: "known" }
			: { kind: "locked", who };
	} catch {
		return { kind: "unanswered" };
	}
}
