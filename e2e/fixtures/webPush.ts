import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { WebPushSubscriptionJson } from "@thinkrail/contracts";
import { E2E_PUSH_OUTBOX } from "./paths";

/** One push the host sent to the fake push service (`THINKRAIL_E2E_PUSH_OUTBOX`, packages/server/src/dev.ts). */
export interface RecordedPush {
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body: string;
}

/** A device's side of RFC 8291: a subscription on a known push service and the keys that open its pushes. */
export function pushReceiver(): {
	subscription: WebPushSubscriptionJson;
	open(push: RecordedPush): unknown;
} {
	const ecdh = createECDH("prime256v1");
	ecdh.generateKeys();
	const auth = randomBytes(16);
	const hkdf = (ikm: Buffer, salt: Buffer, info: string | Buffer, length: number) =>
		Buffer.from(hkdfSync("sha256", ikm, salt, info, length));
	return {
		subscription: {
			endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`,
			keys: {
				p256dh: ecdh.getPublicKey().toString("base64url"),
				auth: auth.toString("base64url"),
			},
		},
		open(push) {
			const body = Buffer.from(push.body, "base64");
			const salt = body.subarray(0, 16);
			const keyLength = body.readUInt8(20);
			const sender = body.subarray(21, 21 + keyLength);
			const record = body.subarray(21 + keyLength);
			const info = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]);
			const ikm = hkdf(ecdh.computeSecret(sender), auth, info, 32);
			const decipher = createDecipheriv(
				"aes-128-gcm",
				hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16),
				hkdf(ikm, salt, "Content-Encoding: nonce\0", 12),
			);
			decipher.setAuthTag(record.subarray(-16));
			const plain = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
			return JSON.parse(plain.subarray(0, plain.lastIndexOf(0x02)).toString("utf8"));
		},
	};
}

export function recordedPushes(): RecordedPush[] {
	if (!existsSync(E2E_PUSH_OUTBOX)) return [];
	return readdirSync(E2E_PUSH_OUTBOX)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => JSON.parse(readFileSync(join(E2E_PUSH_OUTBOX, name), "utf8")));
}

export function clearRecordedPushes(): void {
	rmSync(E2E_PUSH_OUTBOX, { recursive: true, force: true });
}
