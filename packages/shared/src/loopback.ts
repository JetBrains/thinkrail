const IPV4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6: ReadonlySet<string> = new Set(["::1", "0:0:0:0:0:0:0:1"]);

export function isLoopbackAddress(address: string): boolean {
	const ip = (address.startsWith("[") ? address.slice(1, address.indexOf("]")) : address)
		.toLowerCase()
		.replace(/%.*$/, "");
	if (IPV6.has(ip)) return true;
	const match = IPV4.exec(ip.startsWith("::ffff:") ? ip.slice(7) : ip);
	return match?.slice(1).every((octet) => Number(octet) <= 255) ?? false;
}

export function isLoopbackUrl(url: URL): boolean {
	return url.hostname === "localhost" || isLoopbackAddress(url.hostname);
}
