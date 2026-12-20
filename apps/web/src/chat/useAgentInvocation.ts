import { SUBAGENT_LAUNCH_TIMEOUT_MS, type SubagentCatalogEntry } from "@thinkrail/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	SettingsSection,
	selectSubagentsEnabledFor,
	selectSupportsAgentInvocation,
	useAppStore,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import {
	AGENT_COMMAND,
	type AgentInvocation,
	type AgentMenu,
	agentChoices,
} from "./agentInvocation";
import type { ComposerSubmitDisposition } from "./Composer";

export function useAgentInvocation(
	workspaceId: string,
	sessionId: string,
	draft: string,
	onStarted: () => void,
) {
	const supported = useAppStore(selectSupportsAgentInvocation);
	const connected = useAppStore((s) => s.status === "connected");
	const welcomeGeneration = useAppStore((s) => s.welcomeGeneration);
	const enabled = useAppStore((s) => selectSubagentsEnabledFor(s, workspaceId));
	const disabled = useAppStore((s) => s.disabledSubagents);
	const asking = draft.startsWith("@") || draft.startsWith(`/${AGENT_COMMAND}`);
	const readKey = JSON.stringify([workspaceId, welcomeGeneration, asking]);
	const [catalog, setCatalog] = useState<{
		readKey: string;
		workspaceId: string;
		entries: SubagentCatalogEntry[];
	} | null>(null);

	useEffect(() => {
		if (!supported || !connected) return;
		let active = true;
		getTransport()
			.request("subagent.list", { workspaceId })
			.then(
				(entries) => {
					if (active) setCatalog({ readKey, workspaceId, entries });
				},
				() => {},
			);
		return () => {
			active = false;
		};
	}, [supported, connected, readKey, workspaceId]);

	const menu = useMemo<AgentMenu | null>(
		() =>
			supported && catalog?.workspaceId === workspaceId
				? { enabled, agents: agentChoices(catalog.entries, disabled) }
				: null,
		[supported, catalog, workspaceId, enabled, disabled],
	);

	const start = useCallback(
		async (invocation: AgentInvocation): Promise<ComposerSubmitDisposition> => {
			try {
				const { childSessionId } = await getTransport().request(
					"subagent.start",
					{ workspaceId, sessionId, agent: invocation.agent, task: invocation.task },
					{ timeoutMs: SUBAGENT_LAUNCH_TIMEOUT_MS },
				);
				onStarted();
				useAppStore.getState().addUserAgentRun(sessionId, {
					childSessionId,
					roleName: invocation.agent,
					task: invocation.task,
				});
				return { accepted: true };
			} catch (error) {
				return { accepted: false, reason: errorText(error) };
			}
		},
		[workspaceId, sessionId, onStarted],
	);

	const openSettings = useCallback(
		() => useAppStore.getState().openSettings(SettingsSection.Subagents),
		[],
	);

	const entries = supported && catalog?.workspaceId === workspaceId ? catalog.entries : null;

	return { menu, catalog: entries, start: supported ? start : undefined, openSettings };
}
