import type { EventLog } from "./events";

export interface WatchdogBudget {
	maxTurns: number;
	maxToolCalls: number;
	maxMs: number;
}

export const DEFAULT_BUDGET: WatchdogBudget = {
	maxTurns: 8,
	maxToolCalls: 60,
	maxMs: 180_000,
};

export interface WatchdogConfig {
	budget?: Partial<WatchdogBudget>;
}

export function checkBudget(
	log: EventLog,
	startedAt: number,
	budget: WatchdogBudget,
	now = Date.now(),
): string | null {
	if (log.turnCount() >= budget.maxTurns) return `budget: ${budget.maxTurns} turns reached`;
	if (log.toolCalls().length >= budget.maxToolCalls)
		return `budget: ${budget.maxToolCalls} tool calls reached`;
	if (now - startedAt >= budget.maxMs) return `budget: ${budget.maxMs}ms wall time reached`;
	return null;
}
