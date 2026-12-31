import { describe, expect, it } from "vitest";
import { CardColor, cleanName, renderCard } from "../src/card";
import type { CardRecord } from "../src/repo";
import { cardFields, jst } from "./helpers";

function record(overrides: {
	start: string;
	end?: string;
	breaks?: [string, string?][];
	deleted?: boolean;
	name?: string | null;
	monthHours?: number;
	id?: number;
}): CardRecord {
	return {
		session: {
			id: overrides.id ?? 42,
			user_id: "u1",
			started_at: jst(overrides.start),
			ended_at: overrides.end ? jst(overrides.end) : null,
			channel_id: null,
			message_id: null,
			rev: 0,
			deleted_at: overrides.deleted ? 1 : null,
		},
		name: overrides.name === undefined ? "John Doe" : overrides.name,
		breaks: (overrides.breaks ?? []).map(([start, end]) => ({ started_at: jst(start), ended_at: end ? jst(end) : null })),
		monthSeconds: (overrides.monthHours ?? 30) * 3600,
	};
}

describe("renderCard", () => {
	it("matches the design character for character, spacing included", () => {
		const card = renderCard(
			record({
				id: 12,
				start: "2026-11-25T15:25",
				breaks: [
					["2026-11-25T16:03", "2026-11-25T16:32"],
					["2026-11-25T19:12", "2026-11-25T19:55"],
				],
				monthHours: 42.67,
			}),
			jst("2026-11-25T19:55"),
		);
		expect(card).toEqual({
			title: "**John Doe**  •  42.67h",
			color: 0xb3ff00,
			fields: [
				{ name: "Active  -  03:18_     _", value: "-# 15:25 - ", inline: true },
				{ name: "Resting  -  01:12", value: "-# 16:03 - 16:32, 19:12 - 19:55", inline: true },
			],
			footer: { text: "#12  •  Status - Active" },
			timestamp: "2026-11-25T06:25:00.000Z",
		});
	});

	it("just clocked in: Active, lime, nothing under Resting", () => {
		const card = renderCard(record({ start: "2026-11-25T03:10" }), jst("2026-11-25T03:10"));
		expect(card).toEqual({
			title: "**John Doe**  •  30.00h",
			color: 0xb3ff00,
			fields: cardFields("00:00", "03:10 - ", "00:00"),
			footer: { text: "#42  •  Status - Active" },
			timestamp: "2026-11-24T18:10:00.000Z",
		});
	});

	it("break just started: Resting, cyan, open break shown without an end", () => {
		const card = renderCard(record({ start: "2026-11-25T03:10", breaks: [["2026-11-25T04:00"]] }), jst("2026-11-25T04:00"));
		expect(card.fields).toEqual(cardFields("00:50", "03:10 - ", "00:00", "04:00 - "));
		expect(card.footer?.text).toBe("#42  •  Status - Resting");
		expect(card.color).toBe(0x00d5ff);
	});

	it("back from a break: Active again, with the break listed", () => {
		const card = renderCard(
			record({ start: "2026-11-25T03:10", breaks: [["2026-11-25T04:00", "2026-11-25T04:40"]] }),
			jst("2026-11-25T04:40"),
		);
		expect(card.fields).toEqual(cardFields("00:50", "03:10 - ", "00:40", "04:00 - 04:40"));
		expect(card.footer?.text).toBe("#42  •  Status - Active");
		expect(card.color).toBe(CardColor.Active);
	});

	it("finished with two breaks: grey, breaks joined with a comma", () => {
		const card = renderCard(
			record({
				start: "2026-11-25T03:10",
				end: "2026-11-25T05:30",
				breaks: [
					["2026-11-25T04:00", "2026-11-25T04:40"],
					["2026-11-25T05:00", "2026-11-25T05:15"],
				],
			}),
			jst("2026-11-25T09:00"), // a finished card does not depend on when it is drawn
		);
		expect(card.fields).toEqual(cardFields("01:25", "03:10 - 05:30", "00:55", "04:00 - 04:40, 05:00 - 05:15"));
		expect(card.footer?.text).toBe("#42  •  Status - Finished");
		expect(card.color).toBe(0xc5c6ca);
	});

	it("redrawn in the middle of a break: the open break counts as rest, not work", () => {
		const card = renderCard(record({ start: "2026-11-25T09:00", breaks: [["2026-11-25T12:00"]] }), jst("2026-11-25T12:30"));
		expect(card.fields).toEqual(cardFields("03:00", "09:00 - ", "00:30", "12:00 - "));
		expect(card.footer?.text).toBe("#42  •  Status - Resting");
	});

	it("deleted: keeps the times, says Deleted, red", () => {
		const card = renderCard(record({ start: "2026-11-25T09:00", end: "2026-11-25T18:00", deleted: true }), jst("2026-11-26T09:00"));
		expect(card.fields).toEqual(cardFields("09:00", "09:00 - 18:00", "00:00"));
		expect(card.footer?.text).toBe("#42  •  Status - Deleted");
		expect(card.color).toBe(CardColor.Deleted);
	});

	it("shows the month total with two decimals and the start as the timestamp", () => {
		const card = renderCard(
			record({ id: 7, start: "2026-12-01T00:30", end: "2026-12-01T02:00", monthHours: 132.5 }),
			jst("2026-12-01T02:00"),
		);
		expect(card.title).toBe("**John Doe**  •  132.50h");
		expect(card.timestamp).toBe("2026-11-30T15:30:00.000Z"); // Dec 1 in JST
	});

	it("an overnight session shows plain clock times and the full duration", () => {
		const card = renderCard(record({ start: "2026-11-25T22:00", end: "2026-11-26T01:30" }), jst("2026-11-26T01:30"));
		expect(card.fields).toEqual(cardFields("03:30", "22:00 - 01:30", "00:00"));
	});

	it("shows formatting characters in a display name as plain text", () => {
		const card = renderCard(record({ start: "2026-11-25T09:00", name: "Eve` @everyone\n**x_y**" }), jst("2026-11-25T09:00"));
		expect(card.title).toBe("**Eve' @everyone \\*\\*x\\_y\\*\\***  •  30.00h");
	});

	it("leaves out the oldest breaks when they do not all fit in a field", () => {
		const breaks = Array.from({ length: 100 }, (_, i): [string, string] => {
			const at = `2026-11-25T${String(9 + Math.floor(i / 10)).padStart(2, "0")}:${String((i % 10) * 6).padStart(2, "0")}`;
			return [at, at];
		});
		const value = renderCard(record({ start: "2026-11-25T09:00", breaks }), jst("2026-11-25T20:00")).fields![1].value;
		expect(value.length).toBeLessThanOrEqual(1024);
		expect(value).toMatch(/^-# …, \d\d:\d\d - /);
		expect(value).toMatch(/, 18:54 - 18:54$/);
	});

	it("falls back when the name is unknown or blank", () => {
		expect(renderCard(record({ start: "2026-11-25T09:00", name: null }), 0).title).toBe("**Unknown**  •  30.00h");
		expect(cleanName("  \n ")).toBe("Unknown");
		expect(cleanName("x".repeat(100))).toHaveLength(64);
	});
});
