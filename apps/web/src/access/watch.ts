import type { AccessPrincipalSummary, AccessWhoami } from "@thinkrail/contracts";
import { useAppStore } from "@/store";
import { fetchWhoami } from "./api";
import { recheckAccess } from "./boot";

const CONFIRM_RETRY_MS = 1_000;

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
const generation = (): number => useAppStore.getState().welcomeGeneration;

/** An owner page gets a person id once the host has an owner person: that is still the same page. */
const isSomebodyElse = (
	before: AccessPrincipalSummary | null,
	now: AccessPrincipalSummary | null,
): boolean =>
	before !== null &&
	now !== null &&
	before.personId !== now.personId &&
	(before.personId !== undefined || now.kind !== "owner");

/**
 * Rechecks who this page is each time the connection drops: re-signs after a restart, locks a revoked page. The
 * owner's page a restart signed out is covered instead of reloaded, so what was typed in it survives; it shows again
 * only once the host it booted from (`hostId`, learned from the first welcome when null) names the owner over the
 * connection that is still open. Called before the app renders, so that its key listener runs before the app's own.
 */
export function watchAccess(
	hostId: string | null,
	reload: () => void = () => location.reload(),
): () => void {
	let bootedFrom = hostId;
	let running = false;
	let hostWentAway = false;
	let stopped = false;
	let confirming = 0;
	const recheck = async (): Promise<void> => {
		const asked = generation();
		const answer = await recheckAccess();
		if (asked !== generation()) return;
		if (answer.kind === "unanswered") hostWentAway = true;
		if (answer.kind !== "locked") return;
		if (hostWentAway && isOwnerPage() && bootedFrom !== null) keep(answer.who);
		else reload();
	};
	const confirmHost = async (attempt: number): Promise<void> => {
		if (stopped || attempt !== confirming) return;
		const who = await fetchWhoami().catch(() => null);
		if (stopped || attempt !== confirming) return;
		if (!who || who.principal.kind === "anonymous") {
			setTimeout(() => void confirmHost(attempt), CONFIRM_RETRY_MS);
			return;
		}
		if (
			(bootedFrom !== null && who.hostId !== bootedFrom) ||
			(kept !== null && who.principal.kind !== "owner")
		) {
			reload();
			return;
		}
		bootedFrom = who.hostId;
		if (kept !== null) keep(null);
	};
	globalThis.addEventListener("keydown", keepKeysFromCoveredPage, true);
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (state.welcomeGeneration !== previous.welcomeGeneration) {
			hostWentAway = false;
			confirming += 1;
			if (
				(kept !== null && !isOwnerPage()) ||
				isSomebodyElse(previous.accessPrincipal, state.accessPrincipal)
			) {
				reload();
			} else if (
				state.accessPrincipal &&
				(kept !== null || bootedFrom === null || previous.accessPrincipal)
			) {
				void confirmHost(confirming);
			}
			return;
		}
		if (state.status !== previous.status && state.status !== "connected") confirming += 1;
		if (state.status !== "disconnected" || previous.status === "disconnected") return;
		if (running || kept !== null) return;
		running = true;
		void recheck().finally(() => {
			running = false;
		});
	});
	return () => {
		stopped = true;
		unsubscribe();
		globalThis.removeEventListener("keydown", keepKeysFromCoveredPage, true);
	};
}
