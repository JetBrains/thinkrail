import type { AccessPrincipalSummary, AccessWhoami } from "@thinkrail/contracts";
import { useAppStore } from "@/store";
import { fetchWhoami } from "./api";
import { recheckAccess } from "./boot";
import { keepUnsentText, ownerOf, restoreUnsentText, type UnansweredMessage } from "./unsentText";

const CONFIRM_RETRY_MS = 1_000;
/** A load that has not replaced the page by then was cancelled, or is slow: each next one is left twice as long. */
const RELOAD_RETRY_MS = 30_000;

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

export interface WatchAccessOptions {
	/** Ends the page's connection, so that nothing is sent any more, and answers the messages it got no answer for. */
	readonly leave?: () => readonly UnansweredMessage[];
	readonly reload?: () => void;
}

/**
 * Rechecks who this page is each time the connection drops: re-signs after a restart, locks a revoked page. The
 * owner's page a restart signed out is covered instead of reloaded, so what was typed in it survives; it shows again
 * only once the host it booted from (learned from the first welcome when `booted` is null) names the owner over the
 * connection that is still open. A page behind a team gateway loads again instead, which signs it in there, and what
 * was typed comes back with it. Called before the app renders, so that its key listener runs before the app's own.
 */
export function watchAccess(
	booted: AccessWhoami | null,
	{ leave = () => [], reload = () => location.reload() }: WatchAccessOptions = {},
): () => void {
	let bootedFrom = booted?.hostId ?? null;
	let viaGateway = booted?.viaGateway === true;
	let stopRestoring = booted ? restoreUnsentText(booted) : null;
	let running = false;
	let hostWentAway = false;
	let stopped = false;
	let reloadedAt: number | null = null;
	let reloadRetryMs = RELOAD_RETRY_MS;
	let confirming = 0;
	let textOwner: string | null = null;
	const keepText = (): void => {
		const unanswered = leave();
		if (textOwner !== null) keepUnsentText(textOwner, unanswered);
	};
	/** The page stays usable until the new one is there, so what it holds is taken only as it goes. */
	const loadAgain = (): void => {
		const now = performance.now();
		if (reloadedAt !== null) {
			if (now - reloadedAt < reloadRetryMs) return;
			reloadRetryMs *= 2;
		}
		reloadedAt = now;
		const { accessPrincipal } = useAppStore.getState();
		textOwner = bootedFrom === null ? null : ownerOf(bootedFrom, accessPrincipal?.personId);
		globalThis.addEventListener("pagehide", keepText, { once: true });
		reload();
	};
	const recheck = async (): Promise<void> => {
		const asked = generation();
		const answer = await recheckAccess();
		if (asked !== generation()) return;
		if (answer.kind === "unanswered") hostWentAway = true;
		if (answer.kind !== "locked") return;
		if (viaGateway) loadAgain();
		else if (hostWentAway && isOwnerPage() && bootedFrom !== null) keep(answer.who);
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
		viaGateway = who.viaGateway === true;
		stopRestoring ??= restoreUnsentText(who);
		if (kept !== null) keep(null);
	};
	globalThis.addEventListener("keydown", keepKeysFromCoveredPage, true);
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (state.welcomeGeneration !== previous.welcomeGeneration) {
			hostWentAway = false;
			reloadedAt = null;
			reloadRetryMs = RELOAD_RETRY_MS;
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
		stopRestoring?.();
		globalThis.removeEventListener("pagehide", keepText);
		globalThis.removeEventListener("keydown", keepKeysFromCoveredPage, true);
	};
}
