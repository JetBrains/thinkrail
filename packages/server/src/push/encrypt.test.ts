import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { encryptAes128gcm, MAX_WEB_PUSH_PLAINTEXT } from "./encrypt";
import { createTestReceiver, decryptAes128gcm } from "./testReceiver";

const octets = (base64url: string): Buffer =>
	Buffer.from(base64url.replace(/\s/g, ""), "base64url");

const RFC8291 = {
	plaintext: octets("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
	asPrivate: octets("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
	uaPublic: octets(
		"BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	),
	uaPrivate: octets("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"),
	salt: octets("DGv6ra1nlYgDCS1FRnbzlw"),
	authSecret: octets("BTBZMqHH6r4Tts7J_aSIgg"),
	header: octets(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z 9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
		mlMoZIIgDll6e3vCYLocInmYWAmS6Tlz AC8wEqKK6PBru3jl7A8`),
	ciphertext: octets(`8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd irN6GcG7sFz1y1sqLgVi1VhjVkHsUoEs
		bI_0LpXMuGvnzQ`),
	body: octets(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
		mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT
		pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`),
};

test("the RFC 8291 Appendix A example encrypts to the exact published octets", () => {
	const body = encryptAes128gcm(
		RFC8291.plaintext,
		{ publicKey: RFC8291.uaPublic, authSecret: RFC8291.authSecret },
		{ privateKey: RFC8291.asPrivate, salt: RFC8291.salt },
	);

	expect(body.subarray(0, 86).toString("hex")).toBe(RFC8291.header.toString("hex"));
	expect(body.subarray(86).toString("hex")).toBe(RFC8291.ciphertext.toString("hex"));
	expect(body.toString("hex")).toBe(RFC8291.body.toString("hex"));
	expect(body.length).toBe(144);
});

test("the receiver decrypts the RFC 8291 example with its private key", () => {
	expect(decryptAes128gcm(RFC8291.body, RFC8291.uaPrivate, RFC8291.authSecret)).toEqual(
		RFC8291.plaintext,
	);
});

test("every message gets a fresh sender key and salt and round-trips to the receiver", () => {
	const receiver = createTestReceiver("https://push.example.net/sub");
	const publicKey = octets(receiver.subscription.keys.p256dh);
	const authSecret = octets(receiver.subscription.keys.auth);
	const plaintext = randomBytes(MAX_WEB_PUSH_PLAINTEXT);

	const first = encryptAes128gcm(plaintext, { publicKey, authSecret });
	const second = encryptAes128gcm(plaintext, { publicKey, authSecret });

	expect(first.length).toBe(4096);
	expect(first.readUInt32BE(16)).toBe(4096);
	expect(first.subarray(0, 86).equals(second.subarray(0, 86))).toBe(false);
	expect(receiver.decrypt(first)).toEqual(plaintext);
	expect(receiver.decrypt(second)).toEqual(plaintext);
	expect(receiver.decrypt(encryptAes128gcm(new Uint8Array(), { publicKey, authSecret }))).toEqual(
		Buffer.alloc(0),
	);
});

test("a payload beyond one 4096-octet push body is refused", () => {
	const receiver = createTestReceiver("https://push.example.net/sub");
	expect(() =>
		encryptAes128gcm(new Uint8Array(MAX_WEB_PUSH_PLAINTEXT + 1), {
			publicKey: octets(receiver.subscription.keys.p256dh),
			authSecret: octets(receiver.subscription.keys.auth),
		}),
	).toThrow(RangeError);
});
