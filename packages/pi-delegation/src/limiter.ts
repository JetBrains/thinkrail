import { Semaphore } from "./semaphore";
import type { RunLimiter } from "./types";

export function createRunLimiter(slots: number): RunLimiter {
	return new Semaphore(slots);
}

export function hostLimitMessage(limiter: RunLimiter): string {
	return `Host subagent limit reached (${limiter.running} running). Do this step yourself; do not retry.`;
}
