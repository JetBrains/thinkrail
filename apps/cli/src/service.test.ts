import { describe, expect, test } from "bun:test";
import {
	bindsByFileCapability,
	LAUNCHD_LABEL,
	RELAY_LAUNCHD_LABEL,
	RELAY_SERVICE_NAME,
	restartAfterUpdate,
	SERVICE_NAME,
	type ServiceInput,
	serviceDefinition,
	serviceEnvironment,
} from "./service";

const input = (overrides: Partial<ServiceInput>): ServiceInput => ({
	platform: "linux",
	home: "/home/dana",
	xdgConfigHome: undefined,
	uid: 1000,
	user: "dana",
	command: ["/home/dana/.local/bin/thinkrail", "serve", "--public", "--port", "443"],
	env: {},
	lowestPort: 80,
	...overrides,
});

describe("serviceDefinition", () => {
	test("a systemd user unit on Linux, with the port capability spelled out", () => {
		const unit = serviceDefinition(
			input({ env: { THINKRAIL_DATA_DIR: "/srv/thinkrail data" }, xdgConfigHome: "/cfg" }),
		);
		expect(unit?.path).toBe(`/cfg/systemd/user/${SERVICE_NAME}`);
		expect(unit?.content).toContain(
			"ExecStart=/home/dana/.local/bin/thinkrail serve --public --port 443\n",
		);
		expect(unit?.content).toContain('Environment="THINKRAIL_DATA_DIR=/srv/thinkrail data"\n');
		expect(unit?.content).toContain("WantedBy=default.target");
		expect(unit?.content).toContain("Restart=always\n");
		expect(unit?.steps.map((step) => step.argv)).toEqual([
			["systemctl", "--user", "daemon-reload"],
			["systemctl", "--user", "enable", "--now", SERVICE_NAME],
		]);
		expect(unit?.notes.join("\n")).toContain(
			"sudo setcap cap_net_bind_service=+ep /home/dana/.local/bin/thinkrail",
		);
		expect(unit?.notes.join("\n")).toContain("loginctl enable-linger dana");
	});

	test("unit words escape systemd specifiers, variables and quotes", () => {
		const unit = serviceDefinition(
			input({
				command: ["/opt/t r/thinkrail", "serve", "--socket", '/run/a"%$b.sock'],
				lowestPort: 24242,
			}),
		);
		expect(unit?.content).toContain(
			'ExecStart="/opt/t r/thinkrail" serve --socket "/run/a\\"%%$$b.sock"\n',
		);
		expect(unit?.notes.join("\n")).not.toContain("setcap");
		expect(unit?.path).toBe(`/home/dana/.config/systemd/user/${SERVICE_NAME}`);
	});

	test("a launchd agent on macOS that keeps the host alive", () => {
		const agent = serviceDefinition(
			input({
				platform: "darwin",
				uid: 501,
				home: "/Users/dana",
				env: { THINKRAIL_DATA_DIR: "/d&d" },
			}),
		);
		expect(agent?.path).toBe(`/Users/dana/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`);
		expect(agent?.content).toContain("<string>/home/dana/.local/bin/thinkrail</string>");
		expect(agent?.content).toContain("<key>THINKRAIL_DATA_DIR</key><string>/d&amp;d</string>");
		expect(agent?.content).toContain("<key>KeepAlive</key><true/>");
		expect(agent?.steps).toEqual([
			{ argv: ["launchctl", "bootout", `gui/501/${LAUNCHD_LABEL}`], optional: true },
			{ argv: ["launchctl", "bootstrap", "gui/501", agent?.path ?? ""] },
		]);
	});

	test("the allowed host names reach the service on both platforms, and nothing unlisted does", () => {
		const env = serviceEnvironment({
			THINKRAIL_ALLOWED_HOSTS: "host.example,.corp.example",
			THINKRAIL_STATIC_DIR: " ",
			THINKRAIL_PORT: "1",
		});
		expect(env).toEqual({ THINKRAIL_ALLOWED_HOSTS: "host.example,.corp.example" });
		expect(serviceDefinition(input({ env }))?.content).toContain(
			"Environment=THINKRAIL_ALLOWED_HOSTS=host.example,.corp.example\n",
		);
		expect(serviceDefinition(input({ env, platform: "darwin" }))?.content).toContain(
			"<key>THINKRAIL_ALLOWED_HOSTS</key><string>host.example,.corp.example</string>",
		);
	});

	test("a relay is a service of its own beside a host's, on both platforms", () => {
		const command = ["/home/dana/.local/bin/thinkrail", "relay", "--port", "443"];
		const unit = serviceDefinition(input({ role: "relay", command }));
		expect(unit?.role).toBe("relay");
		expect(unit?.path).toBe(`/home/dana/.config/systemd/user/${RELAY_SERVICE_NAME}`);
		expect(RELAY_SERVICE_NAME).not.toBe(SERVICE_NAME);
		expect(unit?.content).toContain("Description=ThinkRail relay (thinkrail relay)\n");
		expect(unit?.content).toContain("ExecStart=/home/dana/.local/bin/thinkrail relay --port 443\n");
		expect(unit?.steps.at(-1)?.argv).toEqual([
			"systemctl",
			"--user",
			"enable",
			"--now",
			RELAY_SERVICE_NAME,
		]);
		expect(unit?.notes.join("\n")).toContain(`journalctl --user -u ${RELAY_SERVICE_NAME}`);
		const agent = serviceDefinition(
			input({ role: "relay", command, platform: "darwin", uid: 501, home: "/Users/dana" }),
		);
		expect(agent?.path).toBe(`/Users/dana/Library/LaunchAgents/${RELAY_LAUNCHD_LABEL}.plist`);
		expect(RELAY_LAUNCHD_LABEL).not.toBe(LAUNCHD_LABEL);
		expect(agent?.content).toContain("/Users/dana/Library/Logs/thinkrail-relay.log");
		expect(agent?.steps[0]?.argv).toEqual([
			"launchctl",
			"bootout",
			`gui/501/${RELAY_LAUNCHD_LABEL}`,
		]);
		expect(serviceDefinition(input({}))?.role).toBe("serve");
	});

	test("no service elsewhere", () => {
		expect(serviceDefinition(input({ platform: "win32" }))).toBeNull();
	});
});

describe("restartAfterUpdate", () => {
	test("only a host that a service manager starts again ends itself", () => {
		expect(restartAfterUpdate(false, 24242)).toBeUndefined();
		expect(restartAfterUpdate(true, 24242)?.by).toBe("self");
	});

	const status = (effective: string) => `Name:\tthinkrail\nCapEff:\t${effective}\n`;

	test("a host on a low port says that the right to it comes first, however it was started", () => {
		for (const service of [true, false]) {
			expect(restartAfterUpdate(service, 80, 1000, status("0000000000000400"))).toEqual({
				by: "port",
			});
		}
		expect(restartAfterUpdate(false, 24242, 1000, status("0000000000000400"))).toBeUndefined();
		expect(restartAfterUpdate(false, 80, 0, status("000001ffffffffff"))).toBeUndefined();
	});

	test("a program that lost its file capability could not bind its port again", () => {
		expect(bindsByFileCapability(1000, status("0000000000000400"))).toBe(true);
		expect(bindsByFileCapability(1000, status("0000000000000000"))).toBe(false);
		expect(bindsByFileCapability(0, status("000001ffffffffff"))).toBe(false);
		expect(bindsByFileCapability(1000, "")).toBe(false);
	});
});
