import { describe, expect, test } from "bun:test";
import { bootsHost, parseSubcommand } from "../args";
import { parseAttachArgs } from "./args";

const CLAIM = "https://box.example/claim#k=claim-token&fp=ABCD+0123+4567+89EF";
const JOIN = "http://127.0.0.1:24242/join#k=invite-token&name=Olya";

describe("parseAttachArgs", () => {
	test("attach is an exit-only subcommand that never boots a host", () => {
		expect(parseSubcommand(["attach", "box"])).toBe("attach");
		expect(bootsHost(["attach"])).toBe(false);
	});

	test("no arguments attach to the local host", () => {
		expect(parseAttachArgs([])).toEqual({
			host: undefined,
			pair: undefined,
			url: undefined,
			deviceName: undefined,
			personName: undefined,
			help: false,
		});
	});

	test("a positional names a paired host", () => {
		expect(parseAttachArgs(["box"]).host).toBe("box");
	});

	test("--pair takes a claim or join link, with its names", () => {
		expect(
			parseAttachArgs(["--pair", CLAIM, "--person", " Olya  L ", "--name=Laptop CLI"]),
		).toMatchObject({ pair: CLAIM, personName: "Olya L", deviceName: "Laptop CLI" });
		expect(parseAttachArgs([`--pair=${JOIN}`]).pair).toBe(JOIN);
	});

	test("--url takes the local host's origin", () => {
		expect(parseAttachArgs(["--url", "http://127.0.0.1:24250/some/path?x=1"]).url).toBe(
			"http://127.0.0.1:24250",
		);
	});

	test.each([
		[["--pair", "https://box.example/claim"], "Invalid --pair"],
		[["--pair", "https://box.example/settings#k=token"], "Invalid --pair"],
		[["--pair", "ftp://box.example/join#k=token"], "Invalid --pair"],
		[["--pair", "not a link"], "Invalid --pair"],
		[["--url", "ws://127.0.0.1:24242"], "Invalid --url"],
		[["--url", "nowhere"], "Invalid --url"],
		[["--url", "https://host.example.com"], "host.example.com is not this computer"],
		[["--url", "https://host.example.com"], "thinkrail attach --pair <link>"],
		[["--url", "http://127.0.0.1.example.com:24242"], "is not this computer"],
		[["--url", "http://localhost.example.com"], "is not this computer"],
		[["--url", "http://127.0.0.1@example.com"], "example.com is not this computer"],
		[["--pair"], "Missing value for --pair"],
		[["box", "--url", "http://127.0.0.1:1"], "Pass one of"],
		[["box", "--pair", CLAIM], "Pass one of"],
		[["one", "two"], "Unexpected argument: two"],
		[["--name", "CLI"], "--name and --person need --pair"],
		[["--pair", CLAIM, "--person", "bell\u0007"], "Invalid --person"],
		[["--pair", CLAIM, "--name", "x".repeat(65)], "Invalid --name"],
		[["--verbose"], "Unknown option: --verbose"],
	])("refuses %j", (argv, message) => {
		expect(() => parseAttachArgs(argv)).toThrow(message);
	});

	test("--help", () => {
		expect(parseAttachArgs(["-h"]).help).toBe(true);
		expect(parseAttachArgs(["--help"]).help).toBe(true);
	});
});
