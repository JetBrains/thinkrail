import type { PeerNotify } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { type ReactNode, useState } from "react";
import {
	selectPeerOf,
	selectPeerSpawnerTitle,
	selectWorkspaceById,
	toast,
	useAppStore,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import { openWorkspace } from "./openWorkspace";
import { PeerLineageChip } from "./PeerLineageChip";

export function usePeerLineage(workspaceId: string, sessionId: string): ReactNode {
	const t = useT();
	const peerOf = useAppStore((state) => selectPeerOf(state, workspaceId, sessionId));
	const parentTitle = useAppStore((state) =>
		selectPeerSpawnerTitle(t, state, workspaceId, sessionId),
	);
	const [pending, setPending] = useState(false);
	if (!peerOf) return null;
	const setNotify = (notify: PeerNotify) => {
		setPending(true);
		getTransport()
			.request("session.setPeerNotify", { workspaceId, sessionId, notify })
			.catch((err: unknown) => toast.error(errorText(err), t("chat.peer.notifyFailed")))
			.finally(() => setPending(false));
	};
	const openParent = () => {
		const projectId = selectWorkspaceById(useAppStore.getState(), workspaceId)?.projectId;
		if (projectId)
			void openWorkspace({ workspaceId, projectId, sessionId: peerOf.spawnerSessionId });
	};
	return (
		<PeerLineageChip
			parentTitle={parentTitle}
			notify={peerOf.notify}
			orphaned={peerOf.orphaned === true}
			pending={pending}
			onNotify={setNotify}
			onOpenParent={openParent}
		/>
	);
}
