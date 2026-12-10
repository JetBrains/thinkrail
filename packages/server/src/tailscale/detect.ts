import type { LocalApi } from "./localApi";

export const DETECT_TTL_MS = 30_000;

export interface TailscaleDetection {
	available: boolean;
	selfDnsName?: string;
	tailnet?: string;
}

export type TailscaleDetector = () => Promise<TailscaleDetection>;

/** Whether a logged-in tailscaled runs here, asked at most once per 30 s. */
export function createTailscaleDetector(options: {
	localApi: Pick<LocalApi, "status">;
	now?: () => number;
}): TailscaleDetector {
	const now = options.now ?? Date.now;
	let cached: { at: number; detection: Promise<TailscaleDetection> } | null = null;

	async function probe(): Promise<TailscaleDetection> {
		const status = await options.localApi.status();
		if (status?.backendState !== "Running") return { available: false };
		return {
			available: true,
			...(status.selfDnsName ? { selfDnsName: status.selfDnsName } : {}),
			...(status.tailnet ? { tailnet: status.tailnet } : {}),
		};
	}

	return () => {
		const at = now();
		if (!cached || at - cached.at >= DETECT_TTL_MS) cached = { at, detection: probe() };
		return cached.detection;
	};
}
