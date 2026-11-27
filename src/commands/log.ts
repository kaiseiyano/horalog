import { syncCard, workAndRest } from "../card";
import { UserError } from "../errors";
import { toggleLog, upsertUser } from "../repo";
import { text } from "../text";
import { floorMin, fmtDuration, fmtTime } from "../time";
import { confirmation, type Command } from "./shared";

/** /log: start a session, or end the live one (and its live break). */
export const log: Command = {
	defer: true,
	async run(deps, { actor }) {
		const raw = deps.now();
		const now = floorMin(raw);
		await upsertUser(deps.db, actor.id, actor.name, raw);

		const result = await toggleLog(deps.db, actor.id, now, raw);
		if (result.action === "just_started") throw new UserError(text.logJustStarted(result.sessionId));

		const card = await syncCard(deps, result.sessionId);
		const session = card.record?.session;
		if (result.action === "started") {
			return confirmation(deps, text.logStarted(result.sessionId, fmtTime(session?.started_at ?? now)), card);
		}
		const { work, rest } = card.record ? workAndRest(card.record, now) : { work: 0, rest: 0 };
		return confirmation(
			deps,
			text.logEnded(result.sessionId, fmtTime(session?.ended_at ?? now), fmtDuration(work), fmtDuration(rest)),
			card,
		);
	},
};
