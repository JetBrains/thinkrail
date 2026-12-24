import { join } from "node:path";
import {
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	GATEWAY_CLAIM_PATH,
	type GatewaySpawnerSetting,
} from "@thinkrail/contracts";
import { initLogging } from "../log";
import { dataDir } from "../persistence";
import { requireSharedBinary } from "./binary";
import { createGateway, type GatewayOptions, type RunningGateway } from "./gateway";
import { gatewaySpawner, readSpawnerSetting, writeSpawnerSetting } from "./spawnerSetting";

export interface BootGatewayOptions
	extends Omit<GatewayOptions, "spawner" | "personSocket" | "personDataDir" | "spawnerChoice"> {
	/** The thinkrail executable every person's host runs. */
	readonly thinkrailBinary: string;
	/** `--spawner …`: replaces the stored Spawner setting, once it builds. */
	readonly spawnerSetting?: GatewaySpawnerSetting;
	readonly verbose?: boolean;
	readonly appVersion?: string;
}

/** `thinkrail gateway`: logging, the Spawner setting's backend (the flag's, kept, else the stored one), the gateway, and a clean stop on SIGINT / SIGTERM. */
export async function bootGateway(options: BootGatewayOptions): Promise<RunningGateway> {
	await initLogging({
		...(options.verbose ? { level: "debug" as const } : {}),
		...(options.appVersion ? { appVersion: options.appVersion } : {}),
	});
	const {
		thinkrailBinary,
		spawnerSetting,
		verbose: _verbose,
		appVersion: _appVersion,
		...rest
	} = options;
	const dir = options.dir ?? join(dataDir(), "gateway");
	const setting = spawnerSetting ?? readSpawnerSetting(dir);
	const build = (chosen: GatewaySpawnerSetting) => {
		if (chosen.kind === "os-user") requireSharedBinary(thinkrailBinary);
		return gatewaySpawner(chosen, thinkrailBinary);
	};
	const backend = build(setting);
	if (spawnerSetting) writeSpawnerSetting(dir, spawnerSetting);
	const gateway = await createGateway({ ...rest, ...backend, spawnerChoice: { setting, build } });
	const onSignal = (): void => {
		gateway.stop();
		process.exit(0);
	};
	process.once("SIGINT", onSignal);
	process.once("SIGTERM", onSignal);
	return gateway;
}

/** The link that makes its opener the gateway's admin; the token and the key fingerprint ride the fragment. */
export function gatewayClaimUrl(origin: string, token: string, linkFingerprint: string): string {
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: token,
		[ACCESS_LINK_FINGERPRINT_KEY]: linkFingerprint,
	});
	return `${origin}${GATEWAY_CLAIM_PATH}#${fragment}`;
}
