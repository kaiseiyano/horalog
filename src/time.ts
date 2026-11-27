import { UserError } from "./errors";
import { text } from "./text";

/**
 * Every instant in this app is unix seconds (UTC) floored to the minute.
 * People read and type times in JST, which has a fixed +09:00 offset and no daylight saving.
 */
export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;
const JST_OFFSET = 9 * HOUR;

export const floorMin = (t: number): number => t - (t % MINUTE);

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** JST wall-clock fields of an instant. */
function jstParts(t: number) {
	const d = new Date((t + JST_OFFSET) * 1000);
	return {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate(),
		hour: d.getUTCHours(),
		minute: d.getUTCMinutes(),
	};
}

/** The instant of a JST wall-clock time. Out-of-range fields roll over, like Date.UTC. */
function jstToUnix(year: number, month: number, day: number, hour = 0, minute = 0): number {
	return Date.UTC(year, month - 1, day, hour, minute) / 1000 - JST_OFFSET;
}

/** True when year-month-day names a real calendar day (rejects 2026-02-30, month 13, ...). */
function isRealDate(year: number, month: number, day: number): boolean {
	const d = new Date(Date.UTC(year, month - 1, day));
	return year >= 1970 && d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

// ---- formatting ----

/** "09:05" */
export function fmtTime(t: number): string {
	const p = jstParts(t);
	return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** "2026-11-25" */
export function fmtDate(t: number): string {
	const p = jstParts(t);
	return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** "11-25" */
export function fmtMonthDay(t: number): string {
	const p = jstParts(t);
	return `${pad2(p.month)}-${pad2(p.day)}`;
}

/** "2026-11-25 09:05" */
export function fmtDateTime(t: number): string {
	return `${fmtDate(t)} ${fmtTime(t)}`;
}

/** Seconds as zero-padded "HH:MM", whole minutes, never negative. Hours grow past two digits. */
export function fmtDuration(seconds: number): string {
	const minutes = Math.max(0, Math.floor(seconds / MINUTE));
	return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** Seconds as decimal hours, "32.50h". */
export function fmtHours(seconds: number): string {
	return `${(Math.max(0, seconds) / HOUR).toFixed(2)}h`;
}

// ---- input ----

/** Folds full-width digits and punctuation (Japanese IME input) to ASCII and tidies whitespace. */
function normalize(input: string): string {
	return input.normalize("NFKC").trim().replace(/\s+/g, " ").replace(/\//g, "-");
}

export interface DateRange {
	/** Inclusive start. */
	from: number;
	/** Exclusive end. */
	to: number;
	/** Canonical form of what was asked for: "2026", "2026-11" or "2026-11-25". */
	label: string;
}

/** The JST calendar month containing `t`. */
export function monthRange(t: number): DateRange {
	const { year, month } = jstParts(t);
	return { from: jstToUnix(year, month, 1), to: jstToUnix(year, month + 1, 1), label: `${year}-${pad2(month)}` };
}

/**
 * Parses the `date` option: a JST year, month or day.
 * Without input it is the month containing `now`.
 */
export function parseRange(input: string | undefined, now: number): DateRange {
	if (input === undefined || input.trim() === "") return monthRange(now);

	const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(normalize(input));
	if (!m) throw new UserError(text.badDate(input));
	const year = Number(m[1]);
	const month = m[2] === undefined ? undefined : Number(m[2]);
	const day = m[3] === undefined ? undefined : Number(m[3]);
	if (!isRealDate(year, month ?? 1, day ?? 1)) throw new UserError(text.badDate(input));

	if (month === undefined) return { from: jstToUnix(year, 1, 1), to: jstToUnix(year + 1, 1, 1), label: `${year}` };
	if (day === undefined) return monthRange(jstToUnix(year, month, 1));
	return { from: jstToUnix(year, month, day), to: jstToUnix(year, month, day + 1), label: `${year}-${pad2(month)}-${pad2(day)}` };
}

/** A time of day without a date, as typed in the `HH:mm` shorthand. */
export interface ClockTime {
	hour: number;
	minute: number;
}

/** What a `start` / `end` option can be: a full JST datetime, or only a time of day. */
export type TimeInput = { kind: "instant"; at: number } | { kind: "clock"; clock: ClockTime };

/** Parses `YYYY-MM-DD HH:mm` (also with a `T`) or a bare `HH:mm`. */
export function parseTimeInput(input: string): TimeInput {
	const m = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})[ T])?(\d{1,2}):(\d{2})$/.exec(normalize(input));
	if (!m) throw new UserError(text.badDateTime(input));
	const hour = Number(m[4]);
	const minute = Number(m[5]);
	if (hour > 23 || minute > 59) throw new UserError(text.badDateTime(input));
	if (m[1] === undefined) return { kind: "clock", clock: { hour, minute } };

	const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
	if (!isRealDate(year, month, day)) throw new UserError(text.badDateTime(input));
	return { kind: "instant", at: jstToUnix(year, month, day, hour, minute) };
}

/** The given time of day on the same JST calendar day as `ref`. */
function onDayOf(clock: ClockTime, ref: number): number {
	const { year, month, day } = jstParts(ref);
	return jstToUnix(year, month, day, clock.hour, clock.minute);
}

/** The most recent occurrence of a time of day that is not after `ref`. */
export function lastAtOrBefore(clock: ClockTime, ref: number): number {
	const sameDay = onDayOf(clock, ref);
	return sameDay <= ref ? sameDay : sameDay - DAY;
}

/** The first occurrence of a time of day strictly after `ref`. */
export function firstAfter(clock: ClockTime, ref: number): number {
	const sameDay = onDayOf(clock, ref);
	return sameDay > ref ? sameDay : sameDay + DAY;
}

/** The occurrence of a time of day closest to `ref` (the same calendar day wins a tie). */
export function nearestTo(clock: ClockTime, ref: number): number {
	const sameDay = onDayOf(clock, ref);
	if (Math.abs(sameDay - ref) <= DAY / 2) return sameDay;
	return sameDay > ref ? sameDay - DAY : sameDay + DAY;
}
