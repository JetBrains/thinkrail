import { describe, expect, test } from "bun:test";
import { LAUNCHD_LABEL, SERVICE_NAME, type ServiceInput, serviceDefinition } from "./service";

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

	test("no service elsewhere", () => {
		expect(serviceDefinition(input({ platform: "win32" }))).toBeNull();
	});
});
