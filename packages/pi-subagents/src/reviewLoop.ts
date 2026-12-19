import type { DelegationService } from "pi-delegation";

export interface SubagentReviewLoop {
	readonly id: string;
	readonly round: number;
	readonly rounds: number;
	readonly costs: readonly number[];
}

export interface ReviewRound {
	readonly loopId: string;
	readonly round: number;
	readonly rounds: number;
}

export interface ReviewLoopBook {
	loopOf(childSessionId: string): string | undefined;
	claim(loopId: string, rounds: number): ReviewRound | undefined;
	release(round: ReviewRound): void;
	join(childSessionId: string, loopId: string): void;
	settle(round: ReviewRound, cost: number): SubagentReviewLoop;
}

const LOOP_LIMIT = 256;

interface Loop {
	runs: number;
	costs: number[];
}

function createReviewLoopBook(): ReviewLoopBook {
	const loops = new Map<string, Loop>();
	const children = new Map<string, string>();

	const bounded = <K, V>(map: Map<K, V>, limit: number) => {
		for (const key of map.keys()) {
			if (map.size <= limit) return;
			map.delete(key);
		}
	};

	return {
		loopOf: (childSessionId) => children.get(childSessionId),
		claim(loopId, rounds) {
			const loop = loops.get(loopId) ?? { runs: 0, costs: [] };
			if (loop.runs >= rounds) return undefined;
			loop.runs += 1;
			loops.delete(loopId);
			loops.set(loopId, loop);
			bounded(loops, LOOP_LIMIT);
			return { loopId, round: loop.runs, rounds };
		},
		release(round) {
			const loop = loops.get(round.loopId);
			if (loop && loop.runs === round.round) loop.runs -= 1;
		},
		join(childSessionId, loopId) {
			children.delete(childSessionId);
			children.set(childSessionId, loopId);
			bounded(children, LOOP_LIMIT * 4);
		},
		settle(round, cost) {
			const loop = loops.get(round.loopId);
			if (loop) loop.costs[round.round - 1] = cost;
			const costs = Array.from({ length: round.round }, (_, index) => loop?.costs[index] ?? 0);
			return { id: round.loopId, round: round.round, rounds: round.rounds, costs };
		},
	};
}

const books = new WeakMap<DelegationService, ReviewLoopBook>();

export function reviewLoopsFor(service: DelegationService): ReviewLoopBook {
	let book = books.get(service);
	if (!book) {
		book = createReviewLoopBook();
		books.set(service, book);
	}
	return book;
}

export function roundsRefusal(name: string, rounds: number): string {
	return `Refused: "${name}" has run ${rounds} time${rounds === 1 ? "" : "s"} in this review loop, the limit the user's Review fix rounds setting allows. Report the remaining findings to the user; do not retry.`;
}
