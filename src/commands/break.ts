import { syncCard } from "../card";
import { UserError } from "../errors";
import { toggleBreak, upsertUser } from "../repo";
import { text } from "../text";
import { floorMin, fmtDuration, fmtTime } from "../time";
import { confirmation, type Command } from "./shared";

/** /break: start a break in the live session, or end the live break. */
export const breakCommand: Command = {
	defer: true,
	async run(deps, { actor }) {
		const raw = deps.now();
		await upsertUser(deps.db, actor.id, actor.name, raw);

		const result = await toggleBreak(deps.db, actor.id, floorMin(raw), raw);
		if (result.action === "no_session") throw new UserError(text.breakNoSession);
		if (result.action === "just_started") throw new UserError(text.breakJustStarted(result.sessionId));

		const card = await syncCard(deps, result.sessionId);
		const message =
			result.action === "started"
				? text.breakStarted(result.sessionId, fmtTime(result.startedAt))
				: text.breakEnded(result.sessionId, fmtTime(result.endedAt), fmtDuration(result.endedAt - result.startedAt));
		return confirmation(deps, message, card);
	},
};
