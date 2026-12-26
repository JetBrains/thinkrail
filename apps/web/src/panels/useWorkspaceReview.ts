import { useState } from "react";
import { useAppStore } from "../store";
import { getTransport } from "../transport";
import { useReadableWorkspace, useWorkspaceRead } from "./useWorkspaceRead";

export function useWorkspaceReview(workspaceId: string | null): { failed: boolean } {
	const [failedFor, setFailedFor] = useState<string | null>(null);
	const readable = useReadableWorkspace(workspaceId, "review.get");
	useWorkspaceRead(readable, (id) => getTransport().request("review.get", { workspaceId: id }), {
		onResult: (result, id) => {
			setFailedFor(null);
			useAppStore.getState().setWorkspaceReview(id, result);
		},
		onFailure: (id) => setFailedFor(id),
	});
	return { failed: failedFor !== null && failedFor === workspaceId };
}
