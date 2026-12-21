import { afterEach, expect, jest, test } from "bun:test";
import { armTimeLimit, TIME_LIMIT_ABORT_REASON, TIME_LIMIT_GRACE_MS } from "./timeLimit";

function fakeChild() {
	const steered: string[] = [];
	const aborted: (string | undefined)[] = [];
	return {
		steered,
		aborted,
		handle: {
			steer: async (text: string) => {
				steered.push(text);
			},
			abort: async (reason?: string) => {
				aborted.push(reason);
			},
		},
	};
}

afterEach(() => {
	jest.useRealTimers();
});

test("the time limit steers a wrap-up, then aborts with time-limit after the grace period", () => {
	jest.useFakeTimers();
	const child = fakeChild();
	armTimeLimit(child.handle, 2);
	jest.advanceTimersByTime(2 * 60_000 - 1);
	expect(child.steered).toEqual([]);
	jest.advanceTimersByTime(1);
	expect(child.steered).toHaveLength(1);
	expect(child.steered[0]).toContain("time limit of 2 minutes");
	jest.advanceTimersByTime(TIME_LIMIT_GRACE_MS - 1);
	expect(child.aborted).toEqual([]);
	jest.advanceTimersByTime(1);
	expect(child.aborted).toEqual([TIME_LIMIT_ABORT_REASON]);
});

test("disarming before the limit or during the grace stops every later action", () => {
	jest.useFakeTimers();
	const early = fakeChild();
	armTimeLimit(early.handle, 1)();
	jest.advanceTimersByTime(10 * 60_000);
	expect(early.steered).toEqual([]);
	expect(early.aborted).toEqual([]);

	const late = fakeChild();
	const disarm = armTimeLimit(late.handle, 0.5);
	jest.advanceTimersByTime(30_000);
	expect(late.steered).toHaveLength(1);
	disarm();
	jest.advanceTimersByTime(TIME_LIMIT_GRACE_MS);
	expect(late.aborted).toEqual([]);
});

test("the clock stands still while the child waits and resumes where it stopped", () => {
	jest.useFakeTimers();
	const child = fakeChild();
	let report: (paused: boolean) => void = () => {};
	const disarm = armTimeLimit(child.handle, 1, (onChange) => {
		report = onChange;
		return () => {
			report = () => {};
		};
	});
	jest.advanceTimersByTime(40_000);
	report(true);
	jest.advanceTimersByTime(10 * 60_000);
	expect(child.steered).toEqual([]);
	report(false);
	jest.advanceTimersByTime(20_000 - 1);
	expect(child.steered).toEqual([]);
	jest.advanceTimersByTime(1);
	expect(child.steered).toHaveLength(1);
	report(true);
	jest.advanceTimersByTime(TIME_LIMIT_GRACE_MS * 5);
	expect(child.aborted).toEqual([]);
	report(false);
	jest.advanceTimersByTime(TIME_LIMIT_GRACE_MS);
	expect(child.aborted).toEqual([TIME_LIMIT_ABORT_REASON]);
	disarm();
});
