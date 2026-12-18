import { expect, test } from "bun:test";
import { AddressScanner, localAddresses } from "./addresses";

const ESC = String.fromCharCode(27);

test("local addresses survive ANSI styling, normalize wildcard hosts and drop trailing punctuation", () => {
	expect(
		localAddresses(
			`  ➜  Local:   http://localhost:${ESC}[1m5173${ESC}[22m/${ESC}[39m  ${ESC}]8;;x${String.fromCharCode(7)}`,
		),
	).toEqual(["http://localhost:5173/"]);
	expect(localAddresses("Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C)")).toEqual([
		"http://localhost:8000/",
	]);
	expect(localAddresses("listening at https://[::]:8443/app.")).toEqual([
		"https://localhost:8443/app",
	]);
	expect(localAddresses("Starting server at http://127.0.0.1:8000/, then [::1]")).toEqual([
		"http://127.0.0.1:8000/",
	]);
	expect(localAddresses("ui http://[::1]:9323/#?q=1")).toEqual(["http://[::1]:9323/#?q=1"]);
	expect(
		localAddresses(
			"Network: http://192.168.1.4:5173/ docs https://example.com:443/ bad http://localhost:70000",
		),
	).toEqual([]);
});

test("the scanner reads whole lines across chunks, dedupes by port and stops at four", () => {
	const scanner = new AddressScanner();
	expect(scanner.feed("ready at http://local")).toBe(false);
	expect(scanner.feed("host:3000/\n")).toBe(true);
	expect(scanner.addresses).toEqual(["http://localhost:3000/"]);
	expect(scanner.feed("again http://127.0.0.1:3000/x\n")).toBe(false);
	expect(
		scanner.feed(
			"http://localhost:1 http://localhost:2\nhttp://localhost:4 http://localhost:5\nhttp://localhost:6\n",
		),
	).toBe(true);
	expect(scanner.addresses).toEqual([
		"http://localhost:3000/",
		"http://localhost:1/",
		"http://localhost:2/",
		"http://localhost:4/",
	]);
	expect(scanner.feed("http://localhost:7\n")).toBe(false);
});

test("an endless line without a newline is still scanned and stays bounded", () => {
	const scanner = new AddressScanner();
	expect(scanner.feed(`${"x".repeat(5000)} http://localhost:4000 `)).toBe(true);
	expect(scanner.feed("y".repeat(10_000))).toBe(false);
	expect(scanner.addresses).toEqual(["http://localhost:4000/"]);
});
