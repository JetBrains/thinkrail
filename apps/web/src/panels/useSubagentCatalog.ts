import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/store";
import { getTransport } from "@/transport";

export type AgentCatalog = SubagentCatalogEntry[] | "loading" | "failed";
const readCatalog = (workspaceId: string | undefined) =>
	getTransport().request("subagent.list", workspaceId ? { workspaceId } : {});

export function useSubagentCatalog(
	workspaceId: string | undefined,
	trusted: boolean,
	welcomeGeneration: number,
	read = readCatalog,
) {
	const [refreshVersion, setRefreshVersion] = useState(0);
	const providerVersion = useAppStore((s) => s.providerVersion);
	const models = useAppStore((s) => s.models);
	const context = useMemo(
		() => ({ workspaceId, trusted, welcomeGeneration, refreshVersion }),
		[workspaceId, trusted, welcomeGeneration, refreshVersion],
	);
	const identities = JSON.stringify(models.map(({ provider, id }) => [provider, id]));
	const locks = useMemo(() => ({ providerVersion, identities }), [providerVersion, identities]);
	const [loaded, setLoaded] = useState<{
		context: typeof context;
		locks: typeof locks;
		catalog: AgentCatalog;
	} | null>(null);
	useEffect(() => {
		let active = true;
		read(context.workspaceId).then(
			(entries) => {
				if (active) setLoaded({ context, locks, catalog: entries });
			},
			() => {
				if (active) setLoaded({ context, locks, catalog: "failed" });
			},
		);
		return () => {
			active = false;
		};
	}, [context, locks, read]);
	const current = loaded?.context === context ? loaded : null;
	const catalog: AgentCatalog =
		current && (current.locks === locks || Array.isArray(current.catalog))
			? current.catalog
			: "loading";
	return {
		catalog,
		checkingLocks: Array.isArray(catalog) && current?.locks !== locks,
		refresh: () => setRefreshVersion((version) => version + 1),
	};
}
