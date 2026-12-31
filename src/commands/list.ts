import { stringOption } from "../discord/interaction";
import { listSessions } from "../repo";
import { floorMin, parseRange } from "../time";
import { renderList } from "../views";
import { resolveTargets, type Command } from "./shared";

/** More than this never fits in one embed anyway; the reply says so when the range holds more. */
const LIST_LIMIT = 100;

/** /list: the sessions in a period, with the ids that /update and /delete take. */
export const list: Command = {
	defer: false,
	public: false,
	async run(deps, ctx) {
		const now = floorMin(deps.now());
		const range = parseRange(stringOption(ctx.interaction, "date"), now);
		const query = { userIds: resolveTargets(ctx), from: range.from, to: range.to, now };
		const { rows, totals } = await listSessions(deps.db, query, LIST_LIMIT);
		return { embeds: [renderList(range.label, rows, totals)] };
	},
};
