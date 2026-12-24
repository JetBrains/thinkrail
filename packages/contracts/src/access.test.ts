import { expect, test } from "bun:test";
import {
	base64UrlToBytes,
	bytesToBase64Url,
	claimTranscript,
	hostFingerprintOfDigest,
	hostIdOfDigest,
	isAccessKey,
	joinCode,
	joinCodeInput,
	normalizeAccessName,
	normalizeTailnetLogin,
	sessionTranscript,
	tokenMacInput,
} from "./access";

const key = (fill: number) => bytesToBase64Url(new Uint8Array(32).fill(fill));

test("base64url round-trips and rejects padding, other alphabets and wrong lengths", () => {
	const bytes = new Uint8Array([0, 1, 250, 251, 252, 253, 254, 255]);
	expect(base64UrlToBytes(bytesToBase64Url(bytes))).toEqual(bytes);
	expect(base64UrlToBytes("ab+/")).toBeNull();
	expect(base64UrlToBytes("abc=")).toBeNull();
	expect(isAccessKey(key(7))).toBe(true);
	expect(isAccessKey(bytesToBase64Url(new Uint8Array(31)))).toBe(false);
});

test("transcripts are the purpose's domain followed by the raw 32-byte parts", () => {
	const session = sessionTranscript(key(1), key(2));
	const domain = new TextEncoder().encode("thinkrail/session/v1");
	expect(session.length).toBe(domain.length + 64);
	expect(session.subarray(0, domain.length)).toEqual(domain);
	expect(session[domain.length]).toBe(1);
	expect(session[domain.length + 32]).toBe(2);
	expect(claimTranscript(key(1), key(2), key(3)).length).toBe(
		new TextEncoder().encode("thinkrail/claim/v1").length + 96,
	);
	expect(tokenMacInput(key(4), key(5))).toEqual(
		new Uint8Array([...new Uint8Array(32).fill(4), ...new Uint8Array(32).fill(5)]),
	);
	expect(() => sessionTranscript("short", key(2))).toThrow();
	expect(joinCodeInput(key(1), key(2), key(3), key(4)).length).toBe(
		new TextEncoder().encode("thinkrail/join-code/v1").length + 128,
	);
});

test("the join code is six digits from the digest's first four bytes", () => {
	expect(joinCode(new Uint8Array([0, 0, 0, 7]))).toBe("000007");
	expect(joinCode(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toBe("967295");
	expect(() => joinCode(new Uint8Array(3))).toThrow();
});

test("a host's id and display fingerprint are cut from its key's digest", () => {
	const digest = Uint8Array.from({ length: 32 }, (_, index) => index * 8);
	expect(hostIdOfDigest(digest)).toBe("aaebagbafaydqqci");
	expect(hostFingerprintOfDigest(digest)).toBe("0008 1018 2028 3038");
	expect(() => hostIdOfDigest(new Uint8Array(9))).toThrow();
	expect(() => hostFingerprintOfDigest(new Uint8Array(7))).toThrow();
});

test("names are one trimmed line of at most 64 characters", () => {
	expect(normalizeAccessName("  Olya \n Lavrik ")).toBe("Olya Lavrik");
	expect(normalizeAccessName("")).toBeNull();
	expect(normalizeAccessName("x".repeat(65))).toBeNull();
	expect(normalizeAccessName("a\u0007b")).toBeNull();
	expect(normalizeAccessName(3)).toBeNull();
});

test("a tailnet login is keyed trimmed and lowercased, and refused with spaces or control characters", () => {
	expect(normalizeTailnetLogin("  Olya@Example.COM ")).toBe("olya@example.com");
	expect(normalizeTailnetLogin("olya@github")).toBe("olya@github");
	for (const value of ["", "   ", "two words", "tab\there", "x".repeat(257), 7, null]) {
		expect(normalizeTailnetLogin(value)).toBeNull();
	}
});
