import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	DEFAULT_REMOTE_HOST,
	DEFAULT_REMOTE_PORT,
	LOCAL_BACKEND_PROFILE_ID,
	parseLaunchTarget,
	profileStatePaths,
	remoteBackendProfileId,
} from "./launchTarget";

test("without target flags the desktop keeps its local in-process host", () => {
	expect(parseLaunchTarget([])).toEqual({
		kind: "local",
		backendProfileId: LOCAL_BACKEND_PROFILE_ID,
	});
	expect(parseLaunchTarget(["--some-launcher-flag", "positional", "-psn_0_123"])).toEqual({
		kind: "local",
		backendProfileId: LOCAL_BACKEND_PROFILE_ID,
	});
});

test("--host and --port build an http origin and a remote profile", () => {
	const target = parseLaunchTarget(["--host", "devbox.tailnet.ts.net", "--port", "4321"]);
	expect(target).toEqual({
		kind: "remote",
		origin: "http://devbox.tailnet.ts.net:4321",
		backendProfileId: remoteBackendProfileId("http://devbox.tailnet.ts.net:4321"),
	});
	if (target.kind !== "remote") throw new Error("expected a remote target");
	expect(target.backendProfileId).toMatch(/^remote:[0-9a-f]{32}$/);
});

test("equals forms parse, and each flag falls back to the CLI defaults", () => {
	expect(parseLaunchTarget(["--host=box", "--port=8080"])).toMatchObject({
		kind: "remote",
		origin: "http://box:8080",
	});
	expect(parseLaunchTarget(["--host", "box"])).toMatchObject({
		kind: "remote",
		origin: `http://box:${DEFAULT_REMOTE_PORT}`,
	});
	expect(parseLaunchTarget(["--port", "8080"])).toMatchObject({
		kind: "remote",
		origin: `http://${DEFAULT_REMOTE_HOST}:8080`,
	});
});

test("--url accepts http and https origins with an optional trailing slash", () => {
	expect(parseLaunchTarget(["--url", "https://box.tailnet.ts.net:8443/"])).toEqual({
		kind: "remote",
		origin: "https://box.tailnet.ts.net:8443",
		backendProfileId: remoteBackendProfileId("https://box.tailnet.ts.net:8443"),
	});
	expect(parseLaunchTarget(["--url=http://10.0.0.4:24242"])).toMatchObject({
		origin: "http://10.0.0.4:24242",
	});
});

test("IPv6 hosts become a bracketed URL authority", () => {
	expect(parseLaunchTarget(["--host", "::1", "--port", "24242"])).toMatchObject({
		kind: "remote",
		origin: "http://[::1]:24242",
	});
});

test("profile ids are stable per origin and distinct across hosts, ports and schemes", () => {
	const first = parseLaunchTarget(["--host", "box", "--port", "1"]);
	const same = parseLaunchTarget(["--url", "http://box:1"]);
	const otherPort = parseLaunchTarget(["--host", "box", "--port", "2"]);
	const otherScheme = parseLaunchTarget(["--url", "https://box:1"]);
	expect(first).toEqual(same);
	if (first.kind !== "remote" || otherPort.kind !== "remote" || otherScheme.kind !== "remote") {
		throw new Error("expected remote targets");
	}
	expect(first.backendProfileId).not.toBe(otherPort.backendProfileId);
	expect(first.backendProfileId).not.toBe(otherScheme.backendProfileId);
	expect(first.backendProfileId).not.toBe(LOCAL_BACKEND_PROFILE_ID);
});

test("rejects mixing --url with --host or --port", () => {
	expect(() => parseLaunchTarget(["--url", "http://box:1", "--host", "box"])).toThrow(
		"--url cannot be combined",
	);
	expect(() => parseLaunchTarget(["--port", "1", "--url=http://box:1"])).toThrow(
		"--url cannot be combined",
	);
});

test("rejects malformed host, port and URL values", () => {
	for (const argv of [
		["--port", "0"],
		["--port", "65536"],
		["--port", "abc"],
		["--port"],
		["--host"],
		["--host="],
		["--host", " "],
		["--host", "http://box"],
		["--host", "box/path"],
		["--host", "user@box"],
		["--url"],
		["--url="],
		["--url", "ftp://box"],
		["--url", "file:///tmp/socket"],
		["--url", "http://box/path"],
		["--url", "http://box?x=1"],
		["--url", "http://box#fragment"],
		["--url", "http://user:pass@box"],
	]) {
		expect(() => parseLaunchTarget(argv)).toThrow();
	}
});

test("profile state files stay local for the local profile and separate for a remote one", () => {
	expect(profileStatePaths("/data", LOCAL_BACKEND_PROFILE_ID)).toEqual({
		routes: join("/data", "routes.json"),
		preferences: join("/data", "preferences.json"),
		pageZoom: join("/data", "page-zoom.json"),
		nativeLabels: join("/data", "native-labels.json"),
	});
	const remote = parseLaunchTarget(["--host", "box"]);
	if (remote.kind !== "remote") throw new Error("expected a remote target");
	const directory = join("/data", "profiles", remote.backendProfileId.replace(":", "_"));
	expect(profileStatePaths("/data", remote.backendProfileId)).toEqual({
		routes: join(directory, "routes.json"),
		preferences: join(directory, "preferences.json"),
		pageZoom: join(directory, "page-zoom.json"),
		nativeLabels: join(directory, "native-labels.json"),
	});
});

test("validation errors name the flag without reflecting the rejected value", () => {
	const secret = "super-secret-token-7f3a";
	for (const [argv, expected] of [
		[["--port", secret], "--port"],
		[["--host", `http://${secret}`], "--host"],
		[["--url", `https://user:${secret}@box/`], "--url"],
	] as const) {
		let message = "";
		try {
			parseLaunchTarget(argv);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toContain(expected);
		expect(message).not.toContain(secret);
	}
});
