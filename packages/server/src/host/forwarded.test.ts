import { describe, expect, test } from "bun:test";
import { credentialCookie } from "./accessAuth";
import { forwardedRequest } from "./forwarded";

const proxied = (headers: Record<string, string>) =>
	new Request("http://127.0.0.1:24242/deep/path?x=1", {
		headers: { Host: "127.0.0.1:24242", ...headers },
	});

describe("forwarded requests", () => {
	test("only a loopback peer is a trusted proxy", () => {
		const relayed = proxied({ "X-Forwarded-For": "198.51.100.7" });
		for (const address of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"]) {
			expect(forwardedRequest(relayed, address, true).address, address).toBe("198.51.100.7");
		}
		for (const address of [
			undefined,
			"10.0.0.1",
			"203.0.113.7",
			"::ffff:10.0.0.1",
			"2001:db8::1",
		]) {
			expect(forwardedRequest(relayed, address, true).address).toBe(address ?? "unknown");
		}
	});

	test("behind a proxy the forwarded scheme and host make the request URL and the guarded Host", () => {
		const req = proxied({ "X-Forwarded-Proto": "https", "X-Forwarded-Host": "host.example.com" });
		const forwarded = forwardedRequest(req, "127.0.0.1", true);
		expect(forwarded.url.href).toBe("https://host.example.com/deep/path?x=1");
		expect(forwarded.headers.get("host")).toBe("host.example.com");
		const chained = proxied({
			"X-Forwarded-Proto": "HTTPS, http",
			"X-Forwarded-Host": "a.example, b",
		});
		expect(forwardedRequest(chained, "::1", true).url.href).toBe("https://a.example/deep/path?x=1");
		const protoOnly = forwardedRequest(
			proxied({ "X-Forwarded-Proto": "https" }),
			"127.0.0.1",
			true,
		);
		expect(protoOnly.url.href).toBe("https://127.0.0.1:24242/deep/path?x=1");
		expect(protoOnly.headers.get("host")).toBe("127.0.0.1:24242");
		const gopher = proxied({ "X-Forwarded-Proto": "gopher" });
		expect(forwardedRequest(gopher, "127.0.0.1", true).url.protocol).toBe("http:");
	});

	test("a path that looks like another host stays a path", () => {
		const req = new Request("http://127.0.0.1:24242//elsewhere.example/x?y=1", {
			headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "host.example.com" },
		});
		expect(forwardedRequest(req, "127.0.0.1", true).url.href).toBe(
			"https://host.example.com//elsewhere.example/x?y=1",
		);
	});

	test("forwarded headers are ignored unless trusted and from loopback", () => {
		const req = proxied({ "X-Forwarded-Proto": "https", "X-Forwarded-Host": "evil.example" });
		for (const [peer, trust] of [
			["127.0.0.1", false],
			["203.0.113.7", true],
		] as const) {
			const forwarded = forwardedRequest(req, peer, trust);
			expect(forwarded.url.href).toBe("http://127.0.0.1:24242/deep/path?x=1");
			expect(forwarded.headers).toBe(req.headers);
		}
	});

	test("a credential cookie is Secure exactly when the forwarded request was https", () => {
		const https = proxied({ "X-Forwarded-Proto": "https" });
		const secure = forwardedRequest(https, "127.0.0.1", true).url;
		expect(credentialCookie(secure, "tr_owner_24242", "t", 1)).toEndWith("; Secure");
		const spoofed = forwardedRequest(https, "198.51.100.1", true).url;
		expect(credentialCookie(spoofed, "tr_owner_24242", "t", 1)).not.toContain("Secure");
	});

	test("rate limits count the client the trusted proxy forwarded for", () => {
		const req = proxied({ "X-Forwarded-For": "198.51.100.9, 203.0.113.7" });
		expect(forwardedRequest(req, "127.0.0.1", true).address).toBe("203.0.113.7");
		expect(forwardedRequest(req, "127.0.0.1", false).address).toBe("127.0.0.1");
		expect(forwardedRequest(req, "192.0.2.1", true).address).toBe("192.0.2.1");
		expect(forwardedRequest(proxied({}), undefined, true).address).toBe("unknown");
	});
});
