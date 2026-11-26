import type { APIEmbed } from 'discord-api-types/v10';
import type { SyncOutcome } from '../card';
import type { Deps } from '../deps';
import { parseMentions, stringOption, type CommandInteraction, type Person } from '../discord/interaction';
import { UserError } from '../errors';
import { text } from '../text';
import { DAY, fmtDateTime } from '../time';

export interface CommandContext {
	interaction: CommandInteraction;
	/** The person who ran the command. */
	actor: Person;
}

/** What a command answers with. Always shown only to the person who ran it. */
export interface Reply {
	content?: string;
	embeds?: APIEmbed[];
}

export interface Command {
	/**
	 * Commands that change data defer: Discord gets an immediate "thinking" reply and the work runs
	 * after it, so a slow moment never makes someone retry a toggle. Read-only commands answer inline.
	 */
	defer: boolean;
	/** Throws UserError for anything the person should be told. */
	run(deps: Deps, ctx: CommandContext): Promise<Reply>;
}

/** A confirmation, followed by a jump link to the card or by why the card could not follow. */
export function confirmation(deps: Deps, message: string, card: SyncOutcome): Reply {
	const lines = [card.link ? `${message} ${card.link}` : message];
	if (card.status === 'failed') lines.push(text.cardFailed);
	if (card.status === 'forbidden') lines.push(text.cardForbidden(deps.config.cardChannelId));
	return { content: lines.join('\n') };
}

/** Rules every hand-entered time range must meet. `end` is null for a session that stays live. */
export function validateRange(start: number, end: number | null, now: number): void {
	if (end !== null && start >= end) throw new UserError(text.startNotBeforeEnd(fmtDateTime(start), fmtDateTime(end)));
	if (start > now) throw new UserError(text.inFuture(fmtDateTime(start)));
	if (end !== null && end > now) throw new UserError(text.inFuture(fmtDateTime(end)));
	if (end !== null && end - start > DAY) throw new UserError(text.tooLong(fmtDateTime(start), fmtDateTime(end)));
}

/** D1 allows 100 bound parameters per query; 25 people is also what fits comfortably in one embed. */
const MAX_TARGETS = 25;

/** The people a /summary or /list is about: everyone mentioned in `target`, or the caller. */
export function resolveTargets(ctx: CommandContext): string[] {
	const input = stringOption(ctx.interaction, 'target');
	if (input === undefined) return [ctx.actor.id];
	const ids = parseMentions(input);
	if (ids.length === 0) throw new UserError(text.badTarget);
	if (ids.length > MAX_TARGETS) throw new UserError(text.tooManyTargets(MAX_TARGETS));
	return ids;
}

/** Anyone may edit anyone's sessions, so every edit leaves a line in the Worker's logs saying who did what. */
export function audit(event: string, actor: Person, details: Record<string, unknown>): void {
	console.log(JSON.stringify({ event, actor: actor.id, ...details }));
}
