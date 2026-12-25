import type { AccessWhoami } from "@thinkrail/contracts";
import { useAppStore } from "@/store";
import { recheckAccess } from "./boot";

let kept: AccessWhoami | null = null;
const listeners = new Set<() => void>();

function keep(who: AccessWhoami | null): void {
	kept = who;
	for (const listener of listeners) listener();
}

/** The host that signed this page out by restarting, while the page waits for its owner to sign in again. */
export const keptLock = (): AccessWhoami | null => kept;

export function subscribeKeptLock(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function keepKeysFromCoveredPage(event: KeyboardEvent): void {
	if (kept === null) return;
	event.stopImmediatePropagation();
	if (event.key === "Escape") event.preventDefault();
}

const isOwnerPage = (): boolean => useAppStore.getState().accessPrincipal?.kind === "owner";

/**
 * Rechecks who this page is each time the connection drops: re-signs after a restart, locks a revoked page. The
 * owner's page a restart signed out is covered instead of reloaded, so what was typed in it survives. Called before
 * the app renders, so that its key listener runs before the app's own.
 */
export function watchAccess(reload: () => void = () => location.reload()): () => void {
	let running = false;
	let hostWentAway = false;
	const recheck = async (): Promise<void> => {
		const answer = await recheckAccess();
		if (answer.kind === "unanswered") hostWentAway = true;
		if (answer.kind !== "locked") return;
		if (hostWentAway && isOwnerPage()) keep(answer.who);
		else reload();
	};
	globalThis.addEventListener("keydown", keepKeysFromCoveredPage, true);
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (state.welcomeGeneration !== previous.welcomeGeneration) {
			hostWentAway = false;
			if (kept === null) return;
			if (isOwnerPage()) keep(null);
			else reload();
			return;
		}
		if (state.status !== "disconnected" || previous.status === "disconnected" || running) return;
		running = true;
		void recheck().finally(() => {
			running = false;
		});
	});
	return () => {
		unsubscribe();
		globalThis.removeEventListener("keydown", keepKeysFromCoveredPage, true);
	};
}
