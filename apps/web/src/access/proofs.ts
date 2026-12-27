import {
	type AccessClaimRequest,
	type AccessGatewayJoinRequest,
	type AccessJoinRequest,
	type AccessSessionRequest,
	base64UrlToBytes,
	bytesToBase64Url,
	claimTranscript,
	gatewayJoinTranscript,
	joinCode,
	joinCodeInput,
	joinTranscript,
	sessionTranscript,
	tokenMacInput,
} from "@thinkrail/contracts";
import type { DeviceKey } from "./deviceKey";

const encoder = new TextEncoder();

async function signed(key: DeviceKey, transcript: Uint8Array<ArrayBuffer>): Promise<string> {
	const signature = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, transcript);
	return bytesToBase64Url(new Uint8Array(signature));
}

/** base64url(SHA-256(raw key)): the host fingerprint a claim or invite link carries. */
export async function keyFingerprintOf(publicKey: string): Promise<string | null> {
	const raw = base64UrlToBytes(publicKey);
	if (!raw) return null;
	return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)));
}

/** base64url(SHA-256(token)): the only form of a link token the host receives. */
export async function tokenIdOf(token: string): Promise<string> {
	return bytesToBase64Url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))),
	);
}

async function tokenMac(
	token: string,
	devicePublicKey: string,
	challenge: string,
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign("HMAC", key, tokenMacInput(devicePublicKey, challenge));
	return bytesToBase64Url(new Uint8Array(mac));
}

export async function sessionRequest(
	key: DeviceKey,
	hostPublicKey: string,
	challenge: string,
): Promise<AccessSessionRequest> {
	return {
		devicePublicKey: key.publicKey,
		challenge,
		signature: await signed(key, sessionTranscript(hostPublicKey, challenge)),
	};
}

export async function claimRequest(
	key: DeviceKey,
	hostPublicKey: string,
	challenge: string,
	token: string,
	names: { personName: string; deviceName: string },
): Promise<AccessClaimRequest> {
	const tokenId = await tokenIdOf(token);
	return {
		tokenId,
		challenge,
		devicePublicKey: key.publicKey,
		...names,
		signature: await signed(key, claimTranscript(hostPublicKey, challenge, tokenId)),
		mac: await tokenMac(token, key.publicKey, challenge),
	};
}

export async function joinRequest(
	key: DeviceKey,
	hostPublicKey: string,
	challenge: string,
	token: string,
	names: { personName?: string; deviceName: string },
): Promise<{ request: AccessJoinRequest; code: string }> {
	const inviteId = await tokenIdOf(token);
	const digest = await crypto.subtle.digest(
		"SHA-256",
		joinCodeInput(hostPublicKey, challenge, inviteId, key.publicKey),
	);
	return {
		request: {
			inviteId,
			challenge,
			devicePublicKey: key.publicKey,
			deviceName: names.deviceName,
			...(names.personName ? { personName: names.personName } : {}),
			signature: await signed(key, joinTranscript(hostPublicKey, challenge, inviteId)),
			mac: await tokenMac(token, key.publicKey, challenge),
		},
		code: joinCode(new Uint8Array(digest)),
	};
}

/** A gateway person's join: no device key, the invite token's MAC over `gatewayJoinTranscript`, whose hash is the code. */
export async function gatewayJoinRequest(
	hostPublicKey: string,
	challenge: string,
	token: string,
	personName: string | undefined,
): Promise<{ request: AccessGatewayJoinRequest; code: string }> {
	const inviteId = await tokenIdOf(token);
	const transcript = gatewayJoinTranscript(hostPublicKey, challenge, inviteId);
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const mac = await crypto.subtle.sign("HMAC", key, transcript);
	const digest = await crypto.subtle.digest("SHA-256", transcript);
	return {
		request: {
			inviteId,
			challenge,
			...(personName ? { personName } : {}),
			mac: bytesToBase64Url(new Uint8Array(mac)),
		},
		code: joinCode(new Uint8Array(digest)),
	};
}

/** Whether a link token is plausible before any request is made. */
export function isLinkToken(token: string): boolean {
	const bytes = base64UrlToBytes(token);
	return bytes !== null && bytes.length >= 16;
}
