import { afterEach, expect, test } from "bun:test";
import { createHash, createPrivateKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { type AcmeError, createAcmeClient, type Http01Responder, jwkThumbprint } from "./acme";
import { createCsr } from "./csr";
import type { CertificateIdentifier } from "./identifiers";
import { type FakeAcme, type FakeAcmeOptions, startFakeAcme } from "./testAcme";

const IDENTIFIERS: CertificateIdentifier[] = [{ type: "ip", value: "203.0.113.10" }];
const servers: FakeAcme[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function setup(options: Partial<FakeAcmeOptions> = {}) {
	const published = new Map<string, string>();
	const http01: Http01Responder = {
		provide: (token, value) => published.set(token, value),
		withdraw: (token) => published.delete(token),
	};
	const fake = startFakeAcme({
		fetchChallenge: async (token) => published.get(token) ?? null,
		...options,
	});
	servers.push(fake);
	const accountKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
	const sleeps: number[] = [];
	const client = createAcmeClient({
		accountKey,
		sleep: async (ms) => {
			sleeps.push(ms);
		},
	});
	const certificateKeys = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const obtain = (profile?: string) =>
		client.obtainCertificate({
			directoryUrl: fake.directoryUrl,
			identifiers: IDENTIFIERS,
			...(profile === undefined ? {} : { profile }),
			csr: createCsr(IDENTIFIERS, certificateKeys),
			http01,
		});
	return { fake, obtain, published, sleeps, accountKey, certificateKeys };
}

async function failure(promise: Promise<unknown>): Promise<AcmeError> {
	try {
		await promise;
	} catch (error) {
		return error as AcmeError;
	}
	throw new Error("expected the ACME order to fail");
}

test("obtains a PEM chain through account, profiled order, http-01, finalize and download", async () => {
	const { fake, obtain, published, sleeps, certificateKeys } = setup({
		profiles: ["classic", "shortlived"],
	});
	const chain = await obtain("shortlived");

	const leaf = new X509Certificate(chain);
	expect(leaf.checkIP("203.0.113.10")).toBe("203.0.113.10");
	expect(
		leaf.checkPrivateKey(
			createPrivateKey(certificateKeys.privateKey.export({ type: "pkcs8", format: "pem" })),
		),
	).toBe(true);
	expect(chain.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
	expect(fake.orders).toEqual([{ identifiers: IDENTIFIERS, profile: "shortlived" }]);
	expect(fake.requests).toEqual([
		"new-account",
		"new-order",
		"authz",
		"challenge",
		"authz",
		"authz",
		"order",
		"finalize",
		"order",
		"order",
		"cert",
	]);
	expect(sleeps).toEqual([1000, 1000]);
	expect(published.size).toBe(0);
});

test("sends no profile the directory does not list", async () => {
	const { fake, obtain } = setup({ profiles: ["classic"] });
	await obtain("shortlived");
	expect(fake.orders[0]?.profile).toBeUndefined();
});

test("retries a badNonce once with the nonce the error carried", async () => {
	let refusals = 1;
	const { fake, obtain } = setup({
		fail: (endpoint) =>
			endpoint === "new-order" && refusals-- > 0 ? { status: 400, type: "badNonce" } : null,
	});
	await obtain();
	expect(fake.requests.filter((endpoint) => endpoint === "new-order")).toHaveLength(2);
});

test("a second badNonce fails with the step's reason", async () => {
	const { obtain } = setup({
		fail: (endpoint) => (endpoint === "new-order" ? { status: 400, type: "badNonce" } : null),
	});
	const error = await failure(obtain());
	expect(error.code).toBe("TLS_ACME_FAILED");
	expect(error.reason).toBe("order");
});

test("rateLimited is reported as rate-limited with its Retry-After", async () => {
	const { obtain } = setup({
		fail: (endpoint) =>
			endpoint === "new-order" ? { status: 429, type: "rateLimited", retryAfter: "3600" } : null,
	});
	const error = await failure(obtain());
	expect(error.reason).toBe("rate-limited");
	expect(error.retryAfterMs).toBe(3_600_000);
});

test("a failed http-01 validation is a challenge failure and withdraws the token", async () => {
	const { obtain, published } = setup({ fetchChallenge: async () => "wrong" });
	const error = await failure(obtain());
	expect(error.reason).toBe("challenge");
	expect(error.message).toContain("key authorization mismatch");
	expect(published.size).toBe(0);
});

test.each([
	["new-account", "account"],
	["finalize", "finalize"],
	["cert", "download"],
] as const)("a problem at %s fails with reason %s", async (endpoint, reason) => {
	const { obtain } = setup({
		fail: (at) => (at === endpoint ? { status: 400, type: "malformed" } : null),
	});
	expect((await failure(obtain())).reason).toBe(reason);
});

test("an unreachable directory is a directory failure", async () => {
	const client = createAcmeClient({
		accountKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
		fetch: async () => {
			throw new Error("connection refused");
		},
	});
	const error = await failure(
		client.obtainCertificate({
			directoryUrl: "https://acme.invalid/directory",
			identifiers: IDENTIFIERS,
			csr: new Uint8Array(),
			http01: { provide() {}, withdraw() {} },
		}),
	);
	expect(error.reason).toBe("directory");
	expect(error.message).toContain("connection refused");
});

test("the account thumbprint is the RFC 7638 hash of the ordered public members", () => {
	const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
	const { x, y } = key.export({ format: "jwk" });
	const canonical = `{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`;
	expect(jwkThumbprint(key)).toBe(createHash("sha256").update(canonical).digest("base64url"));
});
