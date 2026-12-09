import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { canonicalIp, ipAddressBytes } from "./identifiers";

type Prefix = readonly [bytes: readonly number[], bits: number];

const NON_PUBLIC_V4: readonly Prefix[] = [
	[[0], 8],
	[[10], 8],
	[[100, 64], 10],
	[[127], 8],
	[[169, 254], 16],
	[[172, 16], 12],
	[[192, 0, 0], 24],
	[[192, 0, 2], 24],
	[[192, 88, 99], 24],
	[[192, 168], 16],
	[[198, 18], 15],
	[[198, 51, 100], 24],
	[[203, 0, 113], 24],
	[[224], 4],
	[[240], 4],
];

const GLOBAL_UNICAST_V6: Prefix = [[0x20], 3];

const NON_PUBLIC_V6: readonly Prefix[] = [
	[[0x20, 0x01, 0x00], 23],
	[[0x20, 0x01, 0x0d, 0xb8], 32],
	[[0x20, 0x02], 16],
	[[0x3f, 0xff, 0x00], 20],
];

function inPrefix(address: Uint8Array, [prefix, bits]: Prefix): boolean {
	for (let bit = 0; bit < bits; bit++) {
		const mask = 0x80 >> (bit % 8);
		const index = Math.floor(bit / 8);
		if (((address[index] ?? 0) & mask) !== ((prefix[index] ?? 0) & mask)) return false;
	}
	return true;
}

export function isPublicIp(value: string): boolean {
	const address = ipAddressBytes(value);
	if (address === null) return false;
	if (address.length === 4) return !NON_PUBLIC_V4.some((prefix) => inPrefix(address, prefix));
	return (
		inPrefix(address, GLOBAL_UNICAST_V6) &&
		!NON_PUBLIC_V6.some((prefix) => inPrefix(address, prefix))
	);
}

/** The first public interface address, IPv4 first; null behind NAT. No outside service is asked. */
export function detectPublicIp(
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | null {
	const candidates = Object.values(interfaces)
		.flatMap((entries) => entries ?? [])
		.filter((entry) => !entry.internal && isPublicIp(entry.address))
		.map((entry) => canonicalIp(entry.address) ?? entry.address);
	return candidates.find((address) => !address.includes(":")) ?? candidates[0] ?? null;
}
