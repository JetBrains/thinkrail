import { useEffect } from "react";
import { watchSession } from "@/transport";

export function useSessionWatch(sessionId: string | null): void {
	useEffect(() => (sessionId === null ? undefined : watchSession(sessionId)), [sessionId]);
}
