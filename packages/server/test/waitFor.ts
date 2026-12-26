import { until } from "./until";

export function waitFor(check: () => boolean, timeoutMs = 3_000): Promise<void> {
	return until(check, "the condition", timeoutMs);
}
