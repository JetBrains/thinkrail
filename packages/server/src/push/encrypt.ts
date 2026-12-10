import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { P256_POINT_BYTES } from "./keys";

const SALT_BYTES = 16;
const RECORD_SIZE = 4096;
const PADDING_DELIMITER = 0x02;
const KEY_INFO = Buffer.from("WebPush: info\0");
const CEK_INFO = Buffer.from("Content-Encoding: aes128gcm\0");
const NONCE_INFO = Buffer.from("Content-Encoding: nonce\0");

/** The largest plaintext that fits the 4096-octet body every push service accepts (RFC 8291 §4). */
export const MAX_WEB_PUSH_PLAINTEXT = 3993;

interface WebPushReceiver {
	publicKey: Uint8Array;
	authSecret: Uint8Array;
}

interface WebPushEphemeral {
	privateKey: Uint8Array;
	salt: Uint8Array;
}

function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer {
	return Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
}

/** One RFC 8291 `aes128gcm` record; only the RFC test vector fixes `ephemeral`. */
export function encryptAes128gcm(
	plaintext: Uint8Array,
	receiver: WebPushReceiver,
	ephemeral?: WebPushEphemeral,
): Buffer<ArrayBuffer> {
	if (plaintext.length > MAX_WEB_PUSH_PLAINTEXT) {
		throw new RangeError(`a Web Push payload is at most ${MAX_WEB_PUSH_PLAINTEXT} octets`);
	}
	const ecdh = createECDH("prime256v1");
	if (ephemeral === undefined) ecdh.generateKeys();
	else ecdh.setPrivateKey(ephemeral.privateKey);
	const salt = ephemeral?.salt ?? randomBytes(SALT_BYTES);
	const senderPublic = ecdh.getPublicKey();
	const keyInfo = Buffer.concat([KEY_INFO, receiver.publicKey, senderPublic]);
	const ikm = hkdf(ecdh.computeSecret(receiver.publicKey), receiver.authSecret, keyInfo, 32);
	const cek = hkdf(ikm, salt, CEK_INFO, 16);
	const nonce = hkdf(ikm, salt, NONCE_INFO, 12);

	const header = Buffer.alloc(SALT_BYTES + 5);
	header.set(salt);
	header.writeUInt32BE(RECORD_SIZE, SALT_BYTES);
	header.writeUInt8(P256_POINT_BYTES, SALT_BYTES + 4);
	const cipher = createCipheriv("aes-128-gcm", cek, nonce);
	return Buffer.concat([
		header,
		senderPublic,
		cipher.update(plaintext),
		cipher.update(Buffer.of(PADDING_DELIMITER)),
		cipher.final(),
		cipher.getAuthTag(),
	]);
}
