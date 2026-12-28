import { describe, expect, test } from "bun:test";
import {
	bootsHost,
	DEFAULT_GATEWAY_HOST_PORTS,
	DEFAULT_GATEWAY_PORT,
	DEFAULT_HOST,
	DEFAULT_LLM_PORT,
	DEFAULT_PORT,
	openOrigin,
	parseArgs,
	parseClaimLinkArgs,
	parseGatewayArgs,
	parseRelayArgs,
	parseServeArgs,
	parseSubcommand,
	publicUrlsOf,
	relayArgv,
	serveArgv,
} from "./args";

describe("parseSubcommand", () => {
	test("only a leading, exact subcommand counts", () => {
		expect(parseSubcommand(["update"])).toBe("update");
		expect(parseSubcommand(["uninstall", "--yes"])).toBe("uninstall");
		expect(parseSubcommand([])).toBeUndefined();
		expect(parseSubcommand(["--no-open"])).toBeUndefined();
		expect(parseSubcommand(["./update"])).toBeUndefined();
		expect(parseSubcommand(["--port", "80", "update"])).toBeUndefined();
	});

	test("a launch is not a subcommand — the host boot path must stay reachable", () => {
		expect(parseSubcommand(["/home/u/code/repo"])).toBeUndefined();
		expect(parseSubcommand(["--version"])).toBeUndefined();
	});

	test("serve and a launch boot the host; the other subcommands only exit", () => {
		expect(parseSubcommand(["serve", "--public"])).toBe("serve");
		expect(parseSubcommand(["claim-link"])).toBe("claim-link");
		expect(parseSubcommand(["relay"])).toBe("relay");
		expect(parseSubcommand(["relay-token"])).toBe("relay-token");
		expect(bootsHost(["relay"])).toBe(false);
		expect(bootsHost([])).toBe(true);
		expect(bootsHost(["serve"])).toBe(true);
		expect(bootsHost(["serve", "--public", "--install"])).toBe(false);
		expect(bootsHost(["gateway"])).toBe(true);
		expect(bootsHost(["claim-link"])).toBe(false);
		expect(bootsHost(["update"])).toBe(false);
	});
});

describe("parseServeArgs", () => {
	test("a local host on loopback by default", () => {
		expect(parseServeArgs([])).toEqual({
			mode: "local",
			port: DEFAULT_PORT,
			identifiers: [],
			socket: undefined,
			gatewaySecretFile: undefined,
			relay: undefined,
			relayUrl: undefined,
			relayToken: undefined,
			install: false,
			service: false,
			noAnalytics: false,
			verbose: false,
			help: false,
		});
	});

	test("--relay serves the relay role beside a public host; --relay-url keeps a link to one", () => {
		expect(parseServeArgs(["--public", "--relay"]).relay).toEqual({
			port: 8443,
			hostPorts: { first: 8444, last: 8543 },
		});
		expect(
			parseServeArgs([
				"--public",
				"--relay",
				"--relay-port=9443",
				"--relay-host-ports",
				"9000-9009",
			]).relay,
		).toEqual({ port: 9443, hostPorts: { first: 9000, last: 9009 } });
		const url = "wss://203.0.113.5#11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
		expect(parseServeArgs(["--relay-url", url, "--relay-token", "t0k"])).toMatchObject({
			mode: "local",
			relayUrl: url,
			relayToken: "t0k",
		});
		expect(() => parseServeArgs(["--relay"])).toThrow("--relay needs --public");
		expect(() => parseServeArgs(["--public", "--relay-port", "9443"])).toThrow("need --relay");
		expect(() => parseServeArgs(["--public", "--relay", "--relay-host-ports", "9-1"])).toThrow(
			"Invalid --relay-host-ports",
		);
		expect(() => parseServeArgs(["--relay-token", "t0k"])).toThrow("--relay-token needs");
		expect(() => parseServeArgs(["--relay-url", "wss://203.0.113.5"])).toThrow(
			"Invalid --relay-url",
		);
		expect(
			serveArgv(parseServeArgs(["--relay-url", url, "--relay-token", "t0k"]), undefined),
		).toEqual([
			"serve",
			"--port",
			String(DEFAULT_PORT),
			"--relay-url",
			url,
			"--relay-token",
			"t0k",
			"--service",
		]);
		expect(
			serveArgv(parseServeArgs(["--public", "--ip", "203.0.113.7", "--relay"]), undefined),
		).toEqual([
			"serve",
			"--public",
			"--ip",
			"203.0.113.7",
			"--port",
			"443",
			"--relay",
			"--relay-port",
			"8443",
			"--relay-host-ports",
			"8444-8543",
			"--service",
		]);
	});

	test("--public defaults to 443 and collects --ip / --domain in order", () => {
		expect(
			parseServeArgs(["--public", "--domain=Host.Example.com", "--ip", "203.0.113.7"]),
		).toMatchObject({
			mode: "public",
			port: 443,
			identifiers: [
				{ type: "dns", value: "host.example.com" },
				{ type: "ip", value: "203.0.113.7" },
			],
		});
		expect(parseServeArgs(["--public", "--port", "8443"]).port).toBe(8443);
	});

	test("--behind-proxy takes a domain; --socket, --install and the run flags parse", () => {
		expect(
			parseServeArgs([
				"--behind-proxy",
				"--domain",
				"a.example",
				"--socket",
				"/run/t.sock",
				"--install",
				"--verbose",
				"--no-analytics",
			]),
		).toMatchObject({
			mode: "proxy",
			port: DEFAULT_PORT,
			identifiers: [{ type: "dns", value: "a.example" }],
			socket: "/run/t.sock",
			install: true,
			verbose: true,
			noAnalytics: true,
		});
		expect(parseServeArgs(["-h"]).help).toBe(true);
	});

	test("refuses contradictory or malformed options", () => {
		expect(() => parseServeArgs(["--public", "--behind-proxy"])).toThrow("exclude each other");
		expect(() => parseServeArgs(["--ip", "203.0.113.7"])).toThrow("--ip needs --public");
		expect(() => parseServeArgs(["--behind-proxy", "--ip", "203.0.113.7"])).toThrow(
			"--ip needs --public",
		);
		expect(() => parseServeArgs(["--domain", "a.example"])).toThrow(
			"needs --public or --behind-proxy",
		);
		expect(() => parseServeArgs(["--public", "--ip", "not-an-ip"])).toThrow("Invalid --ip");
		expect(() => parseServeArgs(["--public", "--domain", "https://a.example"])).toThrow(
			"Invalid --domain",
		);
		expect(() => parseServeArgs(["--port", "99999"])).toThrow("Invalid --port");
		expect(() => parseServeArgs(["--socket"])).toThrow("Missing value");
		expect(() => parseServeArgs(["--open"])).toThrow("Unknown option");
		expect(() => parseServeArgs(["repo"])).toThrow("Unknown option");
	});

	test("a public host, gateway or relay refuses the ports it cannot be reached at", () => {
		for (const port of ["0", "80"]) {
			const domain = ["--domain", "a.example"];
			expect(() => parseServeArgs(["--public", ...domain, "--port", port])).toThrow(
				`Invalid --port: ${port}`,
			);
			expect(() =>
				parseServeArgs(["--public", ...domain, "--relay", "--relay-port", port]),
			).toThrow(`Invalid --relay-port: ${port}`);
			expect(() => parseGatewayArgs(["--public", ...domain, "--port", port])).toThrow(
				`Invalid --port: ${port}`,
			);
			expect(() => parseRelayArgs([...domain, "--port", port])).toThrow(`Invalid --port: ${port}`);
			expect(parseServeArgs(["--port", port]).port).toBe(Number(port));
			expect(parseServeArgs(["--behind-proxy", "--port", port]).port).toBe(Number(port));
		}
	});

	test("public URLs bracket IPv6 and leave the https port out", () => {
		expect(
			publicUrlsOf(
				[
					{ type: "ip", value: "203.0.113.7" },
					{ type: "ip", value: "2001:db8::1" },
					{ type: "dns", value: "a.example" },
				],
				443,
			),
		).toEqual(["https://203.0.113.7", "https://[2001:db8::1]", "https://a.example"]);
		expect(publicUrlsOf([{ type: "dns", value: "a.example" }], 8443)).toEqual([
			"https://a.example:8443",
		]);
	});

	test("serveArgv restates the options for an installed service, without --install", () => {
		const options = parseServeArgs(["--public", "--ip", "203.0.113.7", "--install", "--verbose"]);
		expect(serveArgv(options, "/abs/t.sock")).toEqual([
			"serve",
			"--public",
			"--ip",
			"203.0.113.7",
			"--port",
			"443",
			"--socket",
			"/abs/t.sock",
			"--service",
			"--verbose",
		]);
		expect(serveArgv(parseServeArgs([]), undefined)).toEqual([
			"serve",
			"--port",
			String(DEFAULT_PORT),
			"--service",
		]);
	});
});

describe("a gateway's host and the gateway", () => {
	test("--gateway-secret-file needs a socket and is restated for a service", () => {
		expect(() => parseServeArgs(["--gateway-secret-file", "/run/x/secret"])).toThrow(
			"--gateway-secret-file needs --socket",
		);
		const options = parseServeArgs([
			"--port",
			"0",
			"--socket",
			"/run/x/host.sock",
			"--gateway-secret-file=/run/x/secret",
		]);
		expect(options).toMatchObject({ port: 0, gatewaySecretFile: "/run/x/secret" });
		expect(serveArgv(options, "/run/x/host.sock")).toContain("--gateway-secret-file");
	});

	test("parseGatewayArgs listens like serve, on its own default ports", () => {
		expect(parseGatewayArgs([])).toEqual({
			mode: "local",
			port: DEFAULT_GATEWAY_PORT,
			identifiers: [],
			hostPorts: DEFAULT_GATEWAY_HOST_PORTS,
			llmPort: DEFAULT_LLM_PORT,
			binary: undefined,
			spawner: undefined,
			verbose: false,
			help: false,
		});
		expect(
			parseGatewayArgs([
				"--public",
				"--domain",
				"team.example.com",
				"--llm-port=9000",
				"--host-ports",
				"9443-9450",
				"--binary",
				"/opt/thinkrail/bin/thinkrail",
			]),
		).toMatchObject({
			mode: "public",
			port: 443,
			identifiers: [{ type: "dns", value: "team.example.com" }],
			hostPorts: { first: 9443, last: 9450 },
			llmPort: 9000,
			binary: "/opt/thinkrail/bin/thinkrail",
		});
		expect(parseGatewayArgs(["--port", "8443"]).port).toBe(8443);
		for (const argv of [
			["--socket", "/x"],
			["--install"],
			["--binary", "thinkrail"],
			["--llm-port", "x"],
			["--port", "0"],
			["--host-ports", "9000"],
			["--host-ports", "9010-9000"],
		]) {
			expect(() => parseGatewayArgs(argv)).toThrow();
		}
	});

	test("--spawner chooses how people's hosts run, with the container's engine, image and network", () => {
		expect(parseGatewayArgs(["--spawner", "os-user"]).spawner).toEqual({ kind: "os-user" });
		expect(
			parseGatewayArgs(["--spawner=container", "--container-image", "ghcr.io/x/host:1.2.3"])
				.spawner,
		).toEqual({ kind: "container", engine: "docker", image: "ghcr.io/x/host:1.2.3" });
		expect(
			parseGatewayArgs([
				"--spawner",
				"container",
				"--container-engine",
				"podman",
				"--container-image=host:1.2.3",
				"--container-network",
				"tr-hosts",
			]).spawner,
		).toEqual({ kind: "container", engine: "podman", image: "host:1.2.3", network: "tr-hosts" });
		for (const argv of [
			["--spawner", "vm"],
			["--spawner", "container"],
			["--container-image", "host:1.2.3"],
			["--spawner", "os-user", "--container-engine", "docker"],
			["--spawner", "container", "--container-image", "x", "--container-engine", "lxc"],
		]) {
			expect(() => parseGatewayArgs(argv)).toThrow();
		}
	});
});

describe("parseRelayArgs", () => {
	test("a relay on 443 with a port range for its hosts, certified for --ip / --domain", () => {
		expect(parseRelayArgs([])).toEqual({
			port: 443,
			hostPorts: { first: 8443, last: 8542 },
			identifiers: [],
			install: false,
			service: false,
			verbose: false,
			help: false,
		});
		expect(
			parseRelayArgs(["--ip", "203.0.113.5", "--domain=Relay.Example.com", "--port", "8443"]),
		).toMatchObject({
			port: 8443,
			identifiers: [
				{ type: "ip", value: "203.0.113.5" },
				{ type: "dns", value: "relay.example.com" },
			],
		});
		expect(parseRelayArgs(["--host-ports", "9000-9099"]).hostPorts).toEqual({
			first: 9000,
			last: 9099,
		});
		expect(() => parseRelayArgs(["--host-ports", "9000"])).toThrow("Invalid --host-ports");
		expect(() => parseRelayArgs(["--ip", "nope"])).toThrow("Invalid --ip");
		expect(() => parseRelayArgs(["--public"])).toThrow("Unknown option");
	});

	test("--install restates the relay's options for the service, without itself", () => {
		const options = parseRelayArgs([
			"--install",
			"--domain",
			"relay.example.com",
			"--ip=203.0.113.5",
			"--host-ports",
			"9000-9009",
			"--verbose",
		]);
		expect(options.install).toBe(true);
		expect(relayArgv(options)).toEqual([
			"relay",
			"--domain",
			"relay.example.com",
			"--ip",
			"203.0.113.5",
			"--port",
			"443",
			"--host-ports",
			"9000-9009",
			"--service",
			"--verbose",
		]);
		expect(parseRelayArgs(relayArgv(options).slice(1))).toEqual({
			...options,
			install: false,
			service: true,
		});
	});
});

describe("parseClaimLinkArgs", () => {
	test("an optional origin to ask", () => {
		expect(parseClaimLinkArgs([])).toEqual({ url: undefined, help: false });
		expect(parseClaimLinkArgs(["--url", "https://127.0.0.1:8443/x"])).toEqual({
			url: "https://127.0.0.1:8443",
			help: false,
		});
		expect(parseClaimLinkArgs(["--help"]).help).toBe(true);
		expect(() => parseClaimLinkArgs(["--url", "ftp://x"])).toThrow("Invalid --url");
		expect(() => parseClaimLinkArgs(["--url", "nope"])).toThrow("Invalid --url");
		expect(() => parseClaimLinkArgs(["--url", "https://host.example.com"])).toThrow(
			"host.example.com is not this computer",
		);
		expect(() => parseClaimLinkArgs(["--port", "1"])).toThrow("Unknown option");
	});
});

describe("openOrigin", () => {
	test("a bind that serves 127.0.0.1 opens it, so the owner cookie stays off localhost dev servers", () => {
		expect(DEFAULT_HOST).toBe("127.0.0.1");
		for (const bind of ["127.0.0.1", "0.0.0.0", "::"]) {
			expect(openOrigin(bind, 24242)).toBe("http://127.0.0.1:24242");
		}
	});

	test("any other bind opens itself, an IPv6 literal in brackets", () => {
		expect(openOrigin("localhost", 24242)).toBe("http://localhost:24242");
		expect(openOrigin("::1", 24242)).toBe("http://[::1]:24242");
		expect(openOrigin("box.lan", 8080)).toBe("http://box.lan:8080");
	});
});

describe("parseArgs", () => {
	test("defaults when no args or env", () => {
		expect(parseArgs([], {})).toEqual({
			port: DEFAULT_PORT,
			host: DEFAULT_HOST,
			open: true,
			noAnalytics: false,
			verbose: false,
			staticDir: undefined,
			projectDir: undefined,
			help: false,
			version: false,
		});
	});

	test("--no-analytics mutes for the run; the env spelling is the analytics service's job", () => {
		expect(parseArgs(["--no-analytics"], {}).noAnalytics).toBe(true);
		expect(parseArgs([], { THINKRAIL_NO_ANALYTICS: "1" }).noAnalytics).toBe(false);
		expect(parseArgs([], {}).noAnalytics).toBe(false);
	});

	test("--verbose turns on debug logging; the env spelling is the log module's job", () => {
		expect(parseArgs(["--verbose"], {}).verbose).toBe(true);
		expect(parseArgs([], { THINKRAIL_LOG_LEVEL: "debug" }).verbose).toBe(false);
		expect(parseArgs([], {}).verbose).toBe(false);
	});

	test("flags win over env over defaults", () => {
		const env = {
			THINKRAIL_PORT: "9000",
			THINKRAIL_HOST: "envhost",
			THINKRAIL_STATIC_DIR: "/web/dist",
		};
		expect(parseArgs(["--port", "8080", "--host", "0.0.0.0"], env)).toMatchObject({
			port: 8080,
			host: "0.0.0.0",
			staticDir: "/web/dist",
		});
	});

	test("env fills in when a flag is absent", () => {
		expect(parseArgs([], { THINKRAIL_PORT: "9000", THINKRAIL_HOST: "envhost" })).toMatchObject({
			port: 9000,
			host: "envhost",
		});
	});

	test("supports --flag=value form", () => {
		expect(parseArgs(["--port=5000", "--host=h"], {})).toMatchObject({ port: 5000, host: "h" });
	});

	test("--no-open disables the browser", () => {
		expect(parseArgs(["--no-open"], {}).open).toBe(false);
	});

	test("--help / -h set help", () => {
		expect(parseArgs(["--help"], {}).help).toBe(true);
		expect(parseArgs(["-h"], {}).help).toBe(true);
	});

	test("--version / -v set version", () => {
		expect(parseArgs(["--version"], {}).version).toBe(true);
		expect(parseArgs(["-v"], {}).version).toBe(true);
	});

	test("a positional arg is the project dir", () => {
		expect(parseArgs(["/path/to/repo"], {}).projectDir).toBe("/path/to/repo");
		expect(parseArgs(["--no-open", "/repo"], {}).projectDir).toBe("/repo");
	});

	test("throws on an unknown option", () => {
		expect(() => parseArgs(["--nope"], {})).toThrow("Unknown option: --nope");
	});

	test("throws on a missing flag value", () => {
		expect(() => parseArgs(["--port"], {})).toThrow("Missing value for --port");
	});

	test("throws on an unparseable / out-of-range port", () => {
		expect(() => parseArgs(["--port", "abc"], {})).toThrow("Invalid --port: abc");
		expect(() => parseArgs(["--port", "99999"], {})).toThrow("Invalid --port: 99999");
	});

	test("throws on a second positional arg", () => {
		expect(() => parseArgs(["/a", "/b"], {})).toThrow("Unexpected argument: /b");
	});

	test("ignores a non-numeric env port (falls back to default)", () => {
		expect(parseArgs([], { THINKRAIL_PORT: "notanumber" }).port).toBe(DEFAULT_PORT);
	});
});

describe("strict port and host validation", () => {
	test("rejects empty and non-decimal --port values", () => {
		for (const bad of ["", "0x10", "1e3", " 80", "+80", "-1", "80.5"]) {
			expect(() => parseArgs([`--port=${bad}`], {})).toThrow("Invalid --port");
		}
	});

	test("accepts plain decimal ports from 0 to 65535", () => {
		expect(parseArgs(["--port=0"], {}).port).toBe(0);
		expect(parseArgs(["--port=65535"], {}).port).toBe(65535);
		expect(() => parseArgs(["--port=65536"], {})).toThrow("Invalid --port");
	});

	test("rejects an empty --host", () => {
		expect(() => parseArgs(["--host="], {})).toThrow("Invalid --host");
		expect(() => parseArgs(["--host", "  "], {})).toThrow("Invalid --host");
	});

	test("ignores empty or invalid env values and uses the defaults", () => {
		for (const bad of ["", "0x10", "99999", "1e3"]) {
			expect(parseArgs([], { THINKRAIL_PORT: bad }).port).toBe(DEFAULT_PORT);
		}
		expect(parseArgs([], { THINKRAIL_HOST: "" }).host).toBe(DEFAULT_HOST);
	});
});
