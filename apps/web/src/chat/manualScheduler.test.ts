import type { DetailPollScheduler } from "./detailPolling";

export function manualScheduler() {
	const timers = new Map<number, { run: () => void; delayMs: number }>();
	let next = 0;
	const scheduler: DetailPollScheduler = {
		set: (run, delayMs) => {
			timers.set(++next, { run, delayMs });
			return next;
		},
		clear: (timer) => {
			timers.delete(timer as number);
		},
	};
	return {
		scheduler,
		delays: () => [...timers.values()].map((timer) => timer.delayMs),
		fire: () => {
			const pending = [...timers];
			timers.clear();
			for (const [, timer] of pending) timer.run();
		},
	};
}
