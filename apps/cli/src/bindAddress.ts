import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import type { ServeIdentifier } from "./args";

export function publicBindAddress(
	identifiers: readonly ServeIdentifier[],
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): "::" | "0.0.0.0" {
	if (identifiers.some(({ type, value }) => type === "ip" && value.includes(":"))) return "::";
	const hasIpv6 = Object.values(interfaces).some((addresses) =>
		addresses?.some(({ family, internal }) => family === "IPv6" && !internal),
	);
	return hasIpv6 && identifiers.some(({ type }) => type === "dns") ? "::" : "0.0.0.0";
}
