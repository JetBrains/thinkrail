import { describe, expect, test } from "bun:test";
import {
	bootstrapOverSsh,
	INSTALL_SCRIPT_URL,
	installCommand,
	remoteArgv,
	type SshResult,
	type SshRunner,
	serveCommand,
	sshConfigHosts,
	tunnelArgv,
} from "./ssh";

describe("~/.ssh/config", () => {
	test("lists concrete Host aliases in order, through Include, without patterns", () => {
		const files: Record<string, string> = {
			"/home/me/.ssh/config": [
				"Host devbox gpu-box",
				"  HostName 203.0.113.7",
				"Host *.internal !bastion",
				"Include conf.d/*",
				"host=Lab",
				'Host "quoted"',
				"Host -oProxyCommand=evil",
			].join("\n"),
			"/home/me/.ssh/conf.d/a": "Host orb\nHost devbox",
		};
		const read = (path: string) => files[path] ?? null;
		const expand = (pattern: string) =>
			pattern === "/home/me/.ssh/conf.d/*" ? ["/home/me/.ssh/conf.d/a"] : [pattern];
		expect(sshConfigHosts("/home/me", read, expand)).toEqual([
			"devbox",
			"gpu-box",
			"orb",
			"Lab",
			"quoted",
		]);
		expect(sshConfigHosts("/nobody", () => null)).toEqual([]);
	});
});

describe("argv", () => {
	test("the alias is one argv element after `--`, and never an option", () => {
		expect(remoteArgv("devbox", ["cat", "x"])).toEqual([
			"ssh",
			"-o",
			"BatchMode=yes",
			"-o",
			"ConnectTimeout=15",
			"-T",
			"--",
			"devbox",
			"cat",
			"x",
		]);
		expect(() => remoteArgv("-oProxyCommand=touch /tmp/x", [])).toThrow();
		expect(() => remoteArgv("dev box", [])).toThrow();
		expect(() => tunnelArgv("$(id)", 1, 2)).toThrow();
	});

	test("the tunnel forwards this machine's loopback to the server's and fails when it cannot", () => {
		expect(tunnelArgv("devbox", 51000, 24242)).toEqual([
			"ssh",
			"-N",
			"-T",
			"-o",
			"BatchMode=yes",
			"-o",
			"ExitOnForwardFailure=yes",
			"-o",
			"ServerAliveInterval=15",
			"-o",
			"ServerAliveCountMax=3",
			"-L",
			"127.0.0.1:51000:127.0.0.1:24242",
			"--",
			"devbox",
		]);
		expect(() => tunnelArgv("devbox", 0, 24242)).toThrow();
	});

	test("remote scripts carry only a release version, its channel and a port", () => {
		expect(installCommand("0.5.0-nightly.3")).toEqual([
			"sh",
			"-c",
			`'curl -fsSL ${INSTALL_SCRIPT_URL} | bash -s -- --channel nightly --version 0.5.0-nightly.3 --no-modify-path'`,
		]);
		expect(installCommand("0.5.0")[2]).toContain("--channel stable --version 0.5.0 ");
		expect(() => installCommand("0.0.0-dev")).toThrow();
		expect(() => installCommand("1.0.0; rm -rf ~")).toThrow();
		expect(serveCommand(24242)).toEqual([
			"sh",
			"-c",
			"'.local/bin/thinkrail serve --install --port 24242 && { systemctl --user restart thinkrail 2>/dev/null || true; }'",
		]);
		expect(() => serveCommand(70000)).toThrow();
	});
});

/** A fake `ssh`: answers by the remote command's first word, and records every argv. */
function fakeRunner(answers: Record<string, SshResult[]>): SshRunner & { calls: string[][] } {
	const calls: string[][] = [];
	return {
		calls,
		async run(argv) {
			calls.push([...argv]);
			const command = argv.slice(argv.indexOf("--") + 2);
			const word = command[0] === "sh" ? (command[2] ?? "").slice(1).split(" ")[0] : command[0];
			const queue = answers[word ?? ""] ?? [];
			return queue.length > 1
				? (queue.shift() as SshResult)
				: (queue[0] ?? { code: 0, stdout: "", stderr: "" });
		},
		spawn() {
			throw new Error("no tunnel in this test");
		},
	};
}

const ok = (stdout = ""): SshResult => ({ code: 0, stdout, stderr: "" });

describe("bootstrap", () => {
	test("installs the desktop's release when the server runs another, serves it, then reads the owner token", async () => {
		const runner = fakeRunner({
			".local/bin/thinkrail": [{ code: 127, stdout: "", stderr: "not found" }, ok()],
			curl: [ok()],
			cat: [{ code: 1, stdout: "", stderr: "no such file" }, ok("owner-token-0123456789abcdef\n")],
		});
		const steps: string[] = [];
		const token = await bootstrapOverSsh({
			runner,
			alias: "devbox",
			version: "0.5.0",
			onStep: (step) => steps.push(step),
			sleep: async () => {},
		});
		expect(token).toBe("owner-token-0123456789abcdef");
		expect(steps).toEqual(["connecting", "installing", "starting"]);
		const remote = runner.calls.map((argv) => argv.slice(argv.indexOf("--") + 1));
		expect(remote).toEqual([
			["devbox", ".local/bin/thinkrail", "--version"],
			["devbox", ...installCommand("0.5.0")],
			["devbox", ...serveCommand(24242)],
			["devbox", "cat", ".thinkrail/access/owner-token"],
			["devbox", "cat", ".thinkrail/access/owner-token"],
		]);
	});

	test("skips the install when the server already runs the same release", async () => {
		const runner = fakeRunner({
			".local/bin/thinkrail": [ok("0.5.0\n")],
			cat: [ok("owner-token-0123456789abcdef")],
		});
		await bootstrapOverSsh({ runner, alias: "devbox", version: "0.5.0", sleep: async () => {} });
		expect(runner.calls.some((argv) => argv.includes("sh"))).toBe(true);
		expect(runner.calls.some((argv) => argv.join(" ").includes(INSTALL_SCRIPT_URL))).toBe(false);
	});

	test("an SSH failure or a development build stops with its reason", async () => {
		const unreachable = fakeRunner({
			".local/bin/thinkrail": [
				{ code: 255, stdout: "", stderr: "ssh: connect to host devbox: timed out" },
			],
		});
		await expect(
			bootstrapOverSsh({ runner: unreachable, alias: "devbox", version: "0.5.0" }),
		).rejects.toMatchObject({ code: "ssh-failed" });
		const dev = fakeRunner({ ".local/bin/thinkrail": [ok("0.4.0")] });
		await expect(
			bootstrapOverSsh({ runner: dev, alias: "devbox", version: "0.0.0-dev" }),
		).rejects.toMatchObject({ code: "install-failed" });
		expect(dev.calls).toHaveLength(1);
	});
});
