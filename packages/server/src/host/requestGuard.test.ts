import { expect, test } from "bun:test";
import {
	ALLOWED_HOSTS_ENV,
	allowedHostsFromEnv,
	createRequestGuard,
	type RequestRefusedError,
	refusalResponse,
	throttledRefusalWarning,
} from "./requestGuard";

const loopbackGuard = createRequestGuard({ bindHost: "localhost", allowedHosts: [] });

function headers(entries: Record<string, string>): Headers {
	return new Headers(entries);
}

function upgrade(entries: Record<string, string>, guard = loopbackGuard) {
	return guard(headers(entries), true)?.code ?? null;
}

function plain(entries: Record<string, string>, guard = loopbackGuard) {
	return guard(headers(entries), false)?.code ?? null;
}

test("a same-origin WebSocket upgrade is accepted", () => {
	expect(upgrade({ host: "localhost:24242", origin: "http://localhost:24242" })).toBeNull();
	expect(upgrade({ host: "127.0.0.1:51234", origin: "http://127.0.0.1:51234" })).toBeNull();
	expect(upgrade({ host: "[::1]:24242", origin: "http://[::1]:24242" })).toBeNull();
});

test("an upgrade from a foreign origin is refused", () => {
	expect(upgrade({ host: "localhost:24242", origin: "https://evil.example" })).toBe(
		"HOST_FOREIGN_ORIGIN",
	);
	expect(upgrade({ host: "localhost:24242", origin: "http://localhost:3000" })).toBe(
		"HOST_FOREIGN_ORIGIN",
	);
	expect(upgrade({ host: "localhost:24242", origin: "http://127.0.0.1:24242" })).toBe(
		"HOST_FOREIGN_ORIGIN",
	);
	expect(upgrade({ host: "localhost:24242", origin: "views://web" })).toBe("HOST_FOREIGN_ORIGIN");
});

test("an upgrade from an opaque origin is refused", () => {
	expect(upgrade({ host: "localhost:24242", origin: "null" })).toBe("HOST_FOREIGN_ORIGIN");
});

test("an upgrade without Origin is accepted, since only browsers send one", () => {
	expect(upgrade({ host: "localhost:24242" })).toBeNull();
	expect(upgrade({})).toBeNull();
});

test("an upgrade carrying Origin but no Host is refused", () => {
	expect(upgrade({ origin: "http://localhost:24242" })).toBe("HOST_FOREIGN_ORIGIN");
});

test("the origin's scheme is not compared, so a TLS-terminating proxy keeps working", () => {
	expect(
		upgrade({ host: "box.tail1234.ts.net", origin: "https://box.tail1234.ts.net" }),
	).toBeNull();
	expect(
		upgrade({ host: "box.tail1234.ts.net:443", origin: "https://box.tail1234.ts.net" }),
	).toBeNull();
	expect(upgrade({ host: "box.tail1234.ts.net", origin: "https://box.tail1234.ts.net:8443" })).toBe(
		"HOST_FOREIGN_ORIGIN",
	);
});

test("Origin is only checked on upgrades; plain routes rely on the Host rule", () => {
	expect(plain({ host: "localhost:24242", origin: "https://evil.example" })).toBeNull();
	expect(plain({ host: "localhost:24242", origin: "null" })).toBeNull();
});

test("a DNS-rebinding Host is refused on every route", () => {
	for (const host of ["rebind.evil.example:24242", "rebind.evil.example", "ts.net.evil.example"]) {
		expect(plain({ host })).toBe("HOST_NAME_NOT_ALLOWED");
		expect(upgrade({ host, origin: `http://${host}` })).toBe("HOST_NAME_NOT_ALLOWED");
	}
});

test("loopback names and any IP literal are accepted", () => {
	for (const host of [
		"localhost",
		"localhost:24242",
		"LOCALHOST:24242",
		"localhost.:24242",
		"127.0.0.1:24242",
		"[::1]:24242",
		"192.168.1.20:24242",
		"100.101.102.103:24242",
		"[fd7a:115c:a1e0::1]:24242",
	]) {
		expect(plain({ host })).toBeNull();
	}
});

test("a missing Host is accepted, since no browser omits it", () => {
	expect(plain({})).toBeNull();
});

test("a malformed Host is refused", () => {
	for (const host of ["", "evil.example@localhost", "localhost/x", "local host", ":24242", "."]) {
		expect(plain({ host })).toBe("HOST_NAME_NOT_ALLOWED");
	}
});

test("Tailscale MagicDNS names are accepted by default", () => {
	expect(plain({ host: "box.tail1234.ts.net:24242" })).toBeNull();
	expect(plain({ host: "Box.Tail1234.TS.NET." })).toBeNull();
	expect(plain({ host: "evil-ts.net" })).toBe("HOST_NAME_NOT_ALLOWED");
});

test("the configured bind host is accepted when it is a name", () => {
	const named = createRequestGuard({ bindHost: "box.lan", allowedHosts: [] });
	expect(plain({ host: "box.lan:24242" }, named)).toBeNull();
	expect(plain({ host: "other.lan:24242" }, named)).toBe("HOST_NAME_NOT_ALLOWED");
	const wildcard = createRequestGuard({ bindHost: "0.0.0.0", allowedHosts: [] });
	expect(plain({ host: "box.lan:24242" }, wildcard)).toBe("HOST_NAME_NOT_ALLOWED");
	expect(plain({ host: "192.168.1.20:24242" }, wildcard)).toBeNull();
});

test("allow-listed names are accepted, and dotless names only when listed", () => {
	const guard = createRequestGuard({
		bindHost: "0.0.0.0",
		allowedHosts: ["machine", "Box.LAN", ".example.com", "*.corp.test", "dev.local:24242"],
	});
	expect(plain({ host: "machine:24242" }, guard)).toBeNull();
	expect(plain({ host: "box.lan:24242" }, guard)).toBeNull();
	expect(plain({ host: "example.com" }, guard)).toBeNull();
	expect(plain({ host: "thinkrail.example.com:24242" }, guard)).toBeNull();
	expect(plain({ host: "a.b.corp.test" }, guard)).toBeNull();
	expect(plain({ host: "dev.local:24242" }, guard)).toBeNull();
	expect(upgrade({ host: "machine:24242", origin: "http://machine:24242" }, guard)).toBeNull();
	expect(plain({ host: "other:24242" }, guard)).toBe("HOST_NAME_NOT_ALLOWED");
	expect(plain({ host: "notexample.com" }, guard)).toBe("HOST_NAME_NOT_ALLOWED");
	expect(plain({ host: "machine:24242" })).toBe("HOST_NAME_NOT_ALLOWED");
});

test("the allow-list is read from one comma-separated environment variable", () => {
	expect(allowedHostsFromEnv({})).toEqual([]);
	expect(allowedHostsFromEnv({ [ALLOWED_HOSTS_ENV]: " box.lan, ,.example.com ,machine" })).toEqual([
		"box.lan",
		".example.com",
		"machine",
	]);
});

test("a refusal answers 403 plain text naming the env var that allows the host", async () => {
	const named = refusalResponse({ code: "HOST_NAME_NOT_ALLOWED", hostname: "machine" });
	expect(named.status).toBe(403);
	expect(named.headers.get("content-type")).toBe("text/plain; charset=utf-8");
	expect(named.headers.get("x-content-type-options")).toBe("nosniff");
	const text = await named.text();
	expect(text).toContain('"machine"');
	expect(text).toContain(`${ALLOWED_HOSTS_ENV}=machine`);
	expect((await refusalResponse({ code: "HOST_NAME_NOT_ALLOWED" }).text()).length).toBeGreaterThan(
		0,
	);
	expect(refusalResponse({ code: "HOST_FOREIGN_ORIGIN" }).status).toBe(403);
});

test("refusals warn once per code per interval, with a coded error and no request text", () => {
	let now = 0;
	const warnings: { message: string; error: RequestRefusedError }[] = [];
	const warn = throttledRefusalWarning(
		(message, error) => warnings.push({ message, error }),
		60_000,
		() => now,
	);
	warn("HOST_FOREIGN_ORIGIN");
	warn("HOST_FOREIGN_ORIGIN");
	now = 59_999;
	warn("HOST_FOREIGN_ORIGIN");
	warn("HOST_NAME_NOT_ALLOWED");
	now = 60_000;
	warn("HOST_FOREIGN_ORIGIN");
	expect(warnings.map(({ error }) => error.code)).toEqual([
		"HOST_FOREIGN_ORIGIN",
		"HOST_NAME_NOT_ALLOWED",
		"HOST_FOREIGN_ORIGIN",
	]);
	expect(warnings[0]?.error.name).toBe("RequestRefusedError");
	expect(warnings[0]?.message).toBe(warnings[0]?.error.message);
});

test("a listed name matches however it is written: an underscore, a final dot with a port, other letters", () => {
	const guard = createRequestGuard({
		bindHost: "my_box",
		allowedHosts: ["dev_box", "box.lan.:24242", "*.corp.test.:24242", "büro.example"],
	});
	for (const host of [
		"my_box:3000",
		"dev_box",
		"box.lan:24242",
		"box.lan.:24242",
		"node.corp.test.:24242",
		"xn--bro-hoa.example:24242",
	]) {
		expect(plain({ host }, guard)).toBeNull();
		expect(upgrade({ host, origin: `http://${host}` }, guard)).toBeNull();
	}
	expect(guard(headers({ host: "other_box:3000" }), false)).toEqual({
		code: "HOST_NAME_NOT_ALLOWED",
		hostname: "other_box",
	});
	expect(plain({ host: "box.lan.evil.example" }, guard)).toBe("HOST_NAME_NOT_ALLOWED");
});
