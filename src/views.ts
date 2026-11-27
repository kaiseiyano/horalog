import type { APIEmbed } from "discord-api-types/v10";
import { CardColor } from "./card";
import type { ListRow, Totals } from "./repo";
import { fmtDuration, fmtHours, fmtMonthDay, fmtTime } from "./time";

/**
 * The /summary and /list replies. Same visual language as the session card: one grey embed whose
 * lines are inline code. People are shown as mentions outside the code, where Discord renders them.
 */

/** Discord's limit for an embed description. */
const DESCRIPTION_LIMIT = 4096;

const sessionsWord = (n: number): string => (n === 1 ? "session" : "sessions");
const liveSuffix = (liveSeconds: number | null): string => (liveSeconds === null ? "" : ` · live +${fmtDuration(liveSeconds)}`);

/** "132.50h · 22 sessions · live +01:15", with the numbers padded to the given widths so lines align. */
function totalsText(totals: Totals, hoursWidth = 0, countWidth = 0): string {
	const hours = fmtHours(totals.workSeconds).padStart(hoursWidth);
	const count = String(totals.sessions).padStart(countWidth);
	return `${hours} · ${count} ${sessionsWord(totals.sessions)}${liveSuffix(totals.liveSeconds)}`;
}

function grandTotal(all: Totals[]): Totals {
	const live = all.filter((t) => t.liveSeconds !== null);
	return {
		sessions: all.reduce((sum, t) => sum + t.sessions, 0),
		workSeconds: all.reduce((sum, t) => sum + t.workSeconds, 0),
		liveSeconds: live.length > 0 ? live.reduce((sum, t) => sum + (t.liveSeconds ?? 0), 0) : null,
	};
}

/** One line per person, plus a total when there is more than one. `totals` is in display order. */
export function renderSummary(label: string, totals: Map<string, Totals>): APIEmbed {
	const all = [...totals.values()];
	const hoursWidth = Math.max(...all.map((t) => fmtHours(t.workSeconds).length));
	const countWidth = Math.max(...all.map((t) => String(t.sessions).length));

	const lines = [...totals].map(([userId, t]) => `<@${userId}> \`${totalsText(t, hoursWidth, countWidth)}\``);
	if (all.length > 1) lines.push(`\`Total: ${totalsText(grandTotal(all))}\``);

	return { title: `\`Summary ${label}\``, description: lines.join("\n"), color: CardColor.Finished };
}

/**
 * Sessions grouped by person, oldest first within each, followed by that person's totals.
 * `rows` are the newest sessions in the range, newest first. When there are more sessions than fit
 * (in `rows` or in the embed), the oldest are left out and a note says how many are shown.
 */
export function renderList(label: string, rows: ListRow[], totals: Map<string, Totals>): APIEmbed {
	const inRange = [...totals.values()].reduce((sum, t) => sum + t.sessions + (t.liveSeconds === null ? 0 : 1), 0);
	const idWidth = Math.max(0, ...rows.map((row) => String(row.id).length));
	const note = (shown: number) => `Showing the latest ${shown} of ${inRange}. Narrow the date range to see the rest.`;

	const rowLine = (row: ListRow): string => {
		const id = `#${String(row.id).padStart(idWidth)}`;
		const end = row.ended_at === null ? "     " : fmtTime(row.ended_at);
		const live = row.ended_at === null ? "  live" : "";
		return `\`${id}  ${fmtMonthDay(row.started_at)}  ${fmtTime(row.started_at)} - ${end}  ${fmtDuration(row.work_seconds)}${live}\``;
	};

	// Everything except the rows is fixed, so work out how much room the rows have, then take the newest that fit.
	const footers = new Map([...totals].map(([userId, t]) => [userId, `<@${userId}>\n\`${totalsText(t)}\``]));
	let room = DESCRIPTION_LIMIT - [...footers.values()].reduce((sum, block) => sum + block.length + 2, 0) - note(inRange).length - 2;
	const shown: ListRow[] = [];
	for (const row of rows) {
		const cost = rowLine(row).length + 1;
		if (cost > room) break;
		room -= cost;
		shown.push(row);
	}

	const blocks = [...totals].map(([userId, t]) => {
		const own = shown.filter((row) => row.user_id === userId).reverse();
		return [`<@${userId}>`, ...own.map(rowLine), `\`${totalsText(t)}\``].join("\n");
	});
	if (shown.length < inRange) blocks.push(note(shown.length));

	return { title: `\`Sessions ${label}\``, description: blocks.join("\n\n"), color: CardColor.Finished };
}
