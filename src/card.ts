import type { APIEmbed } from 'discord-api-types/v10';
import type { Deps } from './deps';
import { DiscordApiError, DiscordErrorCode } from './discord/api';
import { claimCard, forgetCardMessage, getRev, loadCardRecord, releaseCardClaim, saveCardMessage, type CardRecord } from './repo';
import { floorMin, fmtDate, fmtDuration, fmtHours, fmtTime } from './time';

/**
 * The session card: the one Discord message that represents a session.
 */

export const CardColor = {
	Working: 0xb3ff00,
	Resting: 0x00d5ff,
	Finished: 0xc5c6ca,
	Deleted: 0xed4245,
} as const;

export type CardStatus = keyof typeof CardColor;

/** Names go inside inline code in the title, so they must not contain backticks or line breaks. */
export function cleanName(name: string): string {
	const cleaned = name.replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, 64);
	return cleaned === '' ? 'Unknown' : cleaned;
}

export function cardStatus(record: Pick<CardRecord, 'session' | 'breaks'>): CardStatus {
	if (record.session.deleted_at !== null) return 'Deleted';
	if (record.session.ended_at !== null) return 'Finished';
	return record.breaks.some((b) => b.ended_at === null) ? 'Resting' : 'Working';
}

/** Seconds worked and rested. For a live session both run up to `now`; a live break counts as rest. */
export function workAndRest(record: Pick<CardRecord, 'session' | 'breaks'>, now: number): { work: number; rest: number } {
	const end = record.session.ended_at ?? Math.max(now, record.session.started_at);
	const rest = record.breaks.reduce((sum, b) => sum + Math.max(0, (b.ended_at ?? end) - b.started_at), 0);
	return { work: Math.max(0, end - record.session.started_at - rest), rest };
}

export function renderCard(record: CardRecord, now: number): APIEmbed {
	const { session, breaks } = record;
	const status = cardStatus(record);
	const { work, rest } = workAndRest(record, now);

	const span = `${fmtTime(session.started_at)} - ${session.ended_at === null ? '' : fmtTime(session.ended_at)}`;
	const breakSpans = breaks.map((b) => `${fmtTime(b.started_at)} - ${b.ended_at === null ? '' : fmtTime(b.ended_at)}`);
	const restLine = breakSpans.length > 0 ? `${fmtDuration(rest)} (${breakSpans.join(' | ')})` : fmtDuration(rest);

	return {
		title: `\`${cleanName(record.name ?? '')} (${fmtHours(record.monthSeconds)})\``,
		description: [`\`Status: ${status}\``, `\`Work: ${fmtDuration(work)} (${span})\``, `\`Rest: ${restLine}\``].join('\n'),
		color: CardColor[status],
		footer: { text: `#${session.id} · ${fmtDate(session.started_at)}` },
	};
}

export type SyncStatus =
	/** The card shows the session's current state. */
	| 'synced'
	/** Another request is posting this card right now and will bring it up to date. */
	| 'pending'
	/** Discord could not be reached or refused. The next change to the session tries again. */
	| 'failed'
	/** The bot cannot see or post in the card channel. */
	| 'forbidden';

export interface SyncOutcome {
	status: SyncStatus;
	/** Jump link to the card, when it exists. */
	link?: string;
	/** The session as last read, so callers can describe it without querying again. */
	record?: CardRecord;
}

const MAX_SYNC_ROUNDS = 4;

/**
 * Makes a session's card match the database: posts it the first time, edits it afterwards.
 *
 * Several requests can sync the same card at once (a quick /log then /break), and Discord may apply
 * their edits in any order. So after every write this checks the session's `rev` again and goes round
 * once more if it moved: the last writer always ends up having written the latest state.
 */
export async function syncCard(deps: Deps, sessionId: number): Promise<SyncOutcome> {
	let link: string | undefined;
	let record: CardRecord | undefined;
	try {
		for (let round = 0; round < MAX_SYNC_ROUNDS; round++) {
			const raw = deps.now();
			record = (await loadCardRecord(deps.db, sessionId)) ?? undefined;
			if (!record) return { status: 'failed' };
			const { session } = record;
			const embed = renderCard(record, floorMin(raw));

			if (session.message_id !== null && session.channel_id !== null) {
				link = messageLink(deps.config.guildId, session.channel_id, session.message_id);
				try {
					await deps.discord.editMessage(session.channel_id, session.message_id, { embeds: [embed] });
				} catch (error) {
					if (error instanceof DiscordApiError && error.code === DiscordErrorCode.UnknownMessage) {
						// Someone deleted the message by hand. Forget it and post a replacement on the next round.
						await forgetCardMessage(deps.db, sessionId, session.message_id);
						link = undefined;
						continue;
					}
					throw error;
				}
			} else {
				// A session deleted before its card was ever posted needs no card.
				if (session.deleted_at !== null) return { status: 'synced', record };
				if (!(await claimCard(deps.db, sessionId, raw))) return { status: 'pending', record };
				let posted;
				try {
					posted = await deps.discord.createMessage(deps.config.cardChannelId, { embeds: [embed] });
				} catch (error) {
					await releaseCardClaim(deps.db, sessionId);
					throw error;
				}
				await saveCardMessage(deps.db, sessionId, posted.channel_id, posted.id);
				link = messageLink(deps.config.guildId, posted.channel_id, posted.id);
			}

			if ((await getRev(deps.db, sessionId)) === session.rev) return { status: 'synced', link, record };
		}
		// Still changing after several rounds; whoever is changing it is syncing too.
		return { status: 'pending', link, record };
	} catch (error) {
		console.error(`card sync failed for session ${sessionId}:`, error);
		const forbidden =
			error instanceof DiscordApiError &&
			(error.code === DiscordErrorCode.UnknownChannel ||
				error.code === DiscordErrorCode.MissingAccess ||
				error.code === DiscordErrorCode.MissingPermissions);
		return { status: forbidden ? 'forbidden' : 'failed', link, record };
	}
}

function messageLink(guildId: string, channelId: string, messageId: string): string {
	return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}
