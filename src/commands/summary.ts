import { stringOption } from "../discord/interaction";
import { getNames, summarize } from "../repo";
import { floorMin, parseRange } from "../time";
import { renderSummary } from "../views";
import { resolveTargets, type Command } from "./shared";

/** /summary: hours worked per person in a period, shown only to the person who asked unless they set `public`. */
export const summary: Command = {
	defer: false,
	async run(deps, ctx) {
		const now = floorMin(deps.now());
		const range = parseRange(stringOption(ctx.interaction, "date"), now);
		const userIds = resolveTargets(ctx);
		const [totals, names] = await Promise.all([
			summarize(deps.db, { userIds, from: range.from, to: range.to, now }),
			getNames(deps.db, userIds),
		]);
		names.set(ctx.actor.id, ctx.actor.name); // fresher than the stored name, and there even on someone's first command
		return { embeds: [renderSummary(range.label, totals, names)] };
	},
};
