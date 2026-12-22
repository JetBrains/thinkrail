import { expect, test } from "bun:test";
import { SCHEDULED_SEND_MAX_AHEAD_MS } from "@thinkrail/contracts";
import {
	customTimeProblem,
	formatUntil,
	fromDateTimeLocal,
	schedulePresets,
	toDateTimeLocal,
} from "./scheduleTimes";

const NOW = new Date(2026, 11, 14, 22, 15, 30).getTime();

test("presets are relative picks plus tomorrow at 9:00 local time", () => {
	const presets = schedulePresets(NOW);
	expect(presets.map((preset) => preset.id)).toEqual(["30m", "1h", "3h", "tomorrowMorning"]);
	expect(presets[0]?.sendAt).toBe(NOW + 30 * 60_000);
	expect(presets[2]?.sendAt).toBe(NOW + 3 * 3_600_000);
	expect(presets[3]?.sendAt).toBe(new Date(2026, 11, 15, 9, 0, 0, 0).getTime());
});

test("datetime-local values round-trip as local time to the minute", () => {
	expect(toDateTimeLocal(NOW)).toBe("2026-12-14T22:15");
	expect(fromDateTimeLocal("2026-12-14T22:15")).toBe(new Date(2026, 11, 14, 22, 15).getTime());
	expect(fromDateTimeLocal("")).toBeNull();
	expect(fromDateTimeLocal("2026-12-14T24:00")).toBeNull();
	expect(fromDateTimeLocal("2026-02-30T10:00")).toBeNull();
});

test("rejects a local time skipped by daylight saving", () => {
	const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	try {
		process.env.TZ = "America/New_York";
		expect(fromDateTimeLocal("2027-03-14T02:15")).toBeNull();
		expect(fromDateTimeLocal("2027-03-14T03:15")).not.toBeNull();
	} finally {
		process.env.TZ = zone;
	}
});

test("a custom time must be in the future and within the host's limit", () => {
	expect(customTimeProblem(NOW - 1, NOW)).toBe("past");
	expect(customTimeProblem(NOW + 60_000, NOW)).toBeNull();
	expect(customTimeProblem(NOW + SCHEDULED_SEND_MAX_AHEAD_MS + 1, NOW)).toBe("tooFar");
});

test("time until reads in minutes, then hours, then days", () => {
	expect(formatUntil(NOW + 25 * 60_000, NOW, "en")).toBe("in 25 minutes");
	expect(formatUntil(NOW + 3 * 3_600_000, NOW, "en")).toBe("in 3 hours");
	expect(formatUntil(NOW + 30 * 3_600_000, NOW, "en")).toBe("in 2 days");
	expect(formatUntil(NOW - 5_000, NOW, "en")).toBe("this minute");
});
