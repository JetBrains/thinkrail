import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GatewaySpawnerSetting } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { writeSecretFile } from "@thinkrail/shared/secretFile";
import {
	CONTAINER_HOME,
	type CommandRunner,
	createSpawner,
	type HostSpawner,
	isSpawnerKind,
	runtimeDirFor,
} from "../spawner";
import { runCommand } from "./command";

const SETTING_FILE = "spawner.json";
const SOCKET_NAME = "host.sock";
/** The container backend's root-only socket root, one directory per person under it. */
export const CONTAINER_SOCKET_ROOT = "/run/thinkrail-containers";

/** A backend, and where each person's socket and data directory live under it. */
export interface HostBackend {
	readonly spawner: HostSpawner;
	readonly personSocket: (osUser: string) => string;
	readonly personDataDir: (osUser: string) => string;
}

/** A backend beside the setting it was built from; none for a fixed one. */
export interface GatewaySpawner {
	readonly backend: HostBackend;
	readonly setting?: GatewaySpawnerSetting;
}

/** Where the OS-user backend keeps a person's socket and their host's data directory. */
export const OS_USER_LAYOUT = {
	personSocket: (osUser: string): string => `${runtimeDirFor(osUser)}/${SOCKET_NAME}`,
	personDataDir: (osUser: string): string => `/home/${osUser}/.thinkrail`,
} as const;

const invalid = (message: string): never => {
	throw new CodedError("SPAWNER_INVALID_SPEC", `${SETTING_FILE}: ${message}`);
};

/** Reads an untrusted setting; the container backend validates the engine, image and network itself. */
export function parseSpawnerSetting(value: unknown): GatewaySpawnerSetting {
	if (typeof value !== "object" || value === null) return invalid("not an object");
	const { kind, engine, image, network } = value as Record<string, unknown>;
	if (!isSpawnerKind(kind)) return invalid("kind must be os-user or container");
	if (kind === "os-user") return { kind };
	if (engine !== "docker" && engine !== "podman") return invalid("engine must be docker or podman");
	if (typeof image !== "string") return invalid("image must be a string");
	if (network !== undefined && typeof network !== "string")
		return invalid("network must be a string");
	return { kind, engine, image, ...(network === undefined ? {} : { network }) };
}

/** Keeps the setting in `<dir>/spawner.json` (0600), for every later start. */
export function writeSpawnerSetting(dir: string, setting: GatewaySpawnerSetting): void {
	writeSecretFile(join(dir, SETTING_FILE), `${JSON.stringify(setting, null, "\t")}\n`);
}

/** The Spawner setting the admin page shows and changes: the one in use, and how another becomes a backend. */
export interface SpawnerChoice {
	readonly setting: GatewaySpawnerSetting;
	/** Builds the setting's backend; an invalid one (an image the backend refuses) is `SPAWNER_INVALID_SPEC`. */
	build(setting: GatewaySpawnerSetting): HostBackend;
}

/** The setting `<dir>/spawner.json` holds; OS users while there is none. */
export function readSpawnerSetting(dir: string): GatewaySpawnerSetting {
	let text: string;
	try {
		text = readFileSync(join(dir, SETTING_FILE), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "os-user" };
		return invalid("cannot be read");
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return invalid("not JSON");
	}
	return parseSpawnerSetting(value);
}

/** Builds the setting's backend through `createSpawner`, with the command runner the gateway runs as root. */
export function gatewaySpawner(
	setting: GatewaySpawnerSetting,
	thinkrailBinary: string,
	run: CommandRunner = runCommand,
): HostBackend {
	if (setting.kind === "os-user") {
		return {
			spawner: createSpawner("os-user", { run, thinkrailBinary }),
			...OS_USER_LAYOUT,
		};
	}
	return {
		spawner: createSpawner("container", {
			engine: setting.engine,
			image: setting.image,
			run,
			socketRoot: CONTAINER_SOCKET_ROOT,
			...(setting.network === undefined ? {} : { network: setting.network }),
		}),
		personSocket: (osUser) => `${CONTAINER_SOCKET_ROOT}/${osUser}/${SOCKET_NAME}`,
		personDataDir: () => `${CONTAINER_HOME}/.thinkrail`,
	};
}
