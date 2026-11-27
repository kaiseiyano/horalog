import { describe, expect, it } from "vitest";
import type { ListRow, Totals } from "../src/repo";
import { renderList, renderSummary } from "../src/views";
import { jst } from "./helpers";

const totals = (sessions: number, hours: number, liveMinutes: number | null = null): Totals => ({
	sessions,
	workSeconds: hours * 3600,
	liveSeconds: liveMinutes === null ? null : liveMinutes * 60,
});

describe("renderSummary", () => {
	it("shows a single person on one line with no total", () => {
		expect(renderSummary("2026-11", new Map([["1", totals(22, 132.5)]])).description).toBe("<@1> `132.50h · 22 sessions`");
	});

	it("aligns the numbers and adds a total for several people", () => {
		const summary = renderSummary(
			"2026",
			new Map([
				["1", totals(22, 132.5)],
				["2", totals(1, 8, 75)],
				["3", totals(0, 0)],
			]),
		);
		expect(summary.title).toBe("`Summary 2026`");
		expect(summary.description).toBe(
			[
				"<@1> `132.50h · 22 sessions`",
				"<@2> `  8.00h ·  1 session · live +01:15`",
				"<@3> `  0.00h ·  0 sessions`",
				"`Total: 140.50h · 23 sessions · live +01:15`",
			].join("\n"),
		);
	});

	it("stays within the embed limit for the most people a command accepts", () => {
		const everyone = new Map(Array.from({ length: 25 }, (_, i) => [`${100000000000000000n + BigInt(i)}`, totals(250, 2000.25, 600)]));
		expect(renderSummary("2026", everyone).description!.length).toBeLessThanOrEqual(4096);
	});
});

describe("renderList", () => {
	const row = (id: number, userId: string, start: string, end: string | null, workMinutes: number): ListRow => ({
		id,
		user_id: userId,
		started_at: jst(start),
		ended_at: end === null ? null : jst(end),
		work_seconds: workMinutes * 60,
	});

	it("shows a person without sessions as an empty block", () => {
		expect(renderList("2026-11", [], new Map([["1", totals(0, 0)]])).description).toBe("<@1>\n`0.00h · 0 sessions`");
	});

	it("pads ids so the columns line up", () => {
		const list = renderList(
			"2026-11",
			[row(120, "1", "2026-11-26T09:00", null, 30), row(7, "1", "2026-11-25T09:00", "2026-11-25T18:00", 480)],
			new Map([["1", totals(1, 8, 30)]]),
		);
		expect(list.description).toBe(
			[
				"<@1>",
				"`#  7  11-25  09:00 - 18:00  08:00`",
				"`#120  11-26  09:00 -        00:30  live`",
				"`8.00h · 1 session · live +00:30`",
			].join("\n"),
		);
	});

	it("never exceeds the embed limit, however many people and rows there are", () => {
		for (const people of [1, 5, 25]) {
			const ids = Array.from({ length: people }, (_, i) => `${100000000000000000n + BigInt(i)}`);
			// 100 rows, newest first, spread across the people; far more sessions exist than are listed.
			const rows = Array.from({ length: 100 }, (_, i) =>
				row(900_000 - i, ids[i % people], "2026-11-25T09:00", "2026-11-25T18:00", 99 * 60 + 59),
			);
			const list = renderList("2026", rows, new Map(ids.map((id) => [id, totals(400, 3200.75, 1439)])));
			const lines = list.description!.split("\n");

			expect(list.description!.length).toBeLessThanOrEqual(4096);
			const shown = lines.filter((line) => line.startsWith("`#")).length;
			expect(shown).toBeGreaterThan(0);
			expect(lines.at(-1)).toBe(`Showing the latest ${shown} of ${people * 401}. Narrow the date range to see the rest.`);
			// The rows that were kept are the newest ones.
			expect(list.description).toContain("#900000");
		}
	});
});
