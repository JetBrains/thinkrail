import { expect, test } from "bun:test";
import {
	CHANNEL_VERSION_MISMATCH,
	decodeChannelAdmission,
	decodeChannelRelease,
	decodeHostUpdateAnswer,
	encodeChannelAdmission,
	encodeChannelRelease,
	encodeHostUpdateAnswer,
	type HostUpdateAnswer,
	sameRelease,
} from "./channel";

const release = { version: "1.2.3", protocolVersion: 149 };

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

test("an update answer survives its message, and anything else is no answer", () => {
	const answers: HostUpdateAnswer[] = [
		{ ok: true, restart: "self" },
		{ ok: true, restart: "manual" },
		{ ok: true, restart: "port" },
		{ ok: false, error: "unavailable" },
		{ ok: false, error: "failed" },
	];
	for (const answer of answers) {
		expect(decodeHostUpdateAnswer(encodeHostUpdateAnswer(answer))).toEqual(answer);
	}
	for (const text of ["", "[]", "{}", '{"ok":true}', '{"ok":false}', '{"ok":false,"error":"x"}']) {
		expect(decodeHostUpdateAnswer(text)).toBeNull();
	}
});

test("releases match only exactly", () => {
	expect(sameRelease(release, { ...release })).toBe(true);
	expect(sameRelease(release, { ...release, version: "1.2.4" })).toBe(false);
	expect(sameRelease(release, { ...release, protocolVersion: 150 })).toBe(false);
});
