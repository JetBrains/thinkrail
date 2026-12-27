const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEXTET = /^[0-9a-f]{1,4}$/;
const TAILNET_IPV6_PREFIX = [0xfd7a, 0x115c, 0xa1e0] as const;

function bareAddress(address: string): string {
	const unbracketed = address.startsWith("[") ? address.slice(1, address.indexOf("]")) : address;
	const ip = unbracketed.toLowerCase().replace(/%.*$/, "");
	return ip.startsWith("::ffff:") && IPV4.test(ip.slice(7)) ? ip.slice(7) : ip;
}

function ipv4Octets(ip: string): number[] | null {
	const octets = IPV4.exec(ip)?.slice(1).map(Number);
	return octets?.every((octet) => octet <= 255) ? octets : null;
}

function ipv6Hextets(ip: string): number[] | null {
	const halves = ip.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
	const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
	return groups.every((group) => HEXTET.test(group))
		? groups.map((group) => Number.parseInt(group, 16))
		: null;
}

/** True for a Tailscale address: 100.64.0.0/10 (or its IPv4-mapped form) or fd7a:115c:a1e0::/48. */
export function isTailnetAddress(address: string): boolean {
	const ip = bareAddress(address);
	const octets = ipv4Octets(ip);
	if (octets) return octets[0] === 100 && (octets[1] ?? 0) >= 64 && (octets[1] ?? 0) <= 127;
	const hextets = ipv6Hextets(ip);
	return hextets !== null && TAILNET_IPV6_PREFIX.every((value, index) => hextets[index] === value);
}

/** The `ip:port` LocalAPI WhoIs takes for a tailnet peer (`[ip]:port` for IPv6), or null for any other peer. */
export function tailnetWhoisAddress(address: string, port: number): string | null {
	if (!isTailnetAddress(address)) return null;
	const ip = bareAddress(address);
	return ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`;
}
