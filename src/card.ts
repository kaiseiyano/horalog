import type { APIEmbed } from "discord-api-types/v10";
import type { Deps } from "./deps";
import { DiscordApiError, DiscordErrorCode } from "./discord/api";
import { claimCard, forgetCardMessage, getRev, loadCardRecord, releaseCardClaim, saveCardMessage, type CardRecord } from "./repo";
import { floorMin, fmtDuration, fmtTime } from "./time";

/**
 * The session card: the one Discord message that represents a session.
 * It only shows facts about that session. A total over several sessions would go stale when another one changes.
 * The spacing in its texts (double spaces around bullets, the gap after the first column) is part of the design.
 */

export const CardColor = {
	Active: 0xb3ff00,
	Resting: 0x00d5ff,
	Finished: 0xc5c6ca,
	Deleted: 0xed4245,
} as const;

export type CardStatus = keyof typeof CardColor;

/** A display name as one short line without backticks. */
export function cleanName(name: string): string {
	const cleaned = name.replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 64);
	return cleaned === "" ? "Unknown" : cleaned;
}

export function cardStatus(record: Pick<CardRecord, "session" | "breaks">): CardStatus {
	if (record.session.deleted_at !== null) return "Deleted";
	if (record.session.ended_at !== null) return "Finished";
	return record.breaks.some((b) => b.ended_at === null) ? "Resting" : "Active";
}

/** Seconds worked and rested. For a live session both run up to `now`; a live break counts as rest. */
export function workAndRest(record: Pick<CardRecord, "session" | "breaks">, now: number): { work: number; rest: number } {
	const end = record.session.ended_at ?? Math.max(now, record.session.started_at);
	const rest = record.breaks.reduce((sum, b) => sum + Math.max(0, (b.ended_at ?? end) - b.started_at), 0);
	return { work: Math.max(0, end - record.session.started_at - rest), rest };
}

/** Room for text in one embed field: Discord's limit for its value, less the "-# " that makes it small. */
const FIELD_VALUE_LIMIT = 1024 - "-# ".length;

/** Discord refuses empty field texts, so anything left blank gets an invisible character. */
export const BLANK = "\u200b";

/** Italic markers around spaces: Discord draws them as a gap, which keeps the two columns apart. */
const COLUMN_GAP = "_     _";

/** Names are shown as text, so anything Discord would read as formatting is escaped. */
export const escapeMarkdown = (s: string): string => s.replace(/[\\*_~|`<>[\]()]/g, "\\$&");

const fmtSpan = (start: number, end: number | null): string => `${fmtTime(start)} - ${end === null ? "" : fmtTime(end)}`;

/** "16:03 - 16:32, 19:12 - 19:55". If they do not all fit in a field, the oldest are left out. */
function fmtBreaks(breaks: CardRecord["breaks"]): string {
	if (breaks.length === 0) return BLANK;
	const spans = breaks.map((b) => fmtSpan(b.started_at, b.ended_at));
	const all = spans.join(", ");
	if (all.length <= FIELD_VALUE_LIMIT) return all;
	while (`…, ${spans.join(", ")}`.length > FIELD_VALUE_LIMIT) spans.shift();
	return `…, ${spans.join(", ")}`;
}

export function renderCard(record: CardRecord, now: number): APIEmbed {
	const { session, breaks } = record;
	const status = cardStatus(record);
	const { work, rest } = workAndRest(record, now);

	return {
		title: `**${escapeMarkdown(cleanName(record.name ?? ""))}**`,
		color: CardColor[status],
		fields: [
			{
				name: `Active  -  ${fmtDuration(work)}${COLUMN_GAP}`,
				value: `-# ${fmtSpan(session.started_at, session.ended_at)}`,
				inline: true,
			},
			{ name: `Resting  -  ${fmtDuration(rest)}`, value: `-# ${fmtBreaks(breaks)}`, inline: true },
		],
		footer: { text: `#${session.id}  •  Status - ${status}` },
		// Discord draws this after the footer, in each reader's own time zone ("Today at 9:00 AM").
		timestamp: new Date(session.started_at * 1000).toISOString(),
	};
}

export type SyncStatus =
	/** The card shows the session's current state. */
	| "synced"
	/** Another request is posting this card right now and will bring it up to date. */
	| "pending"
	/** Discord could not be reached or refused. The next change to the session tries again. */
	| "failed"
	/** The bot cannot see or post in the card channel. */
	| "forbidden";

const MAX_SYNC_ROUNDS = 4;

/**
 * Makes a session's card match the database: posts it the first time, edits it afterwards.
 *
 * Several requests can sync the same card at once (a quick /log then /rest), and Discord may apply
 * their edits in any order. So after every write this checks the session's `rev` again and goes round
 * once more if it moved: the last writer always ends up having written the latest state.
 */
export async function syncCard(deps: Deps, sessionId: number): Promise<SyncStatus> {
	try {
		for (let round = 0; round < MAX_SYNC_ROUNDS; round++) {
			const raw = deps.now();
			const record = await loadCardRecord(deps.db, sessionId);
			if (!record) return "failed";
			const { session } = record;
			const embed = renderCard(record, floorMin(raw));

			if (session.message_id !== null && session.channel_id !== null) {
				try {
					await deps.discord.editMessage(session.channel_id, session.message_id, { embeds: [embed] });
				} catch (error) {
					if (error instanceof DiscordApiError && error.code === DiscordErrorCode.UnknownMessage) {
						// Someone deleted the message by hand. Forget it and post a replacement on the next round.
						await forgetCardMessage(deps.db, sessionId, session.message_id);
						continue;
					}
					throw error;
				}
			} else {
				// A session deleted before its card was ever posted needs no card.
				if (session.deleted_at !== null) return "synced";
				if (!(await claimCard(deps.db, sessionId, raw))) return "pending";
				let posted;
				try {
					posted = await deps.discord.createMessage(deps.config.cardChannelId, { embeds: [embed] });
				} catch (error) {
					await releaseCardClaim(deps.db, sessionId);
					throw error;
				}
				await saveCardMessage(deps.db, sessionId, posted.channel_id, posted.id);
			}

			if ((await getRev(deps.db, sessionId)) === session.rev) return "synced";
		}
		// Still changing after several rounds; whoever is changing it is syncing too.
		return "pending";
	} catch (error) {
		console.error(`card sync failed for session ${sessionId}:`, error);
		const forbidden =
			error instanceof DiscordApiError &&
			(error.code === DiscordErrorCode.UnknownChannel ||
				error.code === DiscordErrorCode.MissingAccess ||
				error.code === DiscordErrorCode.MissingPermissions);
		return forbidden ? "forbidden" : "failed";
	}
}
