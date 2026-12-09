import { describe, expect, test } from "bun:test";
import { identityFromServeHeaders, isLoopbackAddress } from "./serveHeaders";

const SERVED = new Headers({
	"Tailscale-User-Login": "olya@example.com",
	"Tailscale-User-Name": "Olya",
	"Tailscale-User-Profile-Pic": "https://example.com/olya.png",
});

describe("identityFromServeHeaders", () => {
	test("trusts the serve headers from a loopback peer", () => {
		for (const peer of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1", "[::1]"]) {
			expect(identityFromServeHeaders(SERVED, peer)).toEqual({
				loginName: "olya@example.com",
				displayName: "Olya",
				profilePicUrl: "https://example.com/olya.png",
			});
		}
	});

	test("ignores the same headers from any other peer", () => {
		for (const peer of [
			"100.64.0.2",
			"192.168.1.20",
			"10.0.0.1",
			"::ffff:10.0.0.1",
			"fd7a:115c:a1e0::2",
			"127.0.0.256",
			"1127.0.0.1",
			"",
			null,
			undefined,
		]) {
			expect(identityFromServeHeaders(SERVED, peer)).toBeNull();
		}
	});

	test("needs a login and falls back to it for the display name", () => {
		expect(
			identityFromServeHeaders(new Headers({ "Tailscale-User-Name": "Olya" }), "127.0.0.1"),
		).toBeNull();
		expect(
			identityFromServeHeaders(new Headers({ "Tailscale-User-Login": "olya@example.com" }), "::1"),
		).toEqual({ loginName: "olya@example.com", displayName: "olya@example.com" });
	});

	test("refuses a Funnel request, which carries no tailnet identity", () => {
		const funnel = new Headers(SERVED);
		funnel.set("Tailscale-Funnel-Request", "?1");
		expect(identityFromServeHeaders(funnel, "127.0.0.1")).toBeNull();
	});

	test("decodes the RFC 2047 words serve uses for non-ASCII names", () => {
		const headers = (name: string) =>
			new Headers({ "Tailscale-User-Login": "danya@example.com", "Tailscale-User-Name": name });

		expect(
			identityFromServeHeaders(headers("=?utf-8?q?=D0=94=D0=B0=D0=BD=D1=8F_=D0=91.?="), "::1")
				?.displayName,
		).toBe("Даня Б.");
		expect(
			identityFromServeHeaders(
				headers("=?UTF-8?Q?=D0=94=D0=B0?= =?utf-8?q?=D0=BD=D1=8F_=D0=91.?="),
				"::1",
			)?.displayName,
		).toBe("Даня Б.");
		expect(identityFromServeHeaders(headers("=?utf-8?q?=FF=FE?="), "::1")?.displayName).toBe(
			"danya@example.com",
		);
	});
});

test("isLoopbackAddress", () => {
	expect(isLoopbackAddress("127.0.0.1")).toBe(true);
	expect(isLoopbackAddress("0:0:0:0:0:0:0:1")).toBe(true);
	expect(isLoopbackAddress("::FFFF:127.0.0.1")).toBe(true);
	expect(isLoopbackAddress("::2")).toBe(false);
	expect(isLoopbackAddress("localhost")).toBe(false);
});
