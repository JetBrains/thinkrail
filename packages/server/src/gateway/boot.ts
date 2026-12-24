import { join } from "node:path";
import {
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	GATEWAY_CLAIM_PATH,
} from "@thinkrail/contracts";
import { initLogging } from "../log";
import { dataDir } from "../persistence";
import { createGateway, type GatewayOptions, type RunningGateway } from "./gateway";
import { gatewaySpawner, readSpawnerSetting } from "./spawnerSetting";

export interface BootGatewayOptions
	extends Omit<GatewayOptions, "spawner" | "personSocket" | "personDataDir"> {
	/** The thinkrail executable every person's host runs. */
	readonly thinkrailBinary: string;
	readonly verbose?: boolean;
	readonly appVersion?: string;
}

/** `thinkrail gateway`: logging, the Spawner setting's backend, the gateway, and a clean stop on SIGINT / SIGTERM. */
export async function bootGateway(options: BootGatewayOptions): Promise<RunningGateway> {
	await initLogging({
		...(options.verbose ? { level: "debug" as const } : {}),
		...(options.appVersion ? { appVersion: options.appVersion } : {}),
	});
	const { thinkrailBinary, verbose: _verbose, appVersion: _appVersion, ...rest } = options;
	const setting = readSpawnerSetting(options.dir ?? join(dataDir(), "gateway"));
	const gateway = await createGateway({ ...rest, ...gatewaySpawner(setting, thinkrailBinary) });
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
