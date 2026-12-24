import { type KeyObject, sign } from "node:crypto";
import {
	bitString,
	contextConstructed,
	contextPrimitive,
	integer,
	octetString,
	oid,
	sequence,
	setOf,
	utf8String,
} from "./der";
import { type CertificateIdentifier, ipAddressBytes } from "./identifiers";

export const OIDS = {
	commonName: "2.5.4.3",
	extensionRequest: "1.2.840.113549.1.9.14",
	subjectAltName: "2.5.29.17",
	ecdsaWithSha256: "1.2.840.10045.4.3.2",
} as const;

const MAX_COMMON_NAME_BYTES = 64;
const GENERAL_NAME = { dnsName: 2, ipAddress: 7 } as const;

function generalName({ type, value }: CertificateIdentifier): Uint8Array {
	if (type === "dns")
		return contextPrimitive(GENERAL_NAME.dnsName, new TextEncoder().encode(value));
	const bytes = ipAddressBytes(value);
	if (bytes === null) throw new TypeError(`Not an IP address: ${value}`);
	return contextPrimitive(GENERAL_NAME.ipAddress, bytes);
}

export function subjectAltNames(identifiers: readonly CertificateIdentifier[]): Uint8Array {
	return sequence(...identifiers.map(generalName));
}

function subject(identifiers: readonly CertificateIdentifier[]): Uint8Array {
	const name = identifiers.find(
		(identifier) => identifier.type === "dns" && identifier.value.length <= MAX_COMMON_NAME_BYTES,
	);
	if (name === undefined) return sequence();
	return sequence(setOf(sequence(oid(OIDS.commonName), utf8String(name.value))));
}

export interface CsrKeyPair {
	publicKey: KeyObject;
	privateKey: KeyObject;
}

/** A DER PKCS#10 request for these identifiers, signed ecdsa-with-SHA256 by a P-256 key pair. */
export function createCsr(
	identifiers: readonly CertificateIdentifier[],
	{ publicKey, privateKey }: CsrKeyPair,
): Uint8Array {
	const publicKeyInfo = publicKey.export({ type: "spki", format: "der" });
	const extensions = sequence(
		sequence(oid(OIDS.subjectAltName), octetString(subjectAltNames(identifiers))),
	);
	const attributes = contextConstructed(0, sequence(oid(OIDS.extensionRequest), setOf(extensions)));
	const info = sequence(
		integer(0),
		subject(identifiers),
		new Uint8Array(publicKeyInfo),
		attributes,
	);
	const signature = sign("sha256", info, { key: privateKey, dsaEncoding: "der" });
	return sequence(info, sequence(oid(OIDS.ecdsaWithSha256)), bitString(new Uint8Array(signature)));
}
