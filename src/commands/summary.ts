import { stringOption } from "../discord/interaction";
import { getNames, summarize, summarizeEveryone } from "../repo";
import { floorMin, parseRange } from "../time";
import { renderSummary } from "../views";
import { MAX_TARGETS, mentionedTargets, type Command } from "./shared";

/**
 * /summary: hours worked per person in a period, shown only to the person who asked unless they set `public`.
 * Without a target it covers everyone with a session in the period, as many as fit in one reply.
 */
export const summary: Command = {
	defer: false,
	async run(deps, ctx) {
		const now = floorMin(deps.now());
		const range = parseRange(stringOption(ctx.interaction, "date"), now);
		const period = { from: range.from, to: range.to, now };
		const userIds = mentionedTargets(ctx);
		const all = userIds ? await summarize(deps.db, { userIds, ...period }) : await summarizeEveryone(deps.db, period);
		const totals = new Map([...all].slice(0, MAX_TARGETS));
		const names = await getNames(deps.db, [...totals.keys()]);
		names.set(ctx.actor.id, ctx.actor.name); // fresher than the stored name, and there even on someone's first command
		return { embeds: [renderSummary(range.label, totals, names, all.size)] };
	},
};
