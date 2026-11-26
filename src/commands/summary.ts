import { stringOption } from '../discord/interaction';
import { summarize } from '../repo';
import { floorMin, parseRange } from '../time';
import { renderSummary } from '../views';
import { resolveTargets, type Command } from './shared';

/** /summary: hours worked and number of sessions per person in a period. */
export const summary: Command = {
	defer: false,
	async run(deps, ctx) {
		const now = floorMin(deps.now());
		const range = parseRange(stringOption(ctx.interaction, 'date'), now);
		const totals = await summarize(deps.db, { userIds: resolveTargets(ctx), from: range.from, to: range.to, now });
		return { embeds: [renderSummary(range.label, totals)] };
	},
};
