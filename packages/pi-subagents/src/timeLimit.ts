import type { ChildHandle } from "pi-delegation";

export const TIME_LIMIT_GRACE_MS = 60_000;
export const TIME_LIMIT_ABORT_REASON = "time-limit";
const MAX_TIMER_MS = 2_147_483_647;

function wrapUp(minutes: number): string {
	return `You have reached your time limit of ${minutes} minute${minutes === 1 ? "" : "s"}. Stop calling tools now and reply with your final result: summarize what you completed, what remains, and any findings.`;
}

export type PauseWatch = (onChange: (paused: boolean) => void) => () => void;

export function armTimeLimit(
	child: Pick<ChildHandle, "steer" | "abort">,
	minutes: number,
	pauses?: PauseWatch,
): () => void {
	let phase: "limit" | "grace" | "done" = "limit";
	let remaining = Math.min(minutes * 60_000, MAX_TIMER_MS);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let startedAt = 0;
	const fire = () => {
		timer = undefined;
		if (phase === "limit") {
			void child.steer(wrapUp(minutes)).catch(() => {});
			phase = "grace";
			remaining = TIME_LIMIT_GRACE_MS;
			start();
			return;
		}
		phase = "done";
		void child.abort(TIME_LIMIT_ABORT_REASON).catch(() => {});
	};
	const start = () => {
		startedAt = Date.now();
		timer = setTimeout(fire, remaining);
	};
	const pause = () => {
		if (timer === undefined) return;
		clearTimeout(timer);
		timer = undefined;
		remaining = Math.max(0, remaining - (Date.now() - startedAt));
	};
	start();
	const unwatch = pauses?.((paused) => {
		if (phase === "done") return;
		if (paused) pause();
		else if (timer === undefined) start();
	});
	return () => {
		phase = "done";
		unwatch?.();
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
	};
}
