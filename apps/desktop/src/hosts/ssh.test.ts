import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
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
	systemSshRunner,
	tunnelArgv,
	undoCommand,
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
			"ControlMaster=no",
			"-o",
			"ControlPath=none",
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
			"ControlMaster=no",
			"-o",
			"ControlPath=none",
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

	test("every ssh call opens a connection of its own when the config shares one", () => {
		const dir = mkdtempSync(join(tmpdir(), "tr-ssh-config-"));
		const config = join(dir, "config");
		writeFileSync(
			config,
			`Host devbox\n  ControlMaster auto\n  ControlPath ${dir}/cm-%C\n  ControlPersist 10m\n`,
		);
		try {
			for (const argv of [remoteArgv("devbox", ["true"]), tunnelArgv("devbox", 51000, 24242)]) {
				const [program = "", ...rest] = argv;
				const result = Bun.spawnSync([program, "-G", "-F", config, ...rest], { windowsHide: true });
				const effective = result.stdout.toString().split("\n");
				expect(effective).toContain("controlmaster false");
				expect(effective.filter((line) => line.startsWith("controlpath "))).toEqual([]);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("remote scripts carry only a release version, its channel and a port", () => {
		expect(installCommand("0.5.0-nightly.3")).toEqual([
			"sh",
			"-c",
			`'script=$(curl -fsSL ${INSTALL_SCRIPT_URL}) && printf %s "$script" | bash -s -- --channel nightly --version 0.5.0-nightly.3 --no-modify-path'`,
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

	test("an installer that could not be downloaded is a failed install", () => {
		const dir = mkdtempSync(join(tmpdir(), "tr-install-"));
		const install = (curl: string) => {
			writeFileSync(join(dir, "curl"), `#!/bin/sh\n${curl}\n`, { mode: 0o755 });
			const result = Bun.spawnSync(["sh", "-c", installCommand("0.5.0").join(" ")], {
				env: { PATH: `${dir}:/usr/bin:/bin` },
			});
			return { code: result.exitCode, stdout: result.stdout.toString() };
		};
		try {
			expect(install("exit 6").code).not.toBe(0);
			expect(install(`printf "%s\\n" "echo \\$*" "exit 0"`)).toEqual({
				code: 0,
				stdout: "--channel stable --version 0.5.0 --no-modify-path\n",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

const ok = (stdout = ""): SshResult => ({ code: 0, stdout, stderr: "" });
const BARE = ok("bare=yes\n");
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
		const server = fakeServer([BARE, ok("version=0.5.0\nservice=yes\n"), running(24242)]);
		const steps: string[] = [];
		expect(await bootstrap(server, { onStep: (step) => steps.push(step) })).toEqual({
			protocol: "http:",
			port: 24242,
			ownerToken: TOKEN,
			undo: expect.any(Function),
		});
		expect(steps).toEqual(["connecting", "installing", "starting"]);
		expect(server.commands).toEqual([
			lookCommand(),
			installCommand("0.5.0"),
			lingerCommand(),
			serveCommand(24242),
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
			lingerCommand(),
			serveCommand(24242),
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

	test("a check that did not run stops the add before a service exists, so the next add checks again", async () => {
		const server = fakeServer([ok("version=0.5.0\n"), running(24242)], {
			code: 255,
			stdout: "",
			stderr: "ssh: connection reset",
		});
		await expect(bootstrap(server)).rejects.toMatchObject({ code: "ssh-failed" });
		expect(server.commands).toEqual([lookCommand(), lingerCommand()]);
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
	function look(files: Record<string, string>, danglingLink?: string) {
		const home = mkdtempSync(join(tmpdir(), "tr-look-"));
		homes.push(home);
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(home, name)), { recursive: true });
			writeFileSync(join(home, name), text.replaceAll("$HOME", home), { mode: 0o755 });
		}
		if (danglingLink) {
			mkdirSync(dirname(join(home, danglingLink)), { recursive: true });
			symlinkSync(join(home, "gone"), join(home, danglingLink));
		}
		const result = Bun.spawnSync(["sh", "-c", lookCommand().join(" ")], {
			cwd: home,
			env: { PATH: `${home}/on-path:/usr/bin:/bin`, HOME: home },
		});
		expect(result.exitCode).toBe(0);
		return readLook(result.stdout.toString());
	}
	const record = (pid: number, url = "http://127.0.0.1:4777") => JSON.stringify({ pid, url });
	const BINARY = { ".local/bin/thinkrail": "#!/bin/sh\necho 0.4.0\n" };

	test("nothing there", () => {
		expect(look({})).toEqual({ bare: true, version: null, service: false, host: null });
	});

	test("any trace of an earlier install means the server is not bare", () => {
		for (const trace of [
			".local/bin/thinkrail",
			".config/thinkrail/install.json",
			"on-path/thinkrail",
			".config/systemd/user/thinkrail.service",
			"Library/LaunchAgents/ai.thinkrail.serve.plist",
		]) {
			expect(look({ [trace]: "" })).toMatchObject({ bare: false, version: null });
			if (trace !== "on-path/thinkrail") expect(look({}, trace).bare).toBe(false);
		}
		expect(readLook("").bare).toBe(false);
	});

	test("an installed ThinkRail whose last host is gone", () => {
		expect(look({ ...BINARY, ".thinkrail/serve.json": record(2 ** 30) })).toEqual({
			bare: false,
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
		).toEqual({ bare: false, version: "0.4.0", service: true, host });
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
			).toEqual({ bare: false, version: null, service: true, host });
		}
	});

	test("a data directory is read back from the escapes of its service file", () => {
		for (const [path, text, dir] of [
			[
				".config/systemd/user/thinkrail.service",
				"[Service]\nEnvironment=THINKRAIL_DATA_DIR=$HOME/100%%\n",
				"100%",
			],
			[
				"Library/LaunchAgents/ai.thinkrail.serve.plist",
				"<key>THINKRAIL_DATA_DIR</key><string>$HOME/d&amp;d &lt;1&gt; &amp;lt;</string>\n",
				"d&d <1> &lt;",
			],
		] as const) {
			expect(
				look({
					[path]: text,
					[`${dir}/serve.json`]: record(process.pid),
					[`${dir}/access/owner-token`]: TOKEN,
				}).host,
			).toMatchObject({ port: 4777 });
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

describe("cancelling a bootstrap", () => {
	/** A server whose first `ssh` call that matches `when` is where the person cancels. */
	function cancelledAt(looks: readonly SshResult[], when: (command: string[]) => boolean) {
		const controller = new AbortController();
		const server = fakeServer(looks);
		const run = server.run.bind(server);
		return {
			controller,
			server: Object.assign(server, {
				async run(argv: readonly string[], timeoutMs: number, signal?: AbortSignal) {
					const result = await run(argv, timeoutMs, signal);
					if (when(argv.slice(argv.indexOf("--") + 2))) controller.abort(new Error("cancelled"));
					return result;
				},
			}),
		};
	}
	const isInstall = (command: string[]) => command.join(" ") === installCommand("0.5.0").join(" ");

	test("a cancel during the install stops there and removes what this attempt put on a bare server", async () => {
		const { controller, server } = cancelledAt([BARE], isInstall);
		await expect(bootstrap(server, { signal: controller.signal })).rejects.toThrow("cancelled");
		expect(server.commands).toEqual([lookCommand(), installCommand("0.5.0"), undoCommand(false)]);
	});

	test("a cancel that ends the install before it finished removes nothing: what is there may be another's", async () => {
		const controller = new AbortController();
		const server = fakeServer([BARE]);
		const run = server.run.bind(server);
		server.run = async (argv, timeoutMs, signal) => {
			const result = await run(argv, timeoutMs, signal);
			if (!isInstall(server.commands.at(-1) ?? [])) return result;
			controller.abort(new Error("cancelled"));
			return { code: 137, stdout: "", stderr: "" };
		};
		await expect(bootstrap(server, { signal: controller.signal })).rejects.toThrow("cancelled");
		expect(server.commands).toEqual([lookCommand(), installCommand("0.5.0")]);
	});

	test("a cancel while the service is installed lets that finish before the undo", async () => {
		const controller = new AbortController();
		const server = fakeServer([BARE]);
		const run = server.run.bind(server);
		const events: string[] = [];
		server.run = async (argv, timeoutMs, signal) => {
			const result = await run(argv, timeoutMs, signal);
			const command = server.commands.at(-1)?.join();
			if (command === undoCommand(true).join()) events.push("undo");
			if (command !== serveCommand(24242).join()) return result;
			controller.abort(new Error("cancelled"));
			expect(signal).toBeUndefined();
			await Bun.sleep(5);
			events.push("service written");
			return result;
		};
		await expect(bootstrap(server, { signal: controller.signal })).rejects.toThrow("cancelled");
		expect(events).toEqual(["service written", "undo"]);
	});

	test("a cancel before anything was installed changes nothing on the server", async () => {
		const { controller, server } = cancelledAt(
			[BARE],
			(command) => command.join() === lookCommand().join(),
		);
		await expect(bootstrap(server, { signal: controller.signal })).rejects.toThrow("cancelled");
		expect(server.commands).toEqual([lookCommand()]);
	});

	test("a server that had ThinkRail already is never undone", async () => {
		const { controller, server } = cancelledAt(
			[ok("version=0.5.0\n")],
			(command) => command.join() === serveCommand(24242).join(),
		);
		await expect(bootstrap(server, { signal: controller.signal })).rejects.toThrow("cancelled");
		expect(server.commands.at(-1)).toEqual(serveCommand(24242));
		const broken = cancelledAt([ok("version=\n")], isInstall);
		await expect(bootstrap(broken.server, { signal: broken.controller.signal })).rejects.toThrow(
			"cancelled",
		);
		expect(broken.server.commands.at(-1)).toEqual(installCommand("0.5.0"));
		const stopped = cancelledAt(
			[ok("version=0.4.0\nservice=yes\n")],
			(command) => command.join() === startCommand().join(),
		);
		await expect(bootstrap(stopped.server, { signal: stopped.controller.signal })).rejects.toThrow(
			"cancelled",
		);
		expect(stopped.server.commands.at(-1)).toEqual(startCommand());
	});

	describe("the undo script", () => {
		const UNIT = ".config/systemd/user/thinkrail.service";
		const AGENT = "Library/LaunchAgents/ai.thinkrail.serve.plist";
		const BINARY = ".local/bin/thinkrail";
		const RECORD = ".config/thinkrail/install.json";
		const KEPT = [".bashrc", ".thinkrail/serve.json", "apps/bin/thinkrail"];
		const homes: string[] = [];
		afterEach(() => {
			for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
		});

		/** Runs the undo over a home with `files`, beside stand-in service managers and a binary that records its calls. */
		function undo(served: boolean, files: readonly string[], stops = true) {
			const home = mkdtempSync(join(tmpdir(), "tr-undo-"));
			homes.push(home);
			const recorder = `#!/bin/sh\necho "\${0##*/} $*" >> "${home}/calls"\nexit ${stops ? 0 : 1}\n`;
			for (const name of ["calls", "bin/systemctl", "bin/launchctl", ...files]) {
				mkdirSync(dirname(join(home, name)), { recursive: true });
				writeFileSync(join(home, name), name === "calls" ? "" : recorder, { mode: 0o755 });
			}
			const result = Bun.spawnSync(["sh", "-c", undoCommand(served).join(" ")], {
				cwd: home,
				env: { PATH: `${home}/bin:/usr/bin:/bin`, HOME: home },
			});
			expect(result.exitCode).toBe(0);
			return {
				left: files.filter((name) => existsSync(join(home, name))),
				calls: readFileSync(join(home, "calls"), "utf8"),
			};
		}

		test("removes the service, the binary and its record, and nothing else", () => {
			const { left, calls } = undo(true, [UNIT, AGENT, BINARY, RECORD, ...KEPT]);
			expect(left).toEqual(KEPT);
			expect(calls).toContain("systemctl --user disable --now thinkrail\n");
			expect(calls).toContain("ai.thinkrail.serve\n");
			expect(calls).not.toContain("uninstall");
		});

		test("a service that could not be stopped keeps its files, its binary and the record", () => {
			for (const service of [UNIT, AGENT]) {
				const files = [service, BINARY, RECORD, ...KEPT];
				expect(undo(true, files, false).left).toEqual(files);
			}
		});

		test("before a service was installed, removes the binary but keeps all when a service appeared", () => {
			expect(undo(false, [BINARY, RECORD, ...KEPT])).toEqual({ left: KEPT, calls: "" });
			const others = [UNIT, BINARY, RECORD, ...KEPT];
			expect(undo(false, others)).toEqual({ left: others, calls: "" });
		});
	});

	test("the system ssh child is killed when the signal fires", async () => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(new Error("cancelled")), 50);
		const started = Date.now();
		await expect(
			systemSshRunner.run(["sleep", "30"], 60_000, controller.signal),
		).resolves.toMatchObject({
			code: expect.any(Number),
		});
		expect(Date.now() - started).toBeLessThan(5000);
	});

	test("a command and a tunnel open no console window", async () => {
		const spawned = spyOn(Bun, "spawn");
		try {
			await systemSshRunner.run([process.execPath, "--version"], 10_000);
			await systemSshRunner.spawn([process.execPath, "--version"]).exited;
			const options = spawned.mock.calls.map((call) => call[1]);
			expect(options).toHaveLength(2);
			for (const option of options) expect(option).toMatchObject({ windowsHide: true });
		} finally {
			spawned.mockRestore();
		}
	});
});
