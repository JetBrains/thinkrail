import { afterEach, describe, expect, test } from "bun:test";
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
import { bootAccess, inviteLink, linkOrigin, recheckAccess, takeAccessLink } from "./boot";
import { type DeviceKey, indexedDbKeyStore, setDeviceKeyStore } from "./deviceKey";
import { deviceNameGuess, plainDeviceName } from "./deviceName";
import { accessErrorKey, claimHost, requestJoin, signInAfterJoin } from "./linkFlows";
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

test("a claim or join is sent once; signing in with its key after it can be tried again alone", async () => {
	const key = await newKey();
	setDeviceKeyStore({ load: async () => key, keep: async () => key });
	Object.defineProperty(globalThis, "indexedDB", { value: {}, configurable: true });
	const realFetch = globalThis.fetch;
	const posted: string[] = [];
	let dropped = 0;
	globalThis.fetch = Object.assign(
		async (input: string | URL | Request, init?: RequestInit) => {
			const route = String(input).replace(/^.*\/access\//, "");
			if (init?.method === "POST") posted.push(route);
			if (route === "session" && dropped++ === 0) throw new TypeError("connection lost");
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
		expect(posted).toEqual(["claim", "join"]);
		await expect(signInAfterJoin(who)).rejects.toMatchObject({ code: "unreachable" });
		await signInAfterJoin(who);
		expect(posted).toEqual(["claim", "join", "session", "session"]);
	} finally {
		globalThis.fetch = realFetch;
		Reflect.deleteProperty(globalThis, "indexedDB");
		setDeviceKeyStore(indexedDbKeyStore);
	}
});

describe("a signed-in person opens a link", () => {
	const shared = { kind: "session", id: "chat-1" } as const;
	const olya = {
		kind: "person",
		name: "Olya",
		role: null,
		grants: [{ role: "prompter", scope: shared }],
	} as const satisfies AccessWhoami["principal"];
	const restore: (() => void)[] = [];
	afterEach(() => {
		for (const undo of restore.splice(0).reverse()) undo();
	});

	/** Opens a share link to `chat` as `principal`; the host answers the join with `join`. */
	async function open(
		principal: AccessWhoami["principal"],
		chat: string,
		join: Response,
		options: { forPerson?: boolean; route?: string } = { route: chatRoute("p", "w", chat) },
		host: { fromTailnet?: true; knowsKey?: boolean; key?: null } = {},
	) {
		const key = await newKey();
		let kept: DeviceKey | null = host.key === null ? null : key;
		setDeviceKeyStore({
			load: async () => kept,
			keep: async (_hostId, made) => {
				kept ??= made;
				return kept;
			},
		});
		const savedFetch = globalThis.fetch;
		const hostPublicKey = key32(1);
		const link = new URL(
			inviteLink(
				"https://box",
				"share-token",
				(await keyFingerprintOf(hostPublicKey)) ?? "",
				options,
			),
		);
		const posted: string[] = [];
		const opened: string[] = [];
		const who: AccessWhoami = {
			hostId: "abcdefghijklmnop",
			fingerprint: "ABCD EF01 2345 6789",
			hostName: "devbox",
			hostPublicKey,
			channelPublicKey: key32(3),
			channelBinding: "",
			protocolVersion: 1,
			publicUrls: [],
			principal,
			...(host.fromTailnet ? { fromTailnet: true } : {}),
		};
		let signedIn = false;
		const answer = (route: string) => {
			if (route === "whoami") {
				if (!signedIn) return Response.json(who);
				const { fromTailnet: _, ...device } = who;
				return Response.json({ ...device, principal: { ...principal, name: "Device" } });
			}
			if (route === "session") {
				signedIn = host.knowsKey !== false;
				return signedIn
					? Response.json({ principal })
					: Response.json({ error: "unknown-device" }, { status: 401 });
			}
			if (route === "challenge") return Response.json({ challenge: key32(2) });
			return join;
		};
		const define = (name: string, value: unknown) => {
			const before = Object.getOwnPropertyDescriptor(globalThis, name);
			Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
			restore.push(() =>
				before
					? Object.defineProperty(globalThis, name, before)
					: Reflect.deleteProperty(globalThis, name),
			);
		};
		define("indexedDB", {});
		define("location", link);
		define("history", {
			state: null,
			replaceState: (_s: unknown, _t: string, to: string) => opened.push(to),
		});
		globalThis.fetch = Object.assign(
			async (input: string | URL | Request, init?: RequestInit) => {
				const route = String(input).replace(/^.*\/access\//, "");
				if (init?.method === "POST") posted.push(route);
				return answer(route);
			},
			{ preconnect: savedFetch.preconnect },
		);
		restore.push(() => {
			globalThis.fetch = savedFetch;
			setDeviceKeyStore(indexedDbKeyStore);
		});
		const boot = await bootAccess();
		return { boot, posted, opened: opened.at(-1) };
	}

	const refused = (error: string) => Response.json({ error }, { status: 404 });

	test("a new share is asked for as them, and waits for the owner", async () => {
		const pending = Response.json({ status: "pending", joinId: "j1", expiresAt: 1 });
		const { boot, posted } = await open(olya, "chat-2", pending);
		expect(posted).toEqual(["join"]);
		expect(boot).toMatchObject({ kind: "link", share: { status: "pending", joinId: "j1" } });
	});

	test("a share that needs no approval opens its chat", async () => {
		const { boot, opened } = await open(olya, "chat-2", Response.json({ status: "joined" }));
		expect(boot.kind).toBe("app");
		expect(opened).toBe(chatRoute("p", "w", "chat-2"));
	});

	test("a used link says so, but still leads to a chat they already have", async () => {
		expect((await open(olya, "chat-2", refused("unknown-token"))).boot).toMatchObject({
			kind: "link",
			share: { status: "refused", error: "access.error.unknownToken" },
		});
		const { boot, opened } = await open(olya, "chat-1", refused("unknown-token"));
		expect(boot.kind).toBe("app");
		expect(opened).toBe(chatRoute("p", "w", "chat-1"));
	});

	test("a link that could not be asked for says so, even over a chat they already have", async () => {
		for (const [answer, error] of [
			[Response.error(), "access.error.unreachable"],
			[Response.json({ error: "rate-limited" }, { status: 429 }), "access.error.rateLimited"],
		] as const) {
			expect((await open(olya, "chat-1", answer)).boot).toMatchObject({
				kind: "link",
				share: { status: "refused", error },
			});
		}
	});

	test("a browser known by its tailnet login alone signs in as the device it was paired as", async () => {
		const viewer = { kind: "person", name: "Olya", role: "viewer" } as const;
		const plain = {};
		const paired = await open(viewer, "chat-1", refused("expired"), plain, { fromTailnet: true });
		expect(paired.posted).toEqual(["session"]);
		expect(paired.boot).toMatchObject({ kind: "app", who: { principal: { name: "Device" } } });

		const forgotten = { fromTailnet: true, knowsKey: false } as const;
		const stranger = await open(viewer, "chat-1", refused("expired"), plain, forgotten);
		expect(stranger.boot).toMatchObject({ kind: "app", who: { principal: { name: "Olya" } } });
		expect(await recheckAccess()).toEqual({ kind: "known" });
		expect(stranger.posted).toEqual(["session", "session"]);

		const device = await open(viewer, "chat-1", refused("expired"), plain);
		await recheckAccess();
		expect(device.posted).toEqual([]);
	});

	test("a page known without a device key opens a share and keeps no key the host never added", async () => {
		const viewer = { kind: "person", name: "Olya", role: "viewer" } as const;
		const route = { route: chatRoute("p", "w", "chat-1") };
		const keyless = { fromTailnet: true, key: null } as const;
		const joined = Response.json({ status: "joined" });
		const { boot, posted } = await open(viewer, "chat-1", joined, route, keyless);
		expect(boot.kind).toBe("app");
		expect(await recheckAccess()).toEqual({ kind: "known" });
		expect(posted.filter((sent) => sent === "session")).toEqual([]);
	});

	test("an owner, a host invite and a device link ask for nothing", async () => {
		const joined = () => Response.json({ status: "joined" });
		const owner = { kind: "person", name: "Olivia", role: "owner" } as const;
		expect((await open(owner, "chat-2", joined())).posted).toEqual([]);
		expect((await open(olya, "chat-2", joined(), {})).posted).toEqual([]);
		const device = { forPerson: true, route: chatRoute("p", "w", "chat-2") };
		expect((await open(olya, "chat-2", joined(), device)).posted).toEqual([]);
	});
});

test("a page told to wait before signing in tries again, and keeps the link it was opened with", async () => {
	const realFetch = globalThis.fetch;
	const answers = [
		Response.json({ error: "rate-limited" }, { status: 429 }),
		Response.json({
			hostId: "abcdefghijklmnop",
			hostPublicKey: key32(1),
			principal: { kind: "anonymous", role: null },
		}),
	];
	globalThis.fetch = Object.assign(async () => answers.shift() ?? Response.error(), {
		preconnect: realFetch.preconnect,
	});
	const page = new URL("https://team.example/join#k=link-token");
	Object.defineProperties(globalThis, {
		location: { value: page, configurable: true },
		history: { value: { state: null, replaceState: () => {} }, configurable: true },
	});
	try {
		let waits = 0;
		const boot = await bootAccess((holdsLink) => {
			expect(holdsLink).toBe(true);
			waits += 1;
			page.hash = "";
			return Promise.resolve();
		});
		expect(waits).toBe(1);
		expect(boot).toMatchObject({ kind: "link", link: { token: "link-token" } });
		expect(await bootAccess((holdsLink) => (holdsLink ? Promise.resolve() : null))).toEqual({
			kind: "app",
		});
	} finally {
		globalThis.fetch = realFetch;
		Reflect.deleteProperty(globalThis, "location");
		Reflect.deleteProperty(globalThis, "history");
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
	expect(plainDeviceName(mac)).toBe("Chrome · macOS");
	expect(plainDeviceName("curl/8")).toBe("Browser");
	expect(accessErrorKey(new AccessRequestError("expired"))).toBe("access.error.expired");
	expect(accessErrorKey(new AccessRequestError("unknown-token"))).toBe("access.error.unknownToken");
	expect(accessErrorKey(new Error("boom"))).toBe("access.error.failed");
});
