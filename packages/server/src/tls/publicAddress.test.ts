import { expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { ipAddressBytes, normalizeIdentifiers } from "./identifiers";
import { detectPublicIp, isPublicIp } from "./publicAddress";

test.each([
	["93.184.216.34", true],
	["8.8.8.8", true],
	["10.1.2.3", false],
	["172.16.0.1", false],
	["172.32.0.1", true],
	["192.168.1.1", false],
	["100.64.0.1", false],
	["127.0.0.1", false],
	["169.254.10.10", false],
	["203.0.113.5", false],
	["224.0.0.1", false],
	["255.255.255.255", false],
	["2a01:4f8::1", true],
	["2001:db8::1", false],
	["fd00::1", false],
	["fe80::1", false],
	["::1", false],
	["::ffff:8.8.8.8", false],
	["not an address", false],
] as const)("isPublicIp(%s) is %p", (address, expected) => {
	expect(isPublicIp(address)).toBe(expected);
});

function iface(address: string, internal = false): NetworkInterfaceInfo {
	const family = address.includes(":") ? "IPv6" : "IPv4";
	const base = { address, netmask: "", mac: "00:00:00:00:00:00", internal, cidr: null };
	return family === "IPv6" ? { ...base, family, scopeid: 0 } : { ...base, family };
}

test("detects a public interface address, IPv4 first, and nothing behind NAT", () => {
	expect(
		detectPublicIp({
			lo0: [iface("127.0.0.1", true), iface("::1", true)],
			en0: [
				iface("192.168.1.20"),
				iface("fe80::1"),
				iface("2a01:4f8:0:0::1"),
				iface("93.184.216.34"),
			],
		}),
	).toBe("93.184.216.34");
	expect(detectPublicIp({ en0: [iface("10.0.0.2"), iface("2a01:4f8::2")] })).toBe("2a01:4f8::2");
	expect(detectPublicIp({ en0: [iface("10.0.0.2")], lo0: undefined })).toBeNull();
});

test("normalizes identifiers to their canonical text and refuses invalid ones", () => {
	expect(
		normalizeIdentifiers([
			{ type: "ip", value: "2001:DB8:0:0:0:0:0:1" },
			{ type: "dns", value: "Host.Example.org." },
			{ type: "ip", value: "2001:db8::1" },
		]),
	).toEqual([
		{ type: "ip", value: "2001:db8::1" },
		{ type: "dns", value: "host.example.org" },
	]);
	expect(() => normalizeIdentifiers([])).toThrow(TypeError);
	expect(() => normalizeIdentifiers([{ type: "ip", value: "999.1.1.1" }])).toThrow(TypeError);
	expect(() => normalizeIdentifiers([{ type: "dns", value: "*.example.org" }])).toThrow(TypeError);
	expect(() => normalizeIdentifiers([{ type: "dns", value: "localhost" }])).toThrow(TypeError);
	expect(() => normalizeIdentifiers([{ type: "dns", value: "203.0.113.5" }])).toThrow(TypeError);
	expect([...(ipAddressBytes("::ffff:1.2.3.4") ?? [])].slice(10)).toEqual([0xff, 0xff, 1, 2, 3, 4]);
});
