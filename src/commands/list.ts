import { stringOption } from "../discord/interaction";
import { listSessions } from "../repo";
import { floorMin, parseRange } from "../time";
import { renderList } from "../views";
import { mentionedTargets, type Command } from "./shared";

/** More than this never fits in one embed anyway; the reply says so when the range holds more. */
const LIST_LIMIT = 100;

/** /list: the sessions in a period, with the ids that /update and /delete take. */
export const list: Command = {
	defer: false,
	async run(deps, ctx) {
		const now = floorMin(deps.now());
		const range = parseRange(stringOption(ctx.interaction, "date"), now);
		const query = { userIds: mentionedTargets(ctx) ?? [ctx.actor.id], from: range.from, to: range.to, now };
		const { rows, totals } = await listSessions(deps.db, query, LIST_LIMIT);
		return { embeds: [renderList(range.label, rows, totals)] };
	},
};
