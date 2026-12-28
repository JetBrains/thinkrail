import { expect, test } from "bun:test";
import { isLoopbackAddress, isLoopbackUrl } from "./loopback";

test("loopback is 127.0.0.0/8, ::1 and mapped 127.x addresses", () => {
	for (const address of [
		"127.0.0.1",
		"127.9.8.7",
		"::1",
		"0:0:0:0:0:0:0:1",
		"[::1]",
		"::FFFF:127.0.0.1",
		"::1%lo",
	]) {
		expect(isLoopbackAddress(address), address).toBe(true);
	}
	for (const address of [
		"10.0.0.1",
		"128.0.0.1",
		"127.0.0.256",
		"::2",
		"::ffff:10.0.0.1",
		"localhost",
		"",
	]) {
		expect(isLoopbackAddress(address), address).toBe(false);
	}
});

test("a loopback URL names this machine, not a host whose name looks like it", () => {
	for (const url of [
		"http://127.0.0.1:24242",
		"https://localhost",
		"http://LOCALHOST:1",
		"http://[::1]:24242",
		"http://127.1/",
		"http://2130706433/",
	]) {
		expect(isLoopbackUrl(new URL(url)), url).toBe(true);
	}
	for (const url of [
		"https://host.example.com",
		"http://localhost.example.com",
		"http://127.0.0.1.example.com",
		"http://127.0.0.1@example.com",
		"http://example.com#127.0.0.1",
		"http://app.localhost",
		"http://localhost.",
		"http://0.0.0.0:24242",
		"http://192.168.1.4:24242",
		"http://[fe80::1]",
	]) {
		expect(isLoopbackUrl(new URL(url)), url).toBe(false);
	}
});
