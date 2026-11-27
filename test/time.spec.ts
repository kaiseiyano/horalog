import { describe, expect, it } from "vitest";
import { UserError } from "../src/errors";
import {
	firstAfter,
	floorMin,
	fmtDate,
	fmtDateTime,
	fmtDuration,
	fmtHours,
	fmtMonthDay,
	fmtTime,
	lastAtOrBefore,
	monthRange,
	nearestTo,
	parseRange,
	parseTimeInput,
} from "../src/time";

/** Unix seconds of a JST wall-clock time written as an ISO string with an explicit offset. */
const jst = (iso: string) => Date.parse(`${iso}:00+09:00`) / 1000;

describe("formatting", () => {
	it("floors to the minute", () => {
		expect(floorMin(jst("2026-11-25T09:00") + 59)).toBe(jst("2026-11-25T09:00"));
		expect(floorMin(jst("2026-11-25T09:00"))).toBe(jst("2026-11-25T09:00"));
	});

	it("shows instants in JST regardless of the UTC date", () => {
		const t = Date.parse("2026-11-24T23:30:00Z") / 1000; // 08:30 on the 25th in Japan
		expect(fmtTime(t)).toBe("08:30");
		expect(fmtDate(t)).toBe("2026-11-25");
		expect(fmtMonthDay(t)).toBe("11-25");
		expect(fmtDateTime(t)).toBe("2026-11-25 08:30");
	});

	it.each([
		[0, "00:00"],
		[59, "00:00"],
		[60, "00:01"],
		[50 * 60, "00:50"],
		[8 * 3600, "08:00"],
		[132 * 3600 + 30 * 60, "132:30"],
		[-600, "00:00"],
	])("formats %i seconds as the duration %s", (seconds, expected) => {
		expect(fmtDuration(seconds)).toBe(expected);
	});

	it.each([
		[0, "0.00h"],
		[32.5 * 3600, "32.50h"],
		[60, "0.02h"],
		[-60, "0.00h"],
	])("formats %i seconds as %s", (seconds, expected) => {
		expect(fmtHours(seconds)).toBe(expected);
	});
});

describe("parseRange", () => {
	const now = jst("2026-11-26T10:00");

	it("defaults to the current JST month", () => {
		expect(parseRange(undefined, now)).toEqual({ from: jst("2026-11-01T00:00"), to: jst("2026-12-01T00:00"), label: "2026-11" });
		expect(parseRange("  ", now)).toEqual(monthRange(now));
	});

	it("uses the JST month even while UTC is still in the previous one", () => {
		const firstMorning = jst("2026-12-01T00:30"); // 15:30 UTC on Nov 30
		expect(parseRange(undefined, firstMorning).label).toBe("2026-12");
	});

	it("parses a year", () => {
		expect(parseRange("2026", now)).toEqual({ from: jst("2026-01-01T00:00"), to: jst("2027-01-01T00:00"), label: "2026" });
	});

	it("parses a month, rolling December into the next year", () => {
		expect(parseRange("2026-12", now)).toEqual({ from: jst("2026-12-01T00:00"), to: jst("2027-01-01T00:00"), label: "2026-12" });
		expect(parseRange("2026-2", now).label).toBe("2026-02");
	});

	it("parses a day, including month ends and leap days", () => {
		expect(parseRange("2026-11-30", now)).toEqual({ from: jst("2026-11-30T00:00"), to: jst("2026-12-01T00:00"), label: "2026-11-30" });
		expect(parseRange("2028-02-29", now)).toEqual({ from: jst("2028-02-29T00:00"), to: jst("2028-03-01T00:00"), label: "2028-02-29" });
	});

	it("accepts full-width digits and slashes", () => {
		expect(parseRange("２０２６－１１", now).label).toBe("2026-11");
		expect(parseRange("2026/11/25", now).label).toBe("2026-11-25");
	});

	it.each(["2026-13", "2026-02-30", "2027-02-29", "2026-00", "26-11", "november", "2026-11-25 09:00", "2026-"])(
		"rejects %s with a readable message",
		(input) => {
			expect(() => parseRange(input, now)).toThrow(UserError);
			expect(() => parseRange(input, now)).toThrow(/YYYY-MM-DD/);
		},
	);
});

describe("parseTimeInput", () => {
	it("parses a full JST datetime", () => {
		expect(parseTimeInput("2026-11-25 09:05")).toEqual({ kind: "instant", at: jst("2026-11-25T09:05") });
		expect(parseTimeInput("2026-11-25T09:05")).toEqual({ kind: "instant", at: jst("2026-11-25T09:05") });
		expect(parseTimeInput("  2026-1-5   9:05 ")).toEqual({ kind: "instant", at: jst("2026-01-05T09:05") });
	});

	it("parses a bare time of day", () => {
		expect(parseTimeInput("9:05")).toEqual({ kind: "clock", clock: { hour: 9, minute: 5 } });
		expect(parseTimeInput("23:59")).toEqual({ kind: "clock", clock: { hour: 23, minute: 59 } });
	});

	it("accepts full-width input from a Japanese keyboard", () => {
		expect(parseTimeInput("９：００")).toEqual({ kind: "clock", clock: { hour: 9, minute: 0 } });
		expect(parseTimeInput("２０２６／１１／２５　１８：３０")).toEqual({ kind: "instant", at: jst("2026-11-25T18:30") });
	});

	it.each(["24:00", "9:60", "9", "9:5", "2026-11-25", "2026-02-30 09:00", "2026-11-25 9", "noon", ""])("rejects %j", (input) => {
		expect(() => parseTimeInput(input)).toThrow(UserError);
	});
});

describe("resolving a bare time of day", () => {
	const at = (hour: number, minute = 0) => ({ hour, minute });

	it("lastAtOrBefore picks today when that time has passed, otherwise yesterday", () => {
		const now = jst("2026-11-26T10:00");
		expect(lastAtOrBefore(at(9), now)).toBe(jst("2026-11-26T09:00"));
		expect(lastAtOrBefore(at(10), now)).toBe(jst("2026-11-26T10:00"));
		expect(lastAtOrBefore(at(23), now)).toBe(jst("2026-11-25T23:00"));
	});

	it("lastAtOrBefore crosses month and year boundaries", () => {
		expect(lastAtOrBefore(at(23), jst("2026-12-01T01:30"))).toBe(jst("2026-11-30T23:00"));
		expect(lastAtOrBefore(at(23), jst("2027-01-01T01:30"))).toBe(jst("2026-12-31T23:00"));
	});

	it("firstAfter is strictly after the reference, rolling past midnight", () => {
		const start = jst("2026-11-25T22:00");
		expect(firstAfter(at(23), start)).toBe(jst("2026-11-25T23:00"));
		expect(firstAfter(at(1), start)).toBe(jst("2026-11-26T01:00"));
		expect(firstAfter(at(22), start)).toBe(jst("2026-11-26T22:00"));
	});

	it("nearestTo keeps small corrections on the right side of midnight", () => {
		expect(nearestTo(at(8, 30), jst("2026-11-25T09:00"))).toBe(jst("2026-11-25T08:30"));
		expect(nearestTo(at(0, 30), jst("2026-11-25T22:00"))).toBe(jst("2026-11-26T00:30"));
		expect(nearestTo(at(23, 30), jst("2026-11-26T00:15"))).toBe(jst("2026-11-25T23:30"));
		expect(nearestTo(at(21), jst("2026-11-25T09:00"))).toBe(jst("2026-11-25T21:00"));
	});
});
