import type { MentionAgent } from "@thinkrail/contracts";
import { useEffect, useState } from "react";
import { getTransport } from "@/transport";

/** The chat's taggable agents, read once and again each time the `@` menu opens; `null` until the first answer. */
export function useMentionAgents(
	sessionId: string,
	enabled: boolean,
	menuOpen: boolean,
): readonly MentionAgent[] | null {
	const [catalog, setCatalog] = useState<{ sessionId: string; agents: MentionAgent[] } | null>(
		null,
	);
	const loadedFor = catalog?.sessionId ?? null;
	useEffect(() => {
		if (!enabled) return;
		if (!menuOpen && loadedFor === sessionId) return;
		let cancelled = false;
		getTransport()
			.request("subagent.mentionCatalog", { sessionId })
			.then((agents) => {
				if (!cancelled) setCatalog({ sessionId, agents });
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [sessionId, enabled, menuOpen, loadedFor]);
	return catalog?.sessionId === sessionId ? catalog.agents : null;
}
