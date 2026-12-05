import { integerOption } from "../discord/interaction";
import { UserError } from "../errors";
import { deleteSession, upsertUser } from "../repo";
import { text } from "../text";
import { floorMin } from "../time";
import { audit, updateCard, type Command } from "./shared";

/** /delete: remove a session from all totals. Its message stays and is redrawn as deleted. */
export const deleteCommand: Command = {
	defer: true,
	async run(deps, { interaction, actor }) {
		const raw = deps.now();
		const now = floorMin(raw);
		const id = integerOption(interaction, "id") ?? 0;
		await upsertUser(deps.db, actor.id, actor.name, raw);

		const deleted = await deleteSession(deps.db, { id, actorId: actor.id, now, raw });
		if (!deleted) throw new UserError(text.notFound(id));
		audit("session.deleted", actor, { session: id, user: deleted.user_id, start: deleted.started_at, end: deleted.ended_at });

		await updateCard(deps, id);
	},
};
