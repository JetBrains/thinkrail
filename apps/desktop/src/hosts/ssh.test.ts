import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	bootstrapOverSsh,
	INSTALL_SCRIPT_URL,
	installCommand,
	lingerCommand,
	lookCommand,
	readLook,
	remoteArgv,
	type SshBootstrapOptions,
	type SshResult,
	type SshRunner,
	serveCommand,
	sshConfigHosts,
	startCommand,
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

	describe("on disk", () => {
		const roots: string[] = [];
		afterEach(() => {
			for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
		});
		const home = (files: Record<string, string>) => {
			const root = mkdtempSync(join(tmpdir(), "thinkrail-ssh-config-"));
			roots.push(root);
			for (const [name, text] of Object.entries(files)) {
				mkdirSync(dirname(join(root, name)), { recursive: true });
				writeFileSync(join(root, name), text);
			}
			return root;
		};

		test("an Include whose folder is missing adds nothing and hides nothing", () => {
			const root = home({ ".ssh/config": "Include config.d/*\nHost box\nInclude gone.conf" });
			expect(sshConfigHosts(root)).toEqual(["box"]);
		});

		test("an Include reads quoted paths and patterns", () => {
			const root = home({
				".ssh/config": 'Include "my extra" "conf.d/*.conf" # Host nope\nHost box # my box',
				".ssh/my extra": "Host spaced",
				".ssh/conf.d/a.conf": "Host globbed",
				".ssh/conf.d/b.txt": "Host skipped",
			});
			expect(sshConfigHosts(root)).toEqual(["spaced", "globbed", "box"]);
		});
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
			"'.local/bin/thinkrail serve --install --port 24242'",
		]);
		expect(() => serveCommand(70000)).toThrow();
	});
});

const ok = (stdout = ""): SshResult => ({ code: 0, stdout, stderr: "" });
const RELEASE = { version: "0.5.0", protocolVersion: 1 };
const TOKEN = "owner-token-0123456789abcdef";
const running = (port: number) =>
	ok(
		`version=0.4.0\nservice=yes\nhost={"pid":7,"url":"http://127.0.0.1:${port}"}\ntoken=${TOKEN}\n`,
	);

/** An `ssh` whose look answers `looks` in turn (the last one again and again), and that records every command. */
function fakeServer(
	looks: readonly SshResult[],
	linger = ok(),
): SshRunner & { commands: string[][] } {
	const commands: string[][] = [];
	let looked = 0;
	return {
		commands,
		async run(argv) {
			const command = argv.slice(argv.indexOf("--") + 2);
			commands.push(command);
			if (command.join(" ") === lingerCommand().join(" ")) return linger;
			if (command.join(" ") !== lookCommand().join(" ")) return ok();
			looked += 1;
			return looks[Math.min(looked, looks.length) - 1] ?? ok();
		},
		spawn() {
			throw new Error("no tunnel in this test");
		},
	};
}

function bootstrap(runner: SshRunner, extra: Partial<SshBootstrapOptions> = {}) {
	return bootstrapOverSsh({
		runner,
		alias: "devbox",
		release: RELEASE,
		sleep: async () => {},
		startAttempts: 3,
		...extra,
	});
}

describe("bootstrap", () => {
	test("an empty server gets the desktop's release as a service, then names its running host", async () => {
		const server = fakeServer([ok(), ok("version=0.5.0\nservice=yes\n"), running(24242)]);
		const steps: string[] = [];
		expect(await bootstrap(server, { onStep: (step) => steps.push(step) })).toEqual({
			protocol: "http:",
			port: 24242,
			ownerToken: TOKEN,
		});
		expect(steps).toEqual(["connecting", "installing", "starting"]);
		expect(server.commands).toEqual([
			lookCommand(),
			installCommand("0.5.0"),
			serveCommand(24242),
			lingerCommand(),
			lookCommand(),
			lookCommand(),
		]);
	});

	test("a running host is left as it is, whatever its release and port", async () => {
		const server = fakeServer([running(4777)]);
		expect(await bootstrap(server)).toMatchObject({ port: 4777 });
		expect(server.commands).toEqual([lookCommand()]);
	});

	test("a stopped service is started with its own settings", async () => {
		const server = fakeServer([ok("version=0.4.0\nservice=yes\n"), running(4777)]);
		expect(await bootstrap(server)).toMatchObject({ port: 4777 });
		expect(server.commands).toEqual([lookCommand(), startCommand(), lookCommand()]);
	});

	test("a newer ThinkRail that nothing runs is served, not downgraded", async () => {
		const server = fakeServer([ok("version=9.9.9\n"), running(24242)]);
		await bootstrap(server);
		expect(server.commands).toEqual([
			lookCommand(),
			serveCommand(24242),
			lingerCommand(),
			lookCommand(),
		]);
	});

	test("an older ThinkRail that nothing runs is replaced only when the person agreed", async () => {
		const older = ok("version=0.4.0\n");
		const asked = fakeServer([older]);
		await expect(bootstrap(asked)).rejects.toMatchObject({
			code: "update-needed",
			message: "0.4.0 → 0.5.0",
		});
		expect(asked.commands).toEqual([lookCommand()]);
		const agreed = fakeServer([older, running(24242)]);
		await bootstrap(agreed, { update: true });
		expect(agreed.commands).toContainEqual(installCommand("0.5.0"));
	});

	test("an SSH failure, a development build or a host that never starts stops with its reason", async () => {
		const unreachable = fakeServer([
			{ code: 255, stdout: "", stderr: "ssh: connect to host devbox: timed out" },
		]);
		await expect(bootstrap(unreachable)).rejects.toMatchObject({ code: "ssh-failed" });
		const empty = fakeServer([ok()]);
		await expect(
			bootstrap(empty, { release: { version: "0.0.0-dev", protocolVersion: 1 } }),
		).rejects.toMatchObject({ code: "install-failed" });
		expect(empty.commands).toHaveLength(1);
		await expect(bootstrap(fakeServer([ok()]))).rejects.toMatchObject({ code: "install-failed" });
	});
});

describe("keeping a new service running after the last logout", () => {
	/** Runs the script against a stand-in `loginctl` that lets `user` linger or not. */
	function linger(loginctl: string | null): { printed: string; asked: string } {
		const dir = mkdtempSync(join(tmpdir(), "tr-linger-"));
		try {
			writeFileSync(join(dir, "id"), "#!/bin/sh\necho olivia\n", { mode: 0o755 });
			if (loginctl !== null) {
				const script = `#!/bin/sh\necho "$*" >> ${dir}/asked\n${loginctl}\n`;
				writeFileSync(join(dir, "loginctl"), script, { mode: 0o755 });
			}
			writeFileSync(join(dir, "asked"), "");
			const result = Bun.spawnSync(
				["/bin/sh", "-c", lingerCommand().slice(2).join(" ").slice(1, -1)],
				{
					env: { PATH: dir },
				},
			);
			return {
				printed: result.stdout.toString().trim(),
				asked: readFileSync(join(dir, "asked"), "utf8"),
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	const TURNED_ON = `case "$*" in *enable-linger*) echo "Linger=yes" > "$0.on" ;; *) [ -e "$0.on" ] && echo "Linger=yes" || echo "Linger=no" ;; esac`;

	test("turns lingering on where the server lets the user", () => {
		const { printed, asked } = linger(TURNED_ON);
		expect(printed).toBe("");
		expect(asked).toContain("--no-ask-password enable-linger olivia");
	});

	test("asks for nothing where the user already lingers or no systemd runs", () => {
		const lingering = linger("echo Linger=yes");
		expect(lingering.printed).toBe("");
		expect(lingering.asked).not.toContain("enable-linger");
		expect(linger(null).printed).toBe("");
	});

	test("names the exact command where the server refuses", async () => {
		const refused = linger('case "$*" in *enable-linger*) exit 1 ;; *) echo Linger=no ;; esac');
		expect(refused.printed).toBe("sudo loginctl enable-linger olivia");
		const server = fakeServer([ok(), running(24242)], ok(`${refused.printed}\n`));
		expect(await bootstrap(server)).toMatchObject({ keepRunning: refused.printed });
	});
});

describe("looking at a server", () => {
	const homes: string[] = [];
	afterEach(() => {
		for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
	});

	/** Runs the look as `ssh` does: its words joined, given to the login shell in the home directory. */
	function look(files: Record<string, string>) {
		const home = mkdtempSync(join(tmpdir(), "tr-look-"));
		homes.push(home);
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(home, name)), { recursive: true });
			writeFileSync(join(home, name), text.replaceAll("$HOME", home), { mode: 0o755 });
		}
		const result = Bun.spawnSync(["sh", "-c", lookCommand().join(" ")], {
			cwd: home,
			env: { PATH: process.env.PATH ?? "", HOME: home },
		});
		expect(result.exitCode).toBe(0);
		return readLook(result.stdout.toString());
	}
	const record = (pid: number, url = "http://127.0.0.1:4777") => JSON.stringify({ pid, url });
	const BINARY = { ".local/bin/thinkrail": "#!/bin/sh\necho 0.4.0\n" };

	test("nothing there", () => {
		expect(look({})).toEqual({ version: null, service: false, host: null });
	});

	test("an installed ThinkRail whose last host is gone", () => {
		expect(look({ ...BINARY, ".thinkrail/serve.json": record(2 ** 30) })).toEqual({
			version: "0.4.0",
			service: false,
			host: null,
		});
	});

	test("a running service, also one with a data directory of its own", () => {
		const host = { protocol: "http:", port: 4777, ownerToken: TOKEN } as const;
		const unit = "[Service]\nExecStart=/x/thinkrail serve --port 4777\n";
		expect(
			look({
				...BINARY,
				".config/systemd/user/thinkrail.service": unit,
				".thinkrail/serve.json": record(process.pid),
				".thinkrail/access/owner-token": `${TOKEN}\n`,
			}),
		).toEqual({ version: "0.4.0", service: true, host });
		for (const [path, text] of [
			[
				".config/systemd/user/thinkrail.service",
				`${unit}Environment="THINKRAIL_DATA_DIR=$HOME/my data"\n`,
			],
			[
				"Library/LaunchAgents/ai.thinkrail.serve.plist",
				"<dict>\n<key>THINKRAIL_DATA_DIR</key><string>$HOME/my data</string>\n</dict>\n",
			],
		] as const) {
			expect(
				look({
					[path]: text,
					"my data/serve.json": record(process.pid),
					"my data/access/owner-token": TOKEN,
				}),
			).toEqual({ version: null, service: true, host });
		}
	});

	test("a host with its own certificate is named by it", () => {
		expect(
			readLook(
				`motd\nhost={"pid":1,"url":"https://127.0.0.1:443","serverName":"box.example"}\ntoken=${TOKEN}`,
			).host,
		).toEqual({ protocol: "https:", port: 443, serverName: "box.example", ownerToken: TOKEN });
	});
});
