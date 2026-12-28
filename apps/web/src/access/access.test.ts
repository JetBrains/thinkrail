import { expect, test } from "bun:test";
import {
	type AccessWhoami,
	base64UrlToBytes,
	bytesToBase64Url,
	chatRoute,
	gatewayJoinTranscript,
	joinCode,
	joinTranscript,
	sessionTranscript,
	tokenMacInput,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { AccessRequestError } from "./api";
import { inviteLink, linkOrigin, takeAccessLink } from "./boot";
import { type DeviceKey, indexedDbKeyStore, setDeviceKeyStore } from "./deviceKey";
import { deviceNameGuess } from "./deviceName";
import { accessErrorKey, claimHost, requestJoin } from "./linkFlows";
import {
	gatewayJoinRequest,
	joinRequest,
	keyFingerprintOf,
	sessionRequest,
	tokenIdOf,
} from "./proofs";

const key32 = (fill: number) => bytesToBase64Url(new Uint8Array(32).fill(fill));

async function newKey(): Promise<DeviceKey & { verifyKey: CryptoKey }> {
	const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	return {
		privateKey: pair.privateKey,
		publicKey: bytesToBase64Url(raw),
		verifyKey: pair.publicKey,
	};
}

const bytes = (text: string): Uint8Array<ArrayBuffer> => {
	const decoded = base64UrlToBytes(text);
	if (!decoded) throw new Error("not base64url");
	return decoded;
};

test("an invite link carries its token, host fingerprint, name and device flag in the fragment only", () => {
	const link = inviteLink("https://host.example", "tok_en-123", "fp_1", {
		name: "Olya",
		forPerson: true,
	});
	const url = new URL(link);
	expect(`${url.origin}${url.pathname}${url.search}`).toBe("https://host.example/join");
	expect(takeAccessLink(url)).toEqual({
		kind: "join",
		token: "tok_en-123",
		fingerprint: "fp_1",
		name: "Olya",
		forPerson: true,
	});
	expect(takeAccessLink({ pathname: "/claim", hash: "#k=abc" })).toEqual({
		kind: "claim",
		token: "abc",
		fingerprint: null,
		forPerson: false,
	});
	expect(takeAccessLink({ pathname: "/join", hash: "" })).toBeNull();
	expect(takeAccessLink({ pathname: "/", hash: "#k=abc" })).toBeNull();
});

test("a Remote control link carries the chat to open, and only an app route survives", () => {
	const route = chatRoute("p1", "w1", "s 1");
	const link = inviteLink("https://host.example", "tok", "fp_1", { forPerson: true, route });
	const url = new URL(link);
	expect(url.hash).not.toContain("#/v1");
	expect(takeAccessLink(url)).toEqual({
		kind: "join",
		token: "tok",
		fingerprint: "fp_1",
		forPerson: true,
		route,
	});
	for (const hostile of ["https://evil.example/", "//evil.example/", "/join#k=x"]) {
		const fragment = new URLSearchParams({ k: "tok", fp: "fp_1", to: hostile });
		expect(takeAccessLink({ pathname: "/join", hash: `#${fragment}` })).toEqual({
			kind: "join",
			token: "tok",
			fingerprint: "fp_1",
			forPerson: false,
		});
		expect(
			new URL(inviteLink("https://host.example", "tok", "fp_1", { route: hostile })).hash,
		).toBe("#k=tok&fp=fp_1");
	}
});

test("a link opens on a public URL of the host unless the page is already on one", () => {
	const urls = ["https://203.0.113.7", "https://host.example"];
	expect(linkOrigin("http://localhost:24242", urls)).toBe("https://203.0.113.7");
	expect(linkOrigin("https://host.example", urls)).toBe("https://host.example");
	expect(linkOrigin("http://localhost:24242", [])).toBe("http://localhost:24242");
});

test("a link's fingerprint is the SHA-256 of the host's raw key, as the host computes it", async () => {
	const hostPublicKey = key32(7);
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(hostPublicKey)));
	expect(await keyFingerprintOf(hostPublicKey)).toBe(bytesToBase64Url(digest));
	expect(await keyFingerprintOf("not base64url!")).toBeNull();
});

test("proofs sign the shared transcripts and MAC with the link token", async () => {
	const key = await newKey();
	const hostPublicKey = key32(1);
	const challenge = key32(2);
	const session = await sessionRequest(key, hostPublicKey, challenge);
	expect(
		await crypto.subtle.verify(
			{ name: "Ed25519" },
			key.verifyKey,
			bytes(session.signature),
			sessionTranscript(hostPublicKey, challenge),
		),
	).toBe(true);

	const token = "invite-token-for-the-test";
	const { request, code } = await joinRequest(key, hostPublicKey, challenge, token, {
		personName: "Olya",
		deviceName: "Phone",
	});
	expect(request.inviteId).toBe(await tokenIdOf(token));
	expect(
		await crypto.subtle.verify(
			{ name: "Ed25519" },
			key.verifyKey,
			bytes(request.signature),
			joinTranscript(hostPublicKey, challenge, request.inviteId),
		),
	).toBe(true);
	const macKey = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	expect(
		await crypto.subtle.verify(
			"HMAC",
			macKey,
			bytes(request.mac),
			tokenMacInput(key.publicKey, challenge),
		),
	).toBe(true);
	expect(code).toMatch(/^\d{6}$/);
});

test("a claim and a join without approval both end with the browser signed in by its key", async () => {
	const key = await newKey();
	setDeviceKeyStore({ load: async () => key, keep: async () => key });
	Object.defineProperty(globalThis, "indexedDB", { value: {}, configurable: true });
	const realFetch = globalThis.fetch;
	const posted: string[] = [];
	globalThis.fetch = Object.assign(
		async (input: string | URL | Request, init?: RequestInit) => {
			const route = String(input).replace(/^.*\/access\//, "");
			if (init?.method === "POST") posted.push(route);
			return Response.json(route === "challenge" ? { challenge: key32(2) } : { status: "joined" });
		},
		{ preconnect: realFetch.preconnect },
	);
	try {
		const who: AccessWhoami = {
			hostId: "abcdefghijklmnop",
			fingerprint: "ABCD EF01 2345 6789",
			hostName: "devbox",
			hostPublicKey: key32(1),
			channelPublicKey: key32(3),
			channelBinding: "",
			protocolVersion: 1,
			publicUrls: [],
			principal: { kind: "anonymous", role: null },
		};
		const link = { token: "link-token", fingerprint: null, forPerson: false } as const;
		const names = { personName: "Olivia", deviceName: "Phone" };
		await claimHost(who, { ...link, kind: "claim" }, names);
		expect(await requestJoin(who, { ...link, kind: "join" }, names)).toEqual({ status: "joined" });
		expect(posted).toEqual(["claim", "session", "join", "session"]);
	} finally {
		globalThis.fetch = realFetch;
		Reflect.deleteProperty(globalThis, "indexedDB");
		setDeviceKeyStore(indexedDbKeyStore);
	}
});

test("a gateway person's join carries no device key: the token MACs the gateway transcript, whose hash is the code", async () => {
	const hostPublicKey = key32(3);
	const challenge = key32(4);
	const token = "share-token-for-the-test";
	const { request, code } = await gatewayJoinRequest(hostPublicKey, challenge, token, "Dana");
	expect(Object.keys(request).sort()).toEqual(["challenge", "inviteId", "mac", "personName"]);
	expect(request.inviteId).toBe(await tokenIdOf(token));
	const transcript = gatewayJoinTranscript(hostPublicKey, challenge, request.inviteId);
	const macKey = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	expect(await crypto.subtle.verify("HMAC", macKey, bytes(request.mac), transcript)).toBe(true);
	expect(code).toBe(joinCode(new Uint8Array(await crypto.subtle.digest("SHA-256", transcript))));
	expect(
		(await gatewayJoinRequest(hostPublicKey, challenge, token, undefined)).request,
	).not.toHaveProperty("personName");
});

test("a device is named from its user agent, and refusals map to their words", () => {
	const mac =
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
	expect(deviceNameGuess(t, mac)).toBe("Chrome on macOS");
	expect(deviceNameGuess(t, "curl/8")).toBe("");
	expect(accessErrorKey(new AccessRequestError("expired"))).toBe("access.error.expired");
	expect(accessErrorKey(new AccessRequestError("unknown-token"))).toBe("access.error.unknownToken");
	expect(accessErrorKey(new Error("boom"))).toBe("access.error.failed");
});
