const IPV4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6: ReadonlySet<string> = new Set(["::1", "0:0:0:0:0:0:0:1"]);

/** Whether an IP address is this machine's loopback: 127.0.0.0/8, ::1 or an IPv4-mapped 127.x address. */
export function isLoopbackAddress(address: string): boolean {
	const ip = (address.startsWith("[") ? address.slice(1, address.indexOf("]")) : address)
		.toLowerCase()
		.replace(/%.*$/, "");
	if (IPV6.has(ip)) return true;
	const match = IPV4.exec(ip.startsWith("::ffff:") ? ip.slice(7) : ip);
	return match?.slice(1).every((octet) => Number(octet) <= 255) ?? false;
}

/** Whether a URL can only reach this machine: `localhost` itself or a loopback address, not a name that contains one. */
export function isLoopbackUrl(url: URL): boolean {
	return url.hostname === "localhost" || isLoopbackAddress(url.hostname);
}
