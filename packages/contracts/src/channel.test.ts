import { expect, test } from "bun:test";
import {
	CHANNEL_VERSION_MISMATCH,
	decodeChannelAdmission,
	decodeChannelRelease,
	encodeChannelAdmission,
	encodeChannelRelease,
	sameRelease,
} from "./channel";

const release = { version: "1.2.3", protocolVersion: 147 };

test("a release and an admission survive the handshake payload", () => {
	expect(decodeChannelRelease(encodeChannelRelease(release))).toEqual(release);
	expect(decodeChannelAdmission(encodeChannelAdmission({ release }))).toEqual({ release });
	expect(
		decodeChannelAdmission(encodeChannelAdmission({ release, refused: CHANNEL_VERSION_MISMATCH })),
	).toEqual({ release, refused: CHANNEL_VERSION_MISMATCH });
});

test("a missing or malformed payload is no release", () => {
	expect(decodeChannelRelease(undefined)).toBeNull();
	expect(decodeChannelRelease(new Uint8Array([0xff, 0xfe]))).toBeNull();
	expect(decodeChannelRelease(new TextEncoder().encode('{"version":1}'))).toBeNull();
	expect(decodeChannelAdmission(new TextEncoder().encode("[]"))).toBeNull();
});

test("releases match only exactly", () => {
	expect(sameRelease(release, { ...release })).toBe(true);
	expect(sameRelease(release, { ...release, version: "1.2.4" })).toBe(false);
	expect(sameRelease(release, { ...release, protocolVersion: 148 })).toBe(false);
});
