import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SERVICE_NAME = "thinkrail.service";
export const LAUNCHD_LABEL = "ai.thinkrail.serve";
const PRIVILEGED_PORT_LIMIT = 1024;
/** Passed through to the service, which otherwise starts with the service manager's environment. */
export const SERVICE_ENV_KEYS = [
	"THINKRAIL_DATA_DIR",
	"THINKRAIL_STATIC_DIR",
	"THINKRAIL_ACME_DIRECTORY",
] as const;

export interface ServiceInput {
	platform: NodeJS.Platform;
	home: string;
	xdgConfigHome: string | undefined;
	uid: number;
	user: string;
	/** The program and its arguments: `<thinkrail> serve …`. */
	command: readonly string[];
	env: Readonly<Record<string, string>>;
	/** The lowest port the host binds; below 1024 Linux needs the bind capability. */
	lowestPort: number;
}

export interface ServiceStep {
	argv: string[];
	/** A step allowed to fail (unloading a service that is not loaded yet). */
	optional?: boolean;
}

export interface ServiceDefinition {
	path: string;
	content: string;
	steps: ServiceStep[];
	notes: string[];
}

function systemdWord(word: string): string {
	const escaped = word.replace(/%/g, "%%").replace(/\$/g, "$$$$");
	if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(escaped)) return escaped;
	return `"${escaped.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const xml = (text: string): string =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function systemdUnit(input: ServiceInput): ServiceDefinition {
	const configHome = input.xdgConfigHome?.trim()
		? input.xdgConfigHome
		: join(input.home, ".config");
	const environment = Object.entries(input.env).map(
		([key, value]) => `Environment=${systemdWord(`${key}=${value}`)}`,
	);
	const content = [
		"[Unit]",
		"Description=ThinkRail host (thinkrail serve)",
		"",
		"[Service]",
		`ExecStart=${input.command.map(systemdWord).join(" ")}`,
		...environment,
		"Restart=on-failure",
		"RestartSec=5",
		"",
		"[Install]",
		"WantedBy=default.target",
		"",
	].join("\n");
	const program = input.command[0] ?? "thinkrail";
	return {
		path: join(configHome, "systemd", "user", SERVICE_NAME),
		content,
		steps: [
			{ argv: ["systemctl", "--user", "daemon-reload"] },
			{ argv: ["systemctl", "--user", "enable", "--now", SERVICE_NAME] },
		],
		notes: [
			`Keep it running while you are logged out: sudo loginctl enable-linger ${input.user}`,
			...(input.lowestPort < PRIVILEGED_PORT_LIMIT
				? [
						`Let it bind port ${input.lowestPort}: sudo setcap cap_net_bind_service=+ep ${program}`,
						"(again after `thinkrail update` replaces the binary), then: systemctl --user restart thinkrail",
					]
				: []),
			`Logs: journalctl --user -u ${SERVICE_NAME} -f`,
		],
	};
}

function launchdAgent(input: ServiceInput): ServiceDefinition {
	const path = join(input.home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
	const log = join(input.home, "Library", "Logs", "thinkrail-serve.log");
	const env = Object.entries(input.env);
	const content = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		`\t<key>Label</key><string>${LAUNCHD_LABEL}</string>`,
		"\t<key>ProgramArguments</key>",
		"\t<array>",
		...input.command.map((word) => `\t\t<string>${xml(word)}</string>`),
		"\t</array>",
		...(env.length
			? [
					"\t<key>EnvironmentVariables</key>",
					"\t<dict>",
					...env.map(([key, value]) => `\t\t<key>${xml(key)}</key><string>${xml(value)}</string>`),
					"\t</dict>",
				]
			: []),
		"\t<key>RunAtLoad</key><true/>",
		"\t<key>KeepAlive</key><true/>",
		`\t<key>StandardOutPath</key><string>${xml(log)}</string>`,
		`\t<key>StandardErrorPath</key><string>${xml(log)}</string>`,
		"</dict>",
		"</plist>",
		"",
	].join("\n");
	return {
		path,
		content,
		steps: [
			{ argv: ["launchctl", "bootout", `gui/${input.uid}/${LAUNCHD_LABEL}`], optional: true },
			{ argv: ["launchctl", "bootstrap", `gui/${input.uid}`, path] },
		],
		notes: [`Logs: ${log}`],
	};
}

/** The user service that runs `command` at login and keeps it up; null where none is supported. */
export function serviceDefinition(input: ServiceInput): ServiceDefinition | null {
	if (input.platform === "linux") return systemdUnit(input);
	if (input.platform === "darwin") return launchdAgent(input);
	return null;
}

/** Writes the service and starts it, printing what the user still has to do; returns the exit code. */
export function installService(definition: ServiceDefinition): number {
	mkdirSync(dirname(definition.path), { recursive: true });
	writeFileSync(definition.path, definition.content);
	console.log(`Wrote ${definition.path}`);
	for (const step of definition.steps) {
		const output = step.optional ? "ignore" : "inherit";
		const result = Bun.spawnSync(step.argv, { stdout: output, stderr: output });
		if (result.exitCode !== 0 && !step.optional) {
			console.error(`\`${step.argv.join(" ")}\` failed (exit ${result.exitCode}).`);
			return 1;
		}
	}
	console.log("The service is running `thinkrail serve`.");
	for (const note of definition.notes) console.log(note);
	return 0;
}
