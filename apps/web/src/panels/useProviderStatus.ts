import { isJbcentralConnected, type ProviderStatusReport } from "@thinkrail/contracts";
import { useEffect } from "react";
import { type ProviderStatusSnapshot, selectAllows, useAppStore } from "@/store";
import { getTransport } from "@/transport";

export function reportHasModelSource(report: ProviderStatusReport): boolean {
	return report.providers.some((p) => p.configured) || isJbcentralConnected(report.jbcentral);
}

let inflight: { version: number; read: Promise<void> } | null = null;

export function refreshProviderStatus(): Promise<void> {
	const state = useAppStore.getState();
	const version = state.providerStatusVersion;
	if (!selectAllows(state, "provider.status")) {
		state.installProviderStatus(version, null);
		return Promise.resolve();
	}
	if (inflight?.version === version) return inflight.read;
	const read = getTransport()
		.request("provider.status", {})
		.then(
			(report) => useAppStore.getState().installProviderStatus(version, report),
			() => useAppStore.getState().installProviderStatus(version, null),
		)
		.finally(() => {
			if (inflight?.read === read) inflight = null;
		});
	inflight = { version, read };
	return read;
}

export function reloadProviderStatus(): Promise<void> {
	useAppStore.getState().invalidateProviderStatus();
	return refreshProviderStatus();
}

export function useProviderStatus(): ProviderStatusSnapshot & { refreshing: boolean } {
	const version = useAppStore((s) => s.providerStatusVersion);
	const status = useAppStore((s) => s.providerStatus);
	const welcomed = useAppStore((s) => s.protocolVersion !== null);
	const stale = status.version !== version;

	useEffect(() => {
		if (stale && welcomed) void refreshProviderStatus();
	}, [stale, version, welcomed]);

	return { ...status, refreshing: stale };
}

export function useHasProvider(): boolean | null {
	useEffect(() => {
		useAppStore.getState().invalidateProviderStatus();
	}, []);
	const { report, failed } = useProviderStatus();
	if (report) return reportHasModelSource(report);
	return failed ? true : null;
}
