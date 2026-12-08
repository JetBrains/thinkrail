import { CONTEXT_BREAKDOWN_PROTOCOL_VERSION, type ContextBreakdown } from "@thinkrail/contracts";
import { useEffect, useState } from "react";
import { useAppStore } from "../store";
import { getTransport } from "../transport";

const COALESCE_MS = 150;

export type ContextBreakdownState =
	| { kind: "unsupported" }
	| { kind: "loading" }
	| { kind: "failed"; retry: () => void }
	| { kind: "ready"; breakdown: ContextBreakdown };

interface Reading {
	sessionId: string;
	breakdown: ContextBreakdown | null;
	failed: boolean;
}

/** The host's breakdown of a chat's context, re-read whenever the chat's usage figures may have changed. */
export function useContextBreakdown(sessionId: string): ContextBreakdownState {
	const supported = useAppStore(
		(state) => (state.protocolVersion ?? 0) >= CONTEXT_BREAKDOWN_PROTOCOL_VERSION,
	);
	const connected = useAppStore((state) => state.status === "connected");
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const refreshTick = useAppStore((state) => state.sessions[sessionId]?.statsRefreshTick ?? 0);
	const synced = useAppStore((state) => state.sessions[sessionId]?.syncedConnectionGeneration ?? 0);
	const [retries, setRetries] = useState(0);
	const [reading, setReading] = useState<Reading | null>(null);

	useEffect(() => {
		if (!supported || !connected) return;
		let current = true;
		const timer = setTimeout(() => {
			getTransport()
				.request("session.getContextBreakdown", { sessionId })
				.then((breakdown) => {
					if (current && breakdown.sessionId === sessionId)
						setReading({ sessionId, breakdown, failed: false });
				})
				.catch(() => {
					if (!current) return;
					setReading((previous) =>
						previous?.sessionId === sessionId
							? { ...previous, failed: true }
							: { sessionId, breakdown: null, failed: true },
					);
				});
		}, COALESCE_MS);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [connected, connectionGeneration, refreshTick, retries, sessionId, supported, synced]);

	if (!supported) return { kind: "unsupported" };
	const mine = reading?.sessionId === sessionId ? reading : null;
	if (mine?.breakdown) return { kind: "ready", breakdown: mine.breakdown };
	if (mine?.failed) return { kind: "failed", retry: () => setRetries((count) => count + 1) };
	return { kind: "loading" };
}
