import { deleteCommand } from "./delete";
import { insert } from "./insert";
// import { list } from "./list";
import { log } from "./log";
import { rest } from "./rest";
import type { Command } from "./shared";
import { summary } from "./summary";
import { update } from "./update";

/** Handlers by slash-command name. The names must match src/discord/commands.ts. */
export const commands: Record<string, Command> = {
	log,
	rest,
	summary,
	// list,
	insert,
	update,
	delete: deleteCommand,
};
