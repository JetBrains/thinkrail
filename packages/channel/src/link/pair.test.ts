import { expect, test } from "bun:test";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToBase64Url, hostFingerprintOfDigest, hostIdOfDigest } from "@thinkrail/contracts";
import { type TestIdentity, testIdentity } from "../fixtures/identity";
import { pairDevice } from "./pair";

interface HostNames {
	readonly hostId: string;
	readonly fingerprint: string;
}

const digestOf = ({ keys }: TestIdentity): Uint8Array => sha256(keys.signingPublicKey);

const namesOf = (host: TestIdentity): HostNames => ({
	hostId: hostIdOfDigest(digestOf(host)),
	fingerprint: hostFingerprintOfDigest(digestOf(host)),
});

/** Claims a host that proves its own key and answers whoami with `names`. */
function pair(
	host: TestIdentity,
	names: HostNames,
	{ signal, onRequest }: { signal?: AbortSignal; onRequest?: (pathname: string) => void } = {},
) {
	const posted: string[] = [];
	const answers: Record<string, unknown> = {
		"/access/whoami": {
			...names,
			hostName: "work-server",
			hostPublicKey: bytesToBase64Url(host.keys.signingPublicKey),
			channelPublicKey: bytesToBase64Url(host.keys.staticPublicKey),
			channelBinding: bytesToBase64Url(host.keys.binding),
		},
		"/access/challenge": { challenge: bytesToBase64Url(new Uint8Array(32)) },
		"/access/claim": {},
	};
	const paired = pairDevice({
		claimUrl: `https://host.example/claim#k=token&fp=${bytesToBase64Url(digestOf(host))}`,
		deviceKey: {
			publicKey: bytesToBase64Url(new Uint8Array(32)),
			sign: async () => new Uint8Array(64),
		},
		names: { personName: "Olivia", deviceName: "Laptop" },
		...(signal ? { signal } : {}),
		fetch: Object.assign(
			async (input: string | URL | Request, init?: RequestInit) => {
				const { pathname } = new URL(String(input));
				onRequest?.(pathname);
				init?.signal?.throwIfAborted();
				if (init?.method === "POST") posted.push(pathname);
				return Response.json(answers[pathname]);
			},
			{ preconnect: fetch.preconnect },
		),
	});
	return { paired, posted };
}

test("a paired host's id and fingerprint are the ones of the key the link names", async () => {
	const host = await testIdentity();
	expect(await pair(host, namesOf(host)).paired).toMatchObject(namesOf(host));
});

test("a host that answers with another host's id or fingerprint is refused before anything is posted", async () => {
	const good = await testIdentity();
	const bad = await testIdentity();
	for (const names of [
		{ ...namesOf(bad), hostId: namesOf(good).hostId },
		{ ...namesOf(bad), fingerprint: namesOf(good).fingerprint },
	]) {
		const { paired, posted } = pair(bad, names);
		await expect(paired).rejects.toMatchObject({ code: "identity_mismatch" });
		expect(posted).toEqual([]);
	}
});

test("a cancel before the claim is sent claims nothing; after that the claim is kept", async () => {
	const host = await testIdentity();
	const cancelledAt = (at: string) => {
		const controller = new AbortController();
		return pair(host, namesOf(host), {
			signal: controller.signal,
			onRequest: (pathname) => {
				if (pathname === at) controller.abort(new Error("cancelled"));
			},
		});
	};
	const early = cancelledAt("/access/challenge");
	await expect(early.paired).rejects.toThrow("cancelled");
	expect(early.posted).toEqual([]);
	expect(await cancelledAt("/access/claim").paired).toMatchObject(namesOf(host));
});
