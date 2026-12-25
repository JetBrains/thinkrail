import type {
	AccessJoinResult,
	AccessJoinStatus,
	AccessJoinStatusResult,
	AccessWhoami,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { AccessRequestError, fetchChallenge, postAccess } from "./api";
import type { AccessLink } from "./boot";
import { type DeviceKey, deviceKeyFor, newDeviceKey, storedDeviceKey } from "./deviceKey";
import { plainDeviceName } from "./deviceName";
import { accessEndpoint } from "./endpoint";
import { claimRequest, gatewayJoinRequest, joinRequest } from "./proofs";
import { signInWithStoredKey } from "./signIn";

export interface LinkNames {
	readonly personName?: string;
	readonly deviceName: string;
	/** The page is signed in and opens a share, rather than adding this device. */
	readonly signedIn?: true;
}

/** The words for a failed claim or join step. */
export function accessErrorKey(error: unknown): MessageKey {
	const code = error instanceof AccessRequestError ? error.code : null;
	switch (code) {
		case "unknown-token":
			return "access.error.unknownToken";
		case "expired":
			return "access.error.expired";
		case "already-claimed":
			return "access.error.alreadyClaimed";
		case "device-registered":
			return "access.error.deviceRegistered";
		case "rate-limited":
			return "access.error.rateLimited";
		case "unreachable":
			return "access.error.unreachable";
		case null:
			return error instanceof DOMException ? "access.error.noDeviceKey" : "access.error.failed";
		default:
			return "access.error.failed";
	}
}

export async function claimHost(
	who: AccessWhoami,
	link: AccessLink,
	names: LinkNames,
): Promise<void> {
	const key = await deviceKeyFor(who.hostId);
	const { challenge } = await fetchChallenge();
	await postAccess(
		"claim",
		await claimRequest(key, who.hostPublicKey, challenge, link.token, {
			personName: names.personName ?? "",
			deviceName: names.deviceName,
		}),
	);
}

export interface PendingShare {
	readonly status: "pending";
	readonly joinId: string;
	readonly code: string;
}
export type JoinStart = PendingShare | { readonly status: "joined" };

export async function requestJoin(
	who: AccessWhoami,
	link: AccessLink,
	names: LinkNames,
	ownKey?: DeviceKey,
): Promise<JoinStart> {
	const key = ownKey ?? (await deviceKeyFor(who.hostId));
	const { challenge } = await fetchChallenge();
	const { request, code } = await joinRequest(key, who.hostPublicKey, challenge, link.token, names);
	const result = await postAccess<AccessJoinResult>("join", request);
	return result.status === "pending"
		? { status: "pending", joinId: result.joinId, code }
		: { status: "joined" };
}

/** A team gateway's person joining another person's host: the gateway's signature is who they are, so no device key is made. */
export async function requestGatewayJoin(
	who: AccessWhoami,
	link: AccessLink,
	personName: string | undefined,
): Promise<JoinStart> {
	const { challenge } = await fetchChallenge();
	const { request, code } = await gatewayJoinRequest(
		who.hostPublicKey,
		challenge,
		link.token,
		personName,
	);
	const result = await postAccess<AccessJoinResult>("gateway-join", request);
	return result.status === "pending"
		? { status: "pending", joinId: result.joinId, code }
		: { status: "joined" };
}

/** A signed-in person opened a share link: the host knows who they are and adds no device, so a key made only for the proof is not kept. */
export async function requestShare(who: AccessWhoami, link: AccessLink): Promise<JoinStart> {
	if (who.gatewayGuest) return requestGatewayJoin(who, link, undefined);
	const deviceName = plainDeviceName(navigator.userAgent);
	const key = (await storedDeviceKey(who.hostId)) ?? (await newDeviceKey());
	return requestJoin(who, link, { deviceName, signedIn: true }, key);
}

export async function joinStatus(joinId: string): Promise<AccessJoinStatus> {
	return (await postAccess<AccessJoinStatusResult>("join-status", { joinId })).status;
}

/** After a claim, a join or an approval, none of which starts a session: signs in with the key it was made with. */
export async function signInAfterJoin(who: AccessWhoami): Promise<void> {
	if (!(await signInWithStoredKey(who))) throw new AccessRequestError("unknown-device");
}

/** Leaves the link page for the app, at the route the link named or home (the host's root, or the gateway's page), with the new session cookie. */
export function openApp(route = accessEndpoint().home): void {
	location.replace(route);
}

/** Boots the page again as whoever it is now, at the route it shows; a link page, whose link is spent, goes home. */
export function reopenPage(): void {
	if (location.pathname === accessEndpoint().home) location.reload();
	else openApp();
}
