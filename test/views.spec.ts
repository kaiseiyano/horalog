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
	const people = (count: number) => {
		const ids = Array.from({ length: count }, (_, i) => `${100000000000000000n + BigInt(i)}`);
		return { totals: new Map(ids.map((id) => [id, totals(1, 42.67)])), names: new Map(ids.map((id) => [id, "*".repeat(64)])) };
	};

	it("matches the design: a column per person, in the order given", () => {
		const summary = renderSummary(
			"2026-12",
			new Map([
				["1", totals(22, 42.67)],
				["2", totals(1, 8, 75)], // the live session is not counted
				["3", totals(0, 0)],
			]),
			new Map([
				["3", "Mitsuru Koyama"],
				["2", "Kaisei Yano"],
				["1", "John Doe"],
			]),
		);
		expect(summary).toEqual({
			title: "Summary  •  2026-12",
			fields: [
				{ name: "John Doe", value: "-# 42.67h", inline: true },
				{ name: "Kaisei Yano", value: "-# 8.00h", inline: true },
				{ name: "Mitsuru Koyama", value: "-# 0.00h", inline: true },
			],
		});
	});

	it("mentions someone whose name is not known, and escapes formatting in names", () => {
		const summary = renderSummary(
			"2026",
			new Map([
				["1", totals(0, 0)],
				["2", totals(0, 0)],
			]),
			new Map([["2", "x_y_"]]),
		);
		expect(summary.fields).toEqual([
			{ name: "Unknown", value: "0.00h  •  <@1>", inline: true },
			{ name: "x\\_y\\_", value: "-# 0.00h", inline: true },
		]);
	});

	it.each([
		[1, 1],
		[2, 2],
		[4, 4],
		[5, 6],
		[6, 6],
		[23, 24],
		[25, 25],
	])("draws %i people as %i columns, within Discord's limits", (count, columns) => {
		const { totals, names } = people(count);
		const fields = renderSummary("2026", totals, names).fields!;
		expect(fields).toHaveLength(columns); // at most 25
		expect(fields.every((field) => field.name.length > 0 && field.name.length <= 256 && field.value.length > 0)).toBe(true);
		expect(fields.reduce((sum, field) => sum + field.name.length + field.value.length, 0)).toBeLessThan(5900); // 6000 for the whole embed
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
