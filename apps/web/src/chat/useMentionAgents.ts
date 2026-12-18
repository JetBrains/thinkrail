import { type MentionAgent, SUBAGENT_MENTIONS_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { useEffect, useState } from "react";
import { useAppStore } from "@/store";
import { getTransport } from "@/transport";

/** The chat's taggable agents, read once and again each time the `@` menu opens; `null` until the first answer or on an older host. */
export function useMentionAgents(
	sessionId: string,
	enabled: boolean,
	menuOpen: boolean,
): readonly MentionAgent[] | null {
	const [catalog, setCatalog] = useState<{ sessionId: string; agents: MentionAgent[] } | null>(
		null,
	);
	const supported = useAppStore(
		(state) => (state.protocolVersion ?? 0) >= SUBAGENT_MENTIONS_PROTOCOL_VERSION,
	);
	const loadedFor = catalog?.sessionId ?? null;
	useEffect(() => {
		if (!enabled || !supported) return;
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
	}, [sessionId, enabled, supported, menuOpen, loadedFor]);
	return catalog?.sessionId === sessionId ? catalog.agents : null;
}
