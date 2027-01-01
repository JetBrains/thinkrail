import { SCHEDULED_SEND_MAX_AHEAD_MS } from "@thinkrail/contracts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type SchedulePresetId = "30m" | "1h" | "3h" | "tomorrowMorning";

export interface SchedulePreset {
	id: SchedulePresetId;
	sendAt: number;
}

/** The menu's quick picks; "tomorrow morning" is 9:00 local time the next day. */
export function schedulePresets(now: number): SchedulePreset[] {
	const tomorrow = new Date(now);
	tomorrow.setDate(tomorrow.getDate() + 1);
	tomorrow.setHours(9, 0, 0, 0);
	return [
		{ id: "30m", sendAt: now + 30 * MINUTE },
		{ id: "1h", sendAt: now + HOUR },
		{ id: "3h", sendAt: now + 3 * HOUR },
		{ id: "tomorrowMorning", sendAt: tomorrow.getTime() },
	];
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

/** The `<input type="datetime-local">` value for a local time, to the minute. */
export function toDateTimeLocal(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parses a `datetime-local` value as local time; `null` for a blank or malformed value. */
export function fromDateTimeLocal(value: string): number | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
	if (!match) return null;
	const [, year, month, day, hours, minutes] = match.map(Number) as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
	return toDateTimeLocal(date.getTime()) === value ? date.getTime() : null;
}

export type CustomTimeProblem = "past" | "tooFar" | null;

/** Why a picked time cannot be scheduled: the host refuses the past and more than a week ahead. */
export function customTimeProblem(sendAt: number, now: number): CustomTimeProblem {
	if (sendAt <= now) return "past";
	if (sendAt > now + SCHEDULED_SEND_MAX_AHEAD_MS) return "tooFar";
	return null;
}

function sameDay(a: Date, b: Date): boolean {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

/** "14:30" today, "Tue 09:00" on another day. */
export function formatSendAt(sendAt: number, now: number, locale: string): string {
	const at = new Date(sendAt);
	const options: Intl.DateTimeFormatOptions = sameDay(at, new Date(now))
		? { hour: "numeric", minute: "2-digit" }
		: { weekday: "short", hour: "numeric", minute: "2-digit" };
	return new Intl.DateTimeFormat(locale, options).format(at);
}

/** "in 25 minutes", "in 3 hours", "tomorrow"; past times read as "this minute". */
export function formatUntil(sendAt: number, now: number, locale: string): string {
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	const minutes = Math.max(0, Math.round((sendAt - now) / MINUTE));
	if (minutes < 60) return format.format(minutes, "minute");
	const hours = Math.round(minutes / 60);
	if (hours < 24) return format.format(hours, "hour");
	const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
	return format.format((day(new Date(sendAt)) - day(new Date(now))) / (24 * HOUR), "day");
}
