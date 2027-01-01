import type { APIEmbed } from "discord-api-types/v10";
import { BLANK, CardColor, escapeMarkdown } from "./card";
import type { ListRow, Totals } from "./repo";
import { fmtDuration, fmtHours, fmtMonthDay, fmtTime } from "./time";

/**
 * The /summary and /list replies. /summary is a plain embed with a column per person. /list is one grey embed
 * whose lines are inline code, with people shown as mentions outside the code, where Discord renders them.
 */

/** Discord's limit for an embed description. */
const DESCRIPTION_LIMIT = 4096;

const sessionsWord = (n: number): string => (n === 1 ? "session" : "sessions");
const liveSuffix = (liveSeconds: number | null): string => (liveSeconds === null ? "" : ` · live +${fmtDuration(liveSeconds)}`);

/** "132.50h · 22 sessions · live +01:15" */
const totalsText = (totals: Totals): string =>
	`${fmtHours(totals.workSeconds)} · ${totals.sessions} ${sessionsWord(totals.sessions)}${liveSuffix(totals.liveSeconds)}`;

/**
 * One column per person with their hours from finished sessions, three to a row. `totals` is in display order.
 * Field names cannot render mentions, so people are shown by name. Someone the bot has never seen has no
 * name to show, so their mention goes next to the hours, where Discord does render it.
 * `people` is how many there are in all; when that is more than are in `totals`, a note says so.
 */
export function renderSummary(label: string, totals: Map<string, Totals>, names: Map<string, string>, people = totals.size): APIEmbed {
	const title = `Summary  •  ${label}`;
	if (totals.size === 0) return { title, description: "No sessions in this period." };

	const fields = [...totals].map(([userId, t]) => {
		const name = names.get(userId);
		const hours = fmtHours(t.workSeconds);
		return {
			name: escapeMarkdown(name ?? "Unknown"),
			value: name === undefined ? `${hours}  •  <@${userId}>` : `-# ${hours}`,
			inline: true,
		};
	});
	// Discord stretches a last row of two across the full width; an empty third column keeps it under the rows above.
	if (fields.length > 3 && fields.length % 3 === 2) fields.push({ name: BLANK, value: BLANK, inline: true });

	if (people <= totals.size) return { title, fields };
	return {
		title,
		fields,
		footer: { text: `Showing the ${totals.size} with the most hours, of ${people} people. Use target to see others.` },
	};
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
