import {
	ACCESS_LINK_TOKEN_KEY,
	type AccessSignedIn,
	type AccessWhoami,
	CLAIM_PATH,
	isAppRoute,
	JOIN_PATH,
	OWNER_TOKEN_PARAM,
} from "@thinkrail/contracts";
import { AccessRequestError, fetchChallenge, fetchWhoami, postAccess } from "./api";
import { storedDeviceKey } from "./deviceKey";
import { sessionRequest } from "./proofs";

/** What a claim or invite link carried in its fragment. */
export interface AccessLink {
	readonly kind: "claim" | "join";
	readonly token: string;
	/** The invitee's name the owner typed, to start "Your name" with. */
	readonly name?: string;
	/** The invite adds a device to an existing person, who keeps their name. */
	readonly forPerson: boolean;
	/** The app route to open once signed in (Remote control's chat), always one of the app's own. */
	readonly route?: string;
}

/** Where the page goes once it knows who it is. */
export type AccessBoot =
	| { readonly kind: "app" }
	| { readonly kind: "link"; readonly link: AccessLink; readonly who: AccessWhoami }
	| { readonly kind: "locked"; readonly who: AccessWhoami };

const LINK_NAME_KEY = "name";
const LINK_DEVICE_KEY = "device";
const LINK_ROUTE_KEY = "to";

/** Reads a claim or join link's fragment and removes it from the address, so the token is not kept. */
export function takeAccessLink(location: Pick<Location, "pathname" | "hash">): AccessLink | null {
	const kind =
		location.pathname === CLAIM_PATH ? "claim" : location.pathname === JOIN_PATH ? "join" : null;
	if (!kind) return null;
	const fragment = new URLSearchParams(location.hash.replace(/^#/, ""));
	const token = fragment.get(ACCESS_LINK_TOKEN_KEY);
	if (!token) return null;
	const name = fragment.get(LINK_NAME_KEY);
	const route = fragment.get(LINK_ROUTE_KEY);
	return {
		kind,
		token,
		...(name ? { name } : {}),
		forPerson: fragment.get(LINK_DEVICE_KEY) === "1",
		...(isAppRoute(route) ? { route } : {}),
	};
}

/** The link a joining device opens: the token in the fragment, which never reaches the host. */
export function inviteLink(
	origin: string,
	token: string,
	options: { name?: string; forPerson?: boolean; route?: string } = {},
): string {
	const fragment = new URLSearchParams({ [ACCESS_LINK_TOKEN_KEY]: token });
	if (options.name) fragment.set(LINK_NAME_KEY, options.name);
	if (options.forPerson) fragment.set(LINK_DEVICE_KEY, "1");
	if (isAppRoute(options.route)) fragment.set(LINK_ROUTE_KEY, options.route);
	return `${origin}${JOIN_PATH}#${fragment.toString()}`;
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

/** Signs this browser in with the key it holds for the host; false when it holds none or the host forgot it. */
export async function signInWithStoredKey(who: AccessWhoami): Promise<boolean> {
	const key = await storedDeviceKey(who.hostId);
	if (!key) return false;
	try {
		const { challenge } = await fetchChallenge();
		await postAccess<AccessSignedIn>(
			"session",
			await sessionRequest(key, who.hostPublicKey, challenge),
		);
		return true;
	} catch (error) {
		const transient =
			error instanceof AccessRequestError &&
			(error.code === "unreachable" || error.code === "rate-limited");
		if (transient) throw error;
		return false;
	}
}

/** Before the app connects: who this page is, signed in by its device key if it can be; see the SPEC. */
export async function bootAccess(): Promise<AccessBoot> {
	const link = takeAccessLink(location);
	if (link) history.replaceState(history.state, "", location.pathname);
	const ownerToken = takeOwnerToken();
	let who: AccessWhoami;
	try {
		who = await fetchWhoami(ownerToken);
		if (who.principal.kind === "anonymous" && (await signInWithStoredKey(who))) {
			who = await fetchWhoami();
		}
	} catch {
		return { kind: "app" };
	}
	if (who.principal.kind !== "anonymous") {
		if (link) history.replaceState(history.state, "", link.route ?? "/");
		return { kind: "app" };
	}
	return link ? { kind: "link", link, who } : { kind: "locked", who };
}

/** Called each time the app's connection drops: signs in again after a host restart, or locks the page. */
export async function recheckAccess(onLocked: () => void): Promise<void> {
	let who: AccessWhoami;
	try {
		who = await fetchWhoami();
		if (who.principal.kind !== "anonymous") return;
		if (await signInWithStoredKey(who)) return;
	} catch {
		return;
	}
	onLocked();
}
