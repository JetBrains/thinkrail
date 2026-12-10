import { createDecipheriv, createECDH, type ECDH, hkdfSync, randomBytes } from "node:crypto";
import type { WebPushSubscription } from "./subscriptions";

export interface TestReceiver {
	subscription: WebPushSubscription;
	decrypt(body: Uint8Array): Buffer;
}

function hkdf(
	ikm: Uint8Array,
	salt: Uint8Array,
	info: string | Uint8Array,
	length: number,
): Buffer {
	return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

function decryptWith(ecdh: ECDH, body: Uint8Array, authSecret: Uint8Array): Buffer {
	const bytes = Buffer.from(body);
	const salt = bytes.subarray(0, 16);
	const recordSize = bytes.readUInt32BE(16);
	const keyIdLength = bytes.readUInt8(20);
	const senderPublic = bytes.subarray(21, 21 + keyIdLength);
	const record = bytes.subarray(21 + keyIdLength);
	if (record.length > recordSize) throw new Error("record exceeds the declared record size");

	const keyInfo = Buffer.concat([
		Buffer.from("WebPush: info\0"),
		ecdh.getPublicKey(),
		senderPublic,
	]);
	const ikm = hkdf(ecdh.computeSecret(senderPublic), authSecret, keyInfo, 32);
	const decipher = createDecipheriv(
		"aes-128-gcm",
		hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16),
		hkdf(ikm, salt, "Content-Encoding: nonce\0", 12),
	);
	decipher.setAuthTag(record.subarray(-16));
	const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
	let end = padded.length - 1;
	while (end >= 0 && padded[end] === 0) end--;
	if (padded[end] !== 0x02) throw new Error("the last record lacks the 0x02 padding delimiter");
	return padded.subarray(0, end);
}

/** The user agent's side of RFC 8291, for tests. */
export function decryptAes128gcm(
	body: Uint8Array,
	receiverPrivateKey: Uint8Array,
	authSecret: Uint8Array,
): Buffer {
	const ecdh = createECDH("prime256v1");
	ecdh.setPrivateKey(receiverPrivateKey);
	return decryptWith(ecdh, body, authSecret);
}

export function createTestReceiver(endpoint: string): TestReceiver {
	const ecdh = createECDH("prime256v1");
	ecdh.generateKeys();
	const authSecret = randomBytes(16);
	return {
		subscription: {
			endpoint,
			keys: {
				p256dh: ecdh.getPublicKey().toString("base64url"),
				auth: authSecret.toString("base64url"),
			},
		},
		decrypt: (body) => decryptWith(ecdh, body, authSecret),
	};
}
