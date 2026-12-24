import { SHARE_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { useEffect, useLayoutEffect } from "react";
import { selectSelfPersonId, useAppStore } from "../store";
import { getTransport } from "../transport";

const TYPING_REFRESH_MS = 3_000;
const TYPING_IDLE_MS = 4_000;

const shownChats: string[] = [];
let reported: { key: string; at: number } | null = null;

/** The connection that can be told, once its welcome came; null until then. */
function connectedHost(state: ReturnType<typeof useAppStore.getState>): number | null {
	if (state.status !== "connected" || (state.protocolVersion ?? 0) < SHARE_PROTOCOL_VERSION) {
		return null;
	}
	return state.connectionGeneration;
}

function reportPresence(typing: boolean): void {
	const generation = connectedHost(useAppStore.getState());
	if (generation === null) return;
	const sessionId = shownChats.at(-1) ?? null;
	const key = `${generation}:${sessionId}:${typing}`;
	const now = Date.now();
	if (reported?.key === key && !(typing && now - reported.at >= TYPING_REFRESH_MS)) return;
	reported = { key, at: now };
	void getTransport()
		.request("presence.update", { sessionId, typing })
		.catch(() => {});
}

/** Whether anyone but this connection's person looks at the chat, so typing is worth telling. */
function othersLook(sessionId: string): boolean {
	const state = useAppStore.getState();
	const self = selectSelfPersonId(state);
	return (state.presence[sessionId] ?? []).some((viewer) => viewer.id !== self);
}

/** Reports the chat this client shows (the newest chat view) and, while others look, typing (`presence.update`). */
export function usePresenceReport(sessionId: string, draft: string): void {
	const host = useAppStore(connectedHost);
	useEffect(() => {
		shownChats.push(sessionId);
		reportPresence(false);
		return () => {
			const index = shownChats.lastIndexOf(sessionId);
			if (index >= 0) shownChats.splice(index, 1);
			reportPresence(false);
		};
	}, [sessionId]);
	useEffect(() => {
		if (host !== null) reportPresence(false);
	}, [host]);
	useEffect(() => {
		if (shownChats.at(-1) !== sessionId) return;
		if (draft === "") {
			reportPresence(false);
			return;
		}
		if (!othersLook(sessionId)) return;
		reportPresence(true);
		const idle = setTimeout(() => reportPresence(false), TYPING_IDLE_MS);
		return () => clearTimeout(idle);
	}, [draft, sessionId]);
}

const interest = new Map<string, number>();
let interestOptIns = 0;
let subscribed: string | null = null;
let heard: readonly string[] | null = null;

function syncInterest(): void {
	const generation = connectedHost(useAppStore.getState());
	if (generation === null) return;
	const sessionIds = interestOptIns > 0 ? [...interest.keys()].sort() : null;
	const key = `${generation}:${sessionIds === null ? "all" : sessionIds.join(",")}`;
	if (subscribed === key) return;
	const narrowedHere = subscribed?.startsWith(`${generation}:`) === true;
	const heardBefore = narrowedHere ? heard : null;
	subscribed = key;
	heard = sessionIds;
	if (sessionIds === null && !narrowedHere) return;
	if (heardBefore !== null) {
		const state = useAppStore.getState();
		const hears = sessionIds ?? Object.keys(state.sessions);
		state.markTranscriptsStale(hears.filter((id) => !heardBefore.includes(id)));
	}
	void getTransport()
		.request("client.subscribe", { sessionIds })
		.catch(() => {});
}

/** While mounted, this client hears `pi.event` only for the chats `useShownChat` names (the phone). */
export function useChatInterest(): void {
	const host = useAppStore(connectedHost);
	useEffect(() => {
		interestOptIns += 1;
		syncInterest();
		return () => {
			interestOptIns -= 1;
			syncInterest();
		};
	}, []);
	useEffect(() => {
		if (host !== null) syncInterest();
	}, [host]);
}

/** Names a chat this client shows, for `useChatInterest`; one it stops showing re-reads its transcript later. */
export function useShownChat(sessionId: string | null): void {
	useLayoutEffect(() => {
		if (sessionId === null) return;
		interest.set(sessionId, (interest.get(sessionId) ?? 0) + 1);
		syncInterest();
		return () => {
			const count = (interest.get(sessionId) ?? 1) - 1;
			if (count > 0) interest.set(sessionId, count);
			else interest.delete(sessionId);
			if (interestOptIns > 0 && count <= 0) {
				useAppStore.getState().markTranscriptsStale([sessionId]);
			}
			syncInterest();
		};
	}, [sessionId]);
}
