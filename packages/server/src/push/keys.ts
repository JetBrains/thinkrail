const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export const P256_POINT_BYTES = 65;

export function base64url(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("base64url");
}

export function decodeBase64url(value: string, bytes: number): Buffer | null {
	if (!BASE64URL.test(value)) return null;
	const decoded = Buffer.from(value, "base64url");
	return decoded.length === bytes ? decoded : null;
}

export function p256Jwk(point: Uint8Array, d?: string): JsonWebKey {
	const jwk: JsonWebKey = {
		kty: "EC",
		crv: "P-256",
		x: base64url(point.subarray(1, 33)),
		y: base64url(point.subarray(33, P256_POINT_BYTES)),
	};
	return d === undefined ? jwk : { ...jwk, d };
}
