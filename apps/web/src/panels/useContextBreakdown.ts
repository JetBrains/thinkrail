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

export interface ContextBreakdownReading {
	sessionId: string;
	breakdown: ContextBreakdown | null;
	failed: boolean;
}

export function contextBreakdownState(
	protocolVersion: number | null,
	sessionId: string,
	reading: ContextBreakdownReading | null,
	retry: () => void,
): ContextBreakdownState {
	if (protocolVersion !== null && protocolVersion < CONTEXT_BREAKDOWN_PROTOCOL_VERSION)
		return { kind: "unsupported" };
	const mine = reading?.sessionId === sessionId ? reading : null;
	if (mine?.breakdown) return { kind: "ready", breakdown: mine.breakdown };
	if (mine?.failed) return { kind: "failed", retry };
	return { kind: "loading" };
}

export function useContextBreakdown(sessionId: string): ContextBreakdownState {
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const supported =
		protocolVersion !== null && protocolVersion >= CONTEXT_BREAKDOWN_PROTOCOL_VERSION;
	const connected = useAppStore((state) => state.status === "connected");
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const refreshTick = useAppStore((state) => state.sessions[sessionId]?.statsRefreshTick ?? 0);
	const synced = useAppStore((state) => state.sessions[sessionId]?.syncedConnectionGeneration ?? 0);
	const [retries, setRetries] = useState(0);
	const [reading, setReading] = useState<ContextBreakdownReading | null>(null);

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

	return contextBreakdownState(protocolVersion, sessionId, reading, () =>
		setRetries((count) => count + 1),
	);
}
