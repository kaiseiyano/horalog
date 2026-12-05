import { UserError } from "../errors";
import { toggleLog, upsertUser } from "../repo";
import { text } from "../text";
import { floorMin } from "../time";
import { updateCard, type Command } from "./shared";

/** /log: start a session, or end the live one (and its live break). */
export const log: Command = {
	defer: true,
	async run(deps, { actor }) {
		const raw = deps.now();
		const now = floorMin(raw);

		await upsertUser(deps.db, actor.id, actor.name, raw);

		const result = await toggleLog(deps.db, actor.id, now, raw);

		if (result.action === "just_started") {
			throw new UserError(text.logJustStarted(result.sessionId));
		}

		await updateCard(deps, result.sessionId);
	},
};
