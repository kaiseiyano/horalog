import { syncCard } from '../card';
import { stringOption, userOption } from '../discord/interaction';
import { UserError } from '../errors';
import { insertSession, upsertUser } from '../repo';
import { text } from '../text';
import { firstAfter, floorMin, fmtDateTime, fmtDuration, lastAtOrBefore, parseTimeInput } from '../time';
import { audit, confirmation, validateRange, type Command } from './shared';

/** /insert: add a finished session by hand, for yourself or for someone else. */
export const insert: Command = {
	defer: true,
	async run(deps, { interaction, actor }) {
		const raw = deps.now();
		const now = floorMin(raw);

		const startInput = parseTimeInput(stringOption(interaction, 'start') ?? '');
		const endInput = parseTimeInput(stringOption(interaction, 'end') ?? '');
		// A bare time means the most recent such moment for the start, and the first one after the start for the end.
		const start = startInput.kind === 'instant' ? startInput.at : lastAtOrBefore(startInput.clock, now);
		const end = endInput.kind === 'instant' ? endInput.at : firstAfter(endInput.clock, start);
		validateRange(start, end, now);

		const target = userOption(interaction, 'target') ?? { ...actor, bot: false };
		if (target.bot) throw new UserError(text.targetIsBot);
		await upsertUser(deps.db, actor.id, actor.name, raw);
		if (target.id !== actor.id) await upsertUser(deps.db, target.id, target.name, raw);

		const result = await insertSession(deps.db, { userId: target.id, actorId: actor.id, start, end, raw });
		if (!result.ok) throw new UserError(text.overlaps(fmtDateTime(start), fmtDateTime(end), result.conflicts));
		audit('session.inserted', actor, { session: result.sessionId, user: target.id, start, end });

		const card = await syncCard(deps, result.sessionId);
		return confirmation(
			deps,
			text.inserted(result.sessionId, target.id, fmtDateTime(start), fmtDateTime(end), fmtDuration(end - start)),
			card,
		);
	},
};
