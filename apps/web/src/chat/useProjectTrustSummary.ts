import type { ProjectTrustSummary } from "@thinkrail/contracts";
import { useEffect, useState } from "react";
import { selectAllows, selectSupportsProjectTrust, useAppStore } from "@/store";
import { getTransport } from "@/transport";

const NOTHING_GATED: ProjectTrustSummary = {
	aliasSkills: [],
	piResources: [],
	mcpServers: 0,
};

export function useProjectTrustSummary(
	projectId: string,
	enabled = true,
): ProjectTrustSummary | null {
	const supportsProjectTrust = useAppStore(selectSupportsProjectTrust);
	const allowed = useAppStore((s) => selectAllows(s, "project.trustSummary", { projectId }));
	const [summary, setSummary] = useState<ProjectTrustSummary | null>(null);

	useEffect(() => {
		if (!enabled) return;
		if (!allowed) {
			setSummary(NOTHING_GATED);
			return;
		}
		let cancelled = false;
		setSummary(null);
		const transport = getTransport();
		const read = supportsProjectTrust
			? transport.request("project.trustSummary", { projectId })
			: transport
					.request("project.aliasSkills", { projectId })
					.then((aliasSkills) => ({ ...NOTHING_GATED, aliasSkills }));
		read
			.then((next) => {
				if (!cancelled) setSummary(next);
			})
			.catch(() => {
				if (!cancelled) setSummary(NOTHING_GATED);
			});
		return () => {
			cancelled = true;
		};
	}, [allowed, enabled, projectId, supportsProjectTrust]);

	return summary;
}
