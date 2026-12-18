import type { ChildHandle } from "pi-delegation";

export const TIME_LIMIT_GRACE_MS = 60_000;
export const TIME_LIMIT_ABORT_REASON = "time-limit";
const MAX_TIMER_MS = 2_147_483_647;

function wrapUp(minutes: number): string {
	return `You have reached your time limit of ${minutes} minute${minutes === 1 ? "" : "s"}. Stop calling tools now and reply with your final result: summarize what you completed, what remains, and any findings.`;
}

export function armTimeLimit(
	child: Pick<ChildHandle, "steer" | "abort">,
	minutes: number,
): () => void {
	let grace: ReturnType<typeof setTimeout> | undefined;
	const limit = setTimeout(
		() => {
			void child.steer(wrapUp(minutes)).catch(() => {});
			grace = setTimeout(
				() => void child.abort(TIME_LIMIT_ABORT_REASON).catch(() => {}),
				TIME_LIMIT_GRACE_MS,
			);
		},
		Math.min(minutes * 60_000, MAX_TIMER_MS),
	);
	return () => {
		clearTimeout(limit);
		if (grace !== undefined) clearTimeout(grace);
	};
}
