import { isIP } from "node:net";

export interface CertificateIdentifier {
	type: "ip" | "dns";
	value: string;
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+${LABEL}$`);

export function canonicalIp(value: string): string | null {
	const family = isIP(value);
	if (family === 4) return value;
	if (family !== 6) return null;
	try {
		return new URL(`http://[${value}]/`).hostname.slice(1, -1);
	} catch {
		return null;
	}
}

export function ipAddressBytes(value: string): Uint8Array | null {
	const canonical = canonicalIp(value);
	if (canonical === null) return null;
	if (isIP(canonical) === 4) return Uint8Array.from(canonical.split(".").map(Number));
	const [head = "", tail] = canonical.split("::");
	const groups = (text: string): number[] =>
		text === "" ? [] : text.split(":").map((group) => Number.parseInt(group, 16));
	const before = groups(head);
	const after = tail === undefined ? [] : groups(tail);
	const all = [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
	return Uint8Array.from(all.flatMap((group) => [group >> 8, group & 0xff]));
}

function canonicalHostname(value: string): string | null {
	const host = value.toLowerCase().replace(/\.$/, "");
	return HOSTNAME.test(host) && isIP(host) === 0 ? host : null;
}

/** Canonical, de-duplicated identifiers; throws `TypeError` for an empty list or an invalid value. */
export function normalizeIdentifiers(
	identifiers: readonly CertificateIdentifier[],
): CertificateIdentifier[] {
	if (identifiers.length === 0) throw new TypeError("A certificate needs at least one identifier.");
	const seen = new Set<string>();
	const normalized: CertificateIdentifier[] = [];
	for (const { type, value } of identifiers) {
		const canonical = type === "ip" ? canonicalIp(value) : canonicalHostname(value);
		if (canonical === null) throw new TypeError(`Not a valid ${type} identifier: ${value}`);
		if (seen.has(`${type}:${canonical}`)) continue;
		seen.add(`${type}:${canonical}`);
		normalized.push({ type, value: canonical });
	}
	return normalized;
}
