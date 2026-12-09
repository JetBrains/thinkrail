import { expect, test } from "bun:test";
import { isTailnetAddress, tailnetWhoisAddress } from "./peer";

test("tailnet addresses are 100.64.0.0/10 and fd7a:115c:a1e0::/48, in any spelling", () => {
	for (const address of [
		"100.64.0.1",
		"100.127.255.254",
		"100.101.102.103",
		"::ffff:100.64.0.2",
		"fd7a:115c:a1e0::1",
		"FD7A:115C:A1E0:AB12:4843:CD96:6258:B240",
		"[fd7a:115c:a1e0::2]",
		"fd7a:115c:a1e0:0:0:0:0:9",
		"fd7a:115c:a1e0::5%utun4",
	]) {
		expect(isTailnetAddress(address)).toBe(true);
	}
});

test("every other address is not on the tailnet", () => {
	for (const address of [
		"100.63.255.255",
		"100.128.0.1",
		"127.0.0.1",
		"192.168.1.20",
		"::1",
		"::ffff:127.0.0.1",
		"fd7a:115c:a1e1::1",
		"fd7a:115c::1",
		"fd7a:115c:a1e0::1::2",
		"100.64.0.256",
		"",
		"not an address",
	]) {
		expect(isTailnetAddress(address)).toBe(false);
	}
});

test("the WhoIs address unwraps an IPv4-mapped peer and brackets IPv6", () => {
	expect(tailnetWhoisAddress("::ffff:100.64.0.2", 51234)).toBe("100.64.0.2:51234");
	expect(tailnetWhoisAddress("100.64.0.2", 443)).toBe("100.64.0.2:443");
	expect(tailnetWhoisAddress("fd7a:115c:a1e0::2", 8080)).toBe("[fd7a:115c:a1e0::2]:8080");
	expect(tailnetWhoisAddress("192.168.1.20", 443)).toBeNull();
});
