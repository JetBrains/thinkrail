import { GATEWAY_SPAWNER_KINDS, type GatewaySpawnerKind } from "@thinkrail/contracts";
import { type ContainerSpawnerOptions, createContainerSpawner } from "./container";
import { createOsUserSpawner, type OsUserSpawnerOptions, refuse } from "./osUser";
import type { HostSpawner } from "./spawner";

/** The gateway's "Spawner" setting: OS users or containers. */
export const SPAWNER_KINDS = GATEWAY_SPAWNER_KINDS;
export type SpawnerKind = GatewaySpawnerKind;

export function isSpawnerKind(value: unknown): value is SpawnerKind {
	return typeof value === "string" && (SPAWNER_KINDS as readonly string[]).includes(value);
}

/** The backend the gateway's setting names, built from that backend's options. */
export function createSpawner(kind: "os-user", options: OsUserSpawnerOptions): HostSpawner;
export function createSpawner(kind: "container", options: ContainerSpawnerOptions): HostSpawner;
export function createSpawner(
	kind: SpawnerKind,
	options: OsUserSpawnerOptions | ContainerSpawnerOptions,
): HostSpawner {
	if (kind === "container" && "engine" in options) return createContainerSpawner(options);
	if (kind === "os-user" && "thinkrailBinary" in options) return createOsUserSpawner(options);
	return refuse("SPAWNER_INVALID_SPEC", `no ${String(kind)} spawner for these options`);
}
