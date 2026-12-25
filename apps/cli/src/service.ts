import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BootHostOptions, type BuildKind, dataDir } from "@thinkrail/server";

/** Which command a user service runs: a host (`thinkrail serve`) or a relay (`thinkrail relay`). */
export type ServiceRole = "serve" | "relay";

const ROLES: {
	readonly [R in ServiceRole]: {
		readonly unit: string;
		readonly label: string;
		readonly log: string;
		readonly description: string;
	};
} = {
	serve: {
		unit: "thinkrail.service",
		label: "ai.thinkrail.serve",
		log: "thinkrail-serve.log",
		description: "ThinkRail host (thinkrail serve)",
	},
	relay: {
		unit: "thinkrail-relay.service",
		label: "ai.thinkrail.relay",
		log: "thinkrail-relay.log",
		description: "ThinkRail relay (thinkrail relay)",
	},
};

export const SERVICE_NAME = ROLES.serve.unit;
export const LAUNCHD_LABEL = ROLES.serve.label;
export const RELAY_SERVICE_NAME = ROLES.relay.unit;
export const RELAY_LAUNCHD_LABEL = ROLES.relay.label;
const PRIVILEGED_PORT_LIMIT = 1024;
/** Passed through to the service, which otherwise starts with the service manager's environment. */
export const SERVICE_ENV_KEYS = [
	"THINKRAIL_DATA_DIR",
	"THINKRAIL_STATIC_DIR",
	"THINKRAIL_ACME_DIRECTORY",
	"THINKRAIL_ALLOWED_HOSTS",
] as const;

export function serviceEnvironment(
	from: Record<string, string | undefined>,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of SERVICE_ENV_KEYS) {
		const value = from[key];
		if (value?.trim()) env[key] = key === "THINKRAIL_DATA_DIR" ? dataDir() : value;
	}
	return env;
}

export interface ServiceInput {
	/** `serve` unless given; each role is a service of its own, so a host and a relay can both run. */
	role?: ServiceRole;
	platform: NodeJS.Platform;
	home: string;
	xdgConfigHome: string | undefined;
	uid: number;
	user: string;
	/** The program and its arguments: `<thinkrail> serve …` or `<thinkrail> relay …`. */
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
	role: ServiceRole;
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

function systemdUnit(input: ServiceInput, role: ServiceRole): ServiceDefinition {
	const { unit, description } = ROLES[role];
	const configHome = input.xdgConfigHome?.trim()
		? input.xdgConfigHome
		: join(input.home, ".config");
	const environment = Object.entries(input.env).map(
		([key, value]) => `Environment=${systemdWord(`${key}=${value}`)}`,
	);
	const content = [
		"[Unit]",
		`Description=${description}`,
		"",
		"[Service]",
		`ExecStart=${input.command.map(systemdWord).join(" ")}`,
		...environment,
		"Restart=always",
		"RestartSec=5",
		"",
		"[Install]",
		"WantedBy=default.target",
		"",
	].join("\n");
	const program = input.command[0] ?? "thinkrail";
	return {
		role,
		path: join(configHome, "systemd", "user", unit),
		content,
		steps: [
			{ argv: ["systemctl", "--user", "daemon-reload"] },
			{ argv: ["systemctl", "--user", "enable", "--now", unit] },
		],
		notes: [
			`Keep it running while you are logged out: sudo loginctl enable-linger ${input.user}`,
			...(input.lowestPort < PRIVILEGED_PORT_LIMIT
				? [
						`Let it bind port ${input.lowestPort}: sudo setcap cap_net_bind_service=+ep ${program}`,
						`(again after \`thinkrail update\` replaces the binary), then: systemctl --user restart ${unit}`,
					]
				: []),
			`Logs: journalctl --user -u ${unit} -f`,
		],
	};
}

function launchdAgent(input: ServiceInput, role: ServiceRole): ServiceDefinition {
	const { label } = ROLES[role];
	const path = join(input.home, "Library", "LaunchAgents", `${label}.plist`);
	const log = join(input.home, "Library", "Logs", ROLES[role].log);
	const env = Object.entries(input.env);
	const content = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		"<dict>",
		`\t<key>Label</key><string>${label}</string>`,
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
		role,
		path,
		content,
		steps: [
			{ argv: ["launchctl", "bootout", `gui/${input.uid}/${label}`], optional: true },
			{ argv: ["launchctl", "bootstrap", `gui/${input.uid}`, path] },
		],
		notes: [`Logs: ${log}`],
	};
}

const CAP_NET_BIND_SERVICE = 10n;

/** Whether the process may bind below 1024 only by `setcap` on its program, which replacing the program drops. */
export function bindsByFileCapability(uid: number, processStatus: string): boolean {
	const effective = /^CapEff:\s*([0-9a-f]+)$/m.exec(processStatus)?.[1];
	return (
		uid !== 0 &&
		effective !== undefined &&
		((BigInt(`0x${effective}`) >> CAP_NET_BIND_SERVICE) & 1n) === 1n
	);
}

const ownStatus = (): string =>
	process.platform === "linux" ? readFileSync("/proc/self/status", "utf8") : "";

/** How this `serve` gets its installed release running: a lost port right needs a person first; else ending is enough when a service manager starts it again. */
export function restartAfterUpdate(
	service: boolean,
	lowestPort: number,
	uid = process.getuid?.() ?? 0,
	processStatus = ownStatus(),
): NonNullable<BootHostOptions["hostUpdate"]>["restart"] {
	if (lowestPort < PRIVILEGED_PORT_LIMIT && bindsByFileCapability(uid, processStatus)) {
		return { by: "port" };
	}
	if (!service) return undefined;
	return { by: "self", end: () => process.kill(process.pid, "SIGTERM") };
}

/** The user service that runs `command` at login and keeps it up; null where none is supported. */
export function serviceDefinition(input: ServiceInput): ServiceDefinition | null {
	const role = input.role ?? "serve";
	if (input.platform === "linux") return systemdUnit(input, role);
	if (input.platform === "darwin") return launchdAgent(input, role);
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
	console.log(`The service is running \`thinkrail ${definition.role}\`.`);
	for (const note of definition.notes) console.log(note);
	return 0;
}

/** `--install`: the user service that runs this binary with `args` (`serve …`, `relay …`), its environment passed through. */
export function installUserService(
	role: ServiceRole,
	build: BuildKind,
	args: readonly string[],
	lowestPort: number,
): number {
	const program = build === "binary" ? [process.execPath] : [process.execPath, Bun.main];
	const definition = serviceDefinition({
		role,
		platform: process.platform,
		home: process.env.HOME ?? "",
		xdgConfigHome: process.env.XDG_CONFIG_HOME,
		uid: process.getuid?.() ?? 0,
		user: process.env.USER ?? "$USER",
		command: [...program, ...args],
		env: serviceEnvironment(process.env),
		lowestPort,
	});
	if (!definition) {
		console.error("--install supports Linux (systemd) and macOS (launchd).");
		return 1;
	}
	return installService(definition);
}
