import { ensureSessionAttached, hasSession } from "../agent";
import { getWorkspace } from "../workspaces";
import { resourceLocator } from "./accessGate";
import { assertChatOpen } from "./chats";

const reopening = new Map<string, Promise<void>>();

async function reopen(sessionId: string, workspaceId: string | undefined): Promise<void> {
	if (workspaceId === undefined) return;
	await ensureSessionAttached(sessionId, workspaceId, getWorkspace(workspaceId).worktreePath);
}

export async function withOpenSession<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
	const workspaceId = resourceLocator.workspaceOfSession(sessionId);
	const assertOpen = () => {
		if (workspaceId !== undefined) assertChatOpen(workspaceId);
	};
	assertOpen();
	let pending = reopening.get(sessionId);
	if (!pending) {
		if (hasSession(sessionId)) return run();
		pending = reopen(sessionId, workspaceId).finally(() => reopening.delete(sessionId));
		reopening.set(sessionId, pending);
	}
	await pending.finally(assertOpen);
	return run();
}
