import type { APIEmbed } from "discord-api-types/v10";
import { syncCard } from "../card";
import type { Deps } from "../deps";
import { parseMentions, stringOption, type CommandInteraction, type Person } from "../discord/interaction";
import { UserError } from "../errors";
import { text } from "../text";
import { DAY, fmtDateTime } from "../time";

export interface CommandContext {
	interaction: CommandInteraction;
	actor: Person; /** The person who ran the command. */
}

/** What the bot answers with: a confirmation, an error, or the result of /summary and /list. */
export interface Reply {
	content?: string;
	embeds?: APIEmbed[];
}

/** Throws UserError for anything the person should be told. */
type Run<Result> = (deps: Deps, ctx: CommandContext) => Promise<Result>;

export type Command =
	/**
	 * Commands that change data defer: Discord gets an immediate "thinking" reply and the work runs
	 * after it, so a slow moment never makes someone retry a toggle. When they work, that reply becomes
	 * a generic confirmation that is removed after a few seconds; the session card shows the result.
	 */
	| { defer: true; run: Run<void> }
	/** Read-only commands answer inline, and the reply is the answer. It is private unless the person sets the `public` option. */
	| { defer: false; run: Run<Reply> };

/**
 * Brings a session's card up to date after a change. The confirmation is generic and the card is
 * where the result shows, so a change that was saved but did not reach the card is reported as an error.
 */
export async function updateCard(deps: Deps, sessionId: number): Promise<void> {
	const status = await syncCard(deps, sessionId);

	if (status === "failed") throw new UserError(text.cardFailed);
	if (status === "forbidden") throw new UserError(text.cardForbidden(deps.config.cardChannelId));
}

/** Rules every hand-entered time range must meet. `end` is null for a session that stays live. */
export function validateRange(start: number, end: number | null, now: number): void {
	if (end !== null && start >= end) throw new UserError(text.startNotBeforeEnd(fmtDateTime(start), fmtDateTime(end)));
	if (start > now) throw new UserError(text.inFuture(fmtDateTime(start)));
	if (end !== null && end > now) throw new UserError(text.inFuture(fmtDateTime(end)));
	if (end !== null && end - start > DAY) throw new UserError(text.tooLong(fmtDateTime(start), fmtDateTime(end)));
}

/** D1 allows 100 bound parameters per query; 25 people is also what fits comfortably in one embed. */
export const MAX_TARGETS = 25;

/** The people mentioned in the `target` option, or undefined when it was not given. */
export function mentionedTargets(ctx: CommandContext): string[] | undefined {
	const input = stringOption(ctx.interaction, "target");
	if (input === undefined) return undefined;
	const ids = parseMentions(input);
	if (ids.length === 0) throw new UserError(text.badTarget);
	if (ids.length > MAX_TARGETS) throw new UserError(text.tooManyTargets(MAX_TARGETS));
	return ids;
}

/** Anyone may edit anyone's sessions, so every edit leaves a line in the Worker's logs saying who did what. */
export function audit(event: string, actor: Person, details: Record<string, unknown>): void {
	console.log(JSON.stringify({ event, actor: actor.id, ...details }));
}
