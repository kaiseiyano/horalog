import { syncCard, workAndRest } from '../card';
import { integerOption, stringOption } from '../discord/interaction';
import { UserError } from '../errors';
import { getSession, updateSession, upsertUser } from '../repo';
import { text } from '../text';
import { firstAfter, floorMin, fmtDateTime, fmtDuration, nearestTo, parseTimeInput } from '../time';
import { audit, confirmation, validateRange, type Command } from './shared';

/** /update: change a session's start and/or end. Giving an end to a live session finishes it. */
export const update: Command = {
	defer: true,
	async run(deps, { interaction, actor }) {
		const raw = deps.now();
		const now = floorMin(raw);
		const id = integerOption(interaction, 'id') ?? 0;

		const startText = stringOption(interaction, 'start');
		const endText = stringOption(interaction, 'end');
		if (startText === undefined && endText === undefined) throw new UserError(text.nothingToUpdate);
		const startInput = startText === undefined ? undefined : parseTimeInput(startText);
		const endInput = endText === undefined ? undefined : parseTimeInput(endText);
		await upsertUser(deps.db, actor.id, actor.name, raw);

		// The new times depend on the current ones, so this reads, then writes only if nothing changed in between.
		for (let attempt = 0; attempt < 2; attempt++) {
			const session = await getSession(deps.db, id);
			if (!session) throw new UserError(text.notFound(id));

			// A bare time means the one nearest the current start, and the first one after the start for the end.
			const start = !startInput
				? session.started_at
				: startInput.kind === 'instant'
					? startInput.at
					: nearestTo(startInput.clock, session.started_at);
			const end = !endInput ? session.ended_at : endInput.kind === 'instant' ? endInput.at : firstAfter(endInput.clock, start);
			validateRange(start, end, now);

			const result = await updateSession(deps.db, { id, expectedRev: session.rev, start, end, actorId: actor.id, raw });
			if (result.status === 'stale') continue;
			if (result.status === 'not_found') throw new UserError(text.notFound(id));
			if (result.status === 'overlap') {
				throw new UserError(text.overlaps(fmtDateTime(start), end === null ? null : fmtDateTime(end), result.conflicts));
			}
			audit('session.updated', actor, {
				session: id,
				user: session.user_id,
				from: { start: session.started_at, end: session.ended_at },
				to: { start, end },
			});

			const card = await syncCard(deps, id);
			const work = card.record ? workAndRest(card.record, now).work : (end ?? now) - start;
			const updated = text.updated(id, fmtDateTime(start), end === null ? null : fmtDateTime(end), fmtDuration(work));
			const adjusted = text.breaksAdjusted(result.removedBreaks, result.shortenedBreaks);
			return confirmation(deps, adjusted ? `${updated} ${adjusted}` : updated, card);
		}
		throw new UserError(text.changedMeanwhile(id));
	},
};
