import { randomUUID } from "node:crypto";
import type { DelegationService, LifecycleEvent } from "pi-delegation";

export interface TreeBudget {
	turns?: number;
	turnsMax?: number;
	costUsd?: number;
}

export const HARD_STOP_RATIO = 1.25;

export const BUDGET_WRAP_UP =
	"This request's subagent budget is used up. Stop calling tools now and reply with your final result: " +
	"summarize what you completed, what remains, and any findings.";

export const BUDGET_ABORT_REASON = "budget";

export interface LedgerState {
	readonly id: string;
	readonly turns: number;
	readonly cost: number;
	readonly turnLimit?: number;
	readonly turnsMax?: number;
	readonly costLimit?: number;
	readonly reached: boolean;
}

interface Ledger {
	readonly id: string;
	turns: number;
	cost: number;
	raisedTurns?: number;
	phase: "open" | "reached" | "stopped";
	closed: boolean;
	readonly spawns: Map<string, number>;
	readonly budget: () => TreeBudget;
	readonly onReached: (state: LedgerState) => void;
}

export interface LedgerBook {
	open(budget: () => TreeBudget, onReached: (state: LedgerState) => void): string;
	close(ledgerId: string): void;
	assign(childSessionId: string, ledgerId: string): void;
	ledgerOf(childSessionId: string): string | undefined;
	state(ledgerId: string): LedgerState | undefined;
	raise(ledgerId: string, turns: number): void;
	claimRun(ledgerId: string, agent: string, max: number): boolean;
	releaseRun(ledgerId: string, agent: string): void;
}

function limitsOf(ledger: Ledger) {
	const budget = ledger.budget();
	const turnLimit =
		budget.turns === undefined ? undefined : Math.max(budget.turns, ledger.raisedTurns ?? 0);
	return {
		...(turnLimit !== undefined ? { turnLimit } : {}),
		...(budget.turnsMax !== undefined
			? { turnsMax: Math.max(budget.turnsMax, budget.turns ?? 0) }
			: {}),
		...(budget.costUsd !== undefined ? { costLimit: budget.costUsd } : {}),
	};
}

function over(ledger: Ledger, ratio: number): boolean {
	const { turnLimit, costLimit } = limitsOf(ledger);
	return (
		(turnLimit !== undefined && ledger.turns >= turnLimit * ratio) ||
		(costLimit !== undefined && ledger.cost >= costLimit * ratio)
	);
}

function stateOf(ledger: Ledger): LedgerState {
	return {
		id: ledger.id,
		turns: ledger.turns,
		cost: ledger.cost,
		...limitsOf(ledger),
		reached: over(ledger, 1),
	};
}

function createLedgerBook(service: DelegationService): LedgerBook {
	const ledgers = new Map<string, Ledger>();
	const assigned = new Map<string, string>();
	const watermarks = new Map<string, { turns: number; cost: number }>();

	const liveNodes = (ledgerId: string) =>
		[...assigned].flatMap(([sessionId, id]) => {
			if (id !== ledgerId) return [];
			const child = service.findChild(sessionId);
			const status = child?.snapshot?.status;
			return child && (status === "queued" || status === "running") ? [child] : [];
		});

	const prune = () => {
		for (const [id, ledger] of ledgers)
			if (ledger.closed && liveNodes(id).length === 0) {
				ledgers.delete(id);
				for (const [sessionId, ledgerId] of assigned)
					if (ledgerId === id) assigned.delete(sessionId);
			}
	};

	const evaluate = (ledger: Ledger) => {
		if (ledger.phase === "open" && over(ledger, 1)) {
			ledger.phase = "reached";
			for (const child of liveNodes(ledger.id))
				if (child.snapshot?.status === "running") void child.steer(BUDGET_WRAP_UP).catch(() => {});
			ledger.onReached(stateOf(ledger));
		}
		if (ledger.phase === "reached" && over(ledger, HARD_STOP_RATIO)) {
			ledger.phase = "stopped";
			for (const child of liveNodes(ledger.id))
				void child.abort(BUDGET_ABORT_REASON).catch(() => {});
		}
	};

	const charge = (sessionId: string, usage: { turns: number; cost: number }) => {
		const ledger = ledgers.get(assigned.get(sessionId) ?? "");
		const seen = watermarks.get(sessionId) ?? { turns: 0, cost: 0 };
		watermarks.set(sessionId, {
			turns: Math.max(seen.turns, usage.turns),
			cost: Math.max(seen.cost, usage.cost),
		});
		if (!ledger) return;
		ledger.turns += Math.max(0, usage.turns - seen.turns);
		ledger.cost += Math.max(0, usage.cost - seen.cost);
		evaluate(ledger);
	};

	service.onLifecycle((event: LifecycleEvent) => {
		switch (event.type) {
			case "run-queued":
				watermarks.delete(event.sessionId);
				return;
			case "run-progress":
				charge(event.sessionId, event.details.usage);
				return;
			case "run-terminal":
				charge(event.sessionId, event.outcome.details.usage);
				watermarks.delete(event.sessionId);
				prune();
				return;
			case "child-disposed":
				assigned.delete(event.sessionId);
				watermarks.delete(event.sessionId);
				prune();
				return;
			default:
				return;
		}
	});

	return {
		open(budget, onReached) {
			prune();
			const id = randomUUID();
			ledgers.set(id, {
				id,
				turns: 0,
				cost: 0,
				phase: "open",
				closed: false,
				spawns: new Map(),
				budget,
				onReached,
			});
			return id;
		},
		close(ledgerId) {
			const ledger = ledgers.get(ledgerId);
			if (ledger) ledger.closed = true;
			prune();
		},
		assign(childSessionId, ledgerId) {
			if (ledgers.has(ledgerId)) assigned.set(childSessionId, ledgerId);
		},
		ledgerOf: (childSessionId) => assigned.get(childSessionId),
		state(ledgerId) {
			const ledger = ledgers.get(ledgerId);
			return ledger ? stateOf(ledger) : undefined;
		},
		claimRun(ledgerId, agent, max) {
			const ledger = ledgers.get(ledgerId);
			if (!ledger) return true;
			const used = ledger.spawns.get(agent) ?? 0;
			if (used >= max) return false;
			ledger.spawns.set(agent, used + 1);
			return true;
		},
		releaseRun(ledgerId, agent) {
			const spawns = ledgers.get(ledgerId)?.spawns;
			const used = spawns?.get(agent) ?? 0;
			if (spawns && used > 0) spawns.set(agent, used - 1);
		},
		raise(ledgerId, turns) {
			const ledger = ledgers.get(ledgerId);
			if (!ledger) return;
			ledger.raisedTurns = Math.max(ledger.raisedTurns ?? 0, turns);
			if (!over(ledger, 1)) ledger.phase = "open";
			else if (ledger.phase === "stopped" && !over(ledger, HARD_STOP_RATIO))
				ledger.phase = "reached";
		},
	};
}

const books = new WeakMap<DelegationService, LedgerBook>();

export function ledgerBookFor(service: DelegationService): LedgerBook {
	let book = books.get(service);
	if (!book) {
		book = createLedgerBook(service);
		books.set(service, book);
	}
	return book;
}

function money(value: number): string {
	return `$${value.toFixed(2)}`;
}

export function describeSpend(state: LedgerState): string {
	const parts: string[] = [];
	if (state.turnLimit !== undefined) parts.push(`${state.turns} of ${state.turnLimit} turns`);
	if (state.costLimit !== undefined)
		parts.push(`${money(state.cost)} of ${money(state.costLimit)}`);
	return parts.join(", ");
}

export function budgetNotice(state: LedgerState): string {
	const stops = [
		state.turnLimit !== undefined
			? `${Math.ceil(state.turnLimit * HARD_STOP_RATIO)} turns`
			: undefined,
		state.costLimit !== undefined ? money(state.costLimit * HARD_STOP_RATIO) : undefined,
	]
		.filter((part) => part !== undefined)
		.join(" or ");
	const costReached = state.costLimit !== undefined && state.cost >= state.costLimit;
	const raise =
		state.turnLimit !== undefined && state.turnsMax !== undefined && !costReached
			? `To continue, call Agent with tree_budget_turns (at most ${state.turnsMax}); with resume: "<session id>" a finished or stopped subagent goes back to finish its work. Otherwise accept the partial results.`
			: "The cost cap cannot be raised from here: accept the partial results or ask the user to change it in Settings.";
	return `Subagent budget reached for this request (${describeSpend(state)}). Running subagents were told to wrap up and are stopped at ${stops}; new subagents are refused. ${raise}`;
}
