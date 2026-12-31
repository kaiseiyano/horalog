import { monthRange } from "./time";

/**
 * All SQL lives here.
 *
 * Invariants the statements below keep, whatever order concurrent requests arrive in:
 * - a user has at most one live session, and a session at most one live break;
 * - every break lies inside its session, and a finished session has no live break;
 * - a user's sessions never overlap.
 *
 * State changes are single conditional statements whose RETURNING rows say what happened,
 * so there is no "read, decide, write" window for another request to slip into.
 * Timestamps are unix seconds floored to the minute (`now`); `raw` is the unfloored clock, for bookkeeping columns.
 */

/** SQLite's largest integer: "no end yet" when comparing intervals. Kept in SQL text because JS numbers cannot hold it. */
const FOREVER = "9223372036854775807";
/** Selects sessions that are running. Use on the `sessions` table without an alias. */
const LIVE = "ended_at IS NULL AND deleted_at IS NULL";

export interface SessionRow {
	id: number;
	user_id: string;
	started_at: number;
	ended_at: number | null;
	channel_id: string | null;
	message_id: string | null;
	rev: number;
	deleted_at: number | null;
}

export interface BreakRow {
	started_at: number;
	ended_at: number | null;
}

const SESSION_COLUMNS = "id, user_id, started_at, ended_at, channel_id, message_id, rev, deleted_at";

// ---- users ----

/** Remembers the latest display name of a user. Writes only when the name actually changed. */
export async function upsertUser(db: D1Database, userId: string, name: string, raw: number): Promise<void> {
	await db
		.prepare(
			`INSERT INTO users (user_id, name, updated_at) VALUES (?1, ?2, ?3)
			 ON CONFLICT (user_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
			 WHERE users.name <> excluded.name`,
		)
		.bind(userId, name, raw)
		.run();
}

/** Latest known display names. Users who have never been seen are missing from the result. */
export async function getNames(db: D1Database, userIds: string[]): Promise<Map<string, string>> {
	const result = await db
		.prepare(`SELECT user_id, name FROM users WHERE user_id IN (${userIds.map((_, i) => `?${i + 1}`).join(", ")})`)
		.bind(...userIds)
		.all<{ user_id: string; name: string }>();
	return new Map(result.results.map((row) => [row.user_id, row.name]));
}

// ---- /log ----

export type LogResult =
	| { action: "started"; sessionId: number }
	| { action: "ended"; sessionId: number }
	/** Another request started a session for this user at the same moment; nothing was changed. */
	| { action: "just_started"; sessionId: number };

/** Ends the user's live session (and its live break), or starts a new session when there is none. */
export async function toggleLog(db: D1Database, userId: string, now: number, raw: number): Promise<LogResult> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const [, closed] = await db.batch<{ id: number }>([
			db
				.prepare(
					`UPDATE breaks SET ended_at = MAX(?2, started_at)
					 WHERE ended_at IS NULL AND session_id IN (SELECT id FROM sessions WHERE user_id = ?1 AND ${LIVE})`,
				)
				.bind(userId, now),
			// The end never precedes the start or the last break, even if another isolate's clock ran slightly ahead.
			db
				.prepare(
					`UPDATE sessions
					 SET ended_at = MAX(?2, started_at, COALESCE((SELECT MAX(b.ended_at) FROM breaks b WHERE b.session_id = sessions.id), 0)),
					     rev = rev + 1, updated_at = ?3, updated_by = ?1
					 WHERE user_id = ?1 AND ${LIVE}
					 RETURNING id`,
				)
				.bind(userId, now, raw),
		]);
		const ended = closed.results[0];
		if (ended) return { action: "ended", sessionId: ended.id };

		// Starts at `now`, or right after the user's latest session if that somehow ended later.
		const started = await db
			.prepare(
				`INSERT INTO sessions (user_id, started_at, created_by, updated_by, created_at, updated_at)
				 SELECT ?1, MAX(?2, COALESCE((SELECT MAX(ended_at) FROM sessions WHERE user_id = ?1 AND deleted_at IS NULL), 0)), ?1, ?1, ?3, ?3
				 WHERE NOT EXISTS (SELECT 1 FROM sessions WHERE user_id = ?1 AND ${LIVE})
				 RETURNING id`,
			)
			.bind(userId, now, raw)
			.first<{ id: number }>();
		if (started) return { action: "started", sessionId: started.id };

		// A concurrent /log started a session between our two statements.
		const live = await findLiveSession(db, userId);
		if (live) return { action: "just_started", sessionId: live.id };
		// ...and it is already gone again. Start over once.
	}
	throw new Error(`toggleLog could not settle for user ${userId}`);
}

export async function findLiveSession(db: D1Database, userId: string): Promise<SessionRow | null> {
	return db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE user_id = ?1 AND ${LIVE}`).bind(userId).first<SessionRow>();
}

// ---- /break ----

export type BreakResult =
	| { action: "started"; sessionId: number; startedAt: number }
	| { action: "ended"; sessionId: number; startedAt: number; endedAt: number }
	| { action: "no_session" }
	/** Another request started a break at the same moment; nothing was changed. */
	| { action: "just_started"; sessionId: number };

/** Ends the live break of the user's live session, or starts one. */
export async function toggleBreak(db: D1Database, userId: string, now: number, raw: number): Promise<BreakResult> {
	// The card must be re-rendered after either outcome, so the session's rev moves in the same transaction.
	const bumpRev = db
		.prepare(`UPDATE sessions SET rev = rev + 1, updated_at = ?2, updated_by = ?1 WHERE user_id = ?1 AND ${LIVE}`)
		.bind(userId, raw);

	const [closed] = await db.batch<{ session_id: number; started_at: number; ended_at: number }>([
		db
			.prepare(
				`UPDATE breaks SET ended_at = MAX(?2, started_at)
				 WHERE ended_at IS NULL AND session_id = (SELECT id FROM sessions WHERE user_id = ?1 AND ${LIVE})
				 RETURNING session_id, started_at, ended_at`,
			)
			.bind(userId, now),
		bumpRev,
	]);
	const ended = closed.results[0];
	if (ended) return { action: "ended", sessionId: ended.session_id, startedAt: ended.started_at, endedAt: ended.ended_at };

	// Inserted only if the user has a live session with no live break. Never starts before the session or the previous break ended.
	const [opened] = await db.batch<{ session_id: number; started_at: number }>([
		db
			.prepare(
				`INSERT INTO breaks (session_id, started_at)
				 SELECT s.id, MAX(?2, s.started_at, COALESCE((SELECT MAX(b.ended_at) FROM breaks b WHERE b.session_id = s.id), 0))
				 FROM sessions s
				 WHERE s.user_id = ?1 AND s.ended_at IS NULL AND s.deleted_at IS NULL
				   AND NOT EXISTS (SELECT 1 FROM breaks b WHERE b.session_id = s.id AND b.ended_at IS NULL)
				 RETURNING session_id, started_at`,
			)
			.bind(userId, now),
		bumpRev,
	]);
	const started = opened.results[0];
	if (started) return { action: "started", sessionId: started.session_id, startedAt: started.started_at };

	const live = await findLiveSession(db, userId);
	return live ? { action: "just_started", sessionId: live.id } : { action: "no_session" };
}

// ---- /insert, /update, /delete ----

/** Non-deleted sessions of `user` (other than `exceptId`) that intersect [start, end). A live session never ends. */
const overlapping = (userExpr: string, startExpr: string, endExpr: string, exceptIdExpr?: string) =>
	`SELECT o.id FROM sessions o
	 WHERE o.user_id = ${userExpr} AND o.deleted_at IS NULL
	   ${exceptIdExpr ? `AND o.id <> ${exceptIdExpr}` : ""}
	   AND o.started_at < COALESCE(${endExpr}, ${FOREVER})
	   AND COALESCE(o.ended_at, ${FOREVER}) > ${startExpr}`;

export type InsertResult = { ok: true; sessionId: number } | { ok: false; conflicts: number[] };

/** Adds a finished session, unless it would overlap another session of the same user. */
export async function insertSession(
	db: D1Database,
	input: { userId: string; actorId: string; start: number; end: number; raw: number },
): Promise<InsertResult> {
	const inserted = await db
		.prepare(
			`INSERT INTO sessions (user_id, started_at, ended_at, created_by, updated_by, created_at, updated_at)
			 SELECT ?1, ?2, ?3, ?4, ?4, ?5, ?5
			 WHERE NOT EXISTS (${overlapping("?1", "?2", "?3")})
			 RETURNING id`,
		)
		.bind(input.userId, input.start, input.end, input.actorId, input.raw)
		.first<{ id: number }>();
	if (inserted) return { ok: true, sessionId: inserted.id };

	const conflicts = await db
		.prepare(`${overlapping("?1", "?2", "?3")} ORDER BY o.started_at LIMIT 5`)
		.bind(input.userId, input.start, input.end)
		.all<{ id: number }>();
	return { ok: false, conflicts: conflicts.results.map((row) => row.id) };
}

/** A session that has not been deleted, or null. */
export async function getSession(db: D1Database, id: number): Promise<SessionRow | null> {
	return db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?1 AND deleted_at IS NULL`).bind(id).first<SessionRow>();
}

export type UpdateResult =
	| { status: "ok"; removedBreaks: number; shortenedBreaks: number }
	| { status: "overlap"; conflicts: number[] }
	/** The session changed after it was read (its rev moved). Read it again and retry. */
	| { status: "stale" }
	| { status: "not_found" };

/**
 * Sets a session's start and end (`end` null keeps it live), then fits its breaks into the new range:
 * breaks wholly outside are removed and the rest are clipped. One transaction.
 */
export async function updateSession(
	db: D1Database,
	input: { id: number; expectedRev: number; start: number; end: number | null; actorId: string; raw: number },
): Promise<UpdateResult> {
	// The two break statements only look at the session's range as it is when they run.
	// If the first statement did not apply they change nothing, because breaks already fit the old range.
	const insideSession = `SELECT 1 FROM sessions s WHERE s.id = breaks.session_id`;
	const [updated, removed, shortened] = await db.batch<{ id: number }>([
		db
			.prepare(
				`UPDATE sessions SET started_at = ?2, ended_at = ?3, rev = rev + 1, updated_at = ?5, updated_by = ?6
				 WHERE id = ?1 AND deleted_at IS NULL AND rev = ?4
				   AND NOT EXISTS (${overlapping("sessions.user_id", "?2", "?3", "sessions.id")})
				 RETURNING id`,
			)
			.bind(input.id, input.start, input.end, input.expectedRev, input.raw, input.actorId),
		db
			.prepare(
				`DELETE FROM breaks
				 WHERE session_id = ?1 AND EXISTS (${insideSession}
				   AND (COALESCE(breaks.ended_at, ${FOREVER}) <= s.started_at
				        OR (s.ended_at IS NOT NULL AND breaks.started_at >= s.ended_at)))
				 RETURNING id`,
			)
			.bind(input.id),
		db
			.prepare(
				`UPDATE breaks SET
				   started_at = MAX(started_at, (SELECT started_at FROM sessions WHERE id = breaks.session_id)),
				   ended_at = CASE
				     WHEN (SELECT ended_at FROM sessions WHERE id = breaks.session_id) IS NULL THEN ended_at
				     ELSE MIN(COALESCE(ended_at, ${FOREVER}), (SELECT ended_at FROM sessions WHERE id = breaks.session_id))
				   END
				 WHERE session_id = ?1 AND EXISTS (${insideSession}
				   AND (breaks.started_at < s.started_at
				        OR (s.ended_at IS NOT NULL AND COALESCE(breaks.ended_at, ${FOREVER}) > s.ended_at)))
				 RETURNING id`,
			)
			.bind(input.id),
	]);
	if (updated.results.length > 0) {
		return { status: "ok", removedBreaks: removed.results.length, shortenedBreaks: shortened.results.length };
	}

	// Nothing was written. Work out why.
	const current = await getSession(db, input.id);
	if (!current) return { status: "not_found" };
	if (current.rev !== input.expectedRev) return { status: "stale" };
	const conflicts = await db
		.prepare(`${overlapping("?1", "?2", "?3", "?4")} ORDER BY o.started_at LIMIT 5`)
		.bind(current.user_id, input.start, input.end, input.id)
		.all<{ id: number }>();
	return conflicts.results.length > 0 ? { status: "overlap", conflicts: conflicts.results.map((row) => row.id) } : { status: "stale" };
}

/** Soft-deletes a session, ending it (and its live break) first if it was live. Returns the row as deleted, or null. */
export async function deleteSession(
	db: D1Database,
	input: { id: number; actorId: string; now: number; raw: number },
): Promise<SessionRow | null> {
	const [, deleted] = await db.batch<SessionRow>([
		db
			.prepare(
				`UPDATE breaks SET ended_at = MAX(?2, started_at)
				 WHERE ended_at IS NULL AND session_id = (SELECT id FROM sessions WHERE id = ?1 AND deleted_at IS NULL)`,
			)
			.bind(input.id, input.now),
		db
			.prepare(
				`UPDATE sessions
				 SET ended_at = COALESCE(ended_at, MAX(?2, started_at, COALESCE((SELECT MAX(b.ended_at) FROM breaks b WHERE b.session_id = sessions.id), 0))),
				     deleted_at = ?3, rev = rev + 1, updated_at = ?3, updated_by = ?4
				 WHERE id = ?1 AND deleted_at IS NULL
				 RETURNING ${SESSION_COLUMNS}`,
			)
			.bind(input.id, input.now, input.raw, input.actorId),
	]);
	return deleted.results[0] ?? null;
}

// ---- the card ----

export interface CardRecord {
	session: SessionRow;
	/** Display name of the session's owner, if we have ever seen them. */
	name: string | null;
	/** Oldest first. */
	breaks: BreakRow[];
	/**
	 * The owner's worked seconds in the session's JST month, counting finished sessions
	 * from the start of the month up to and including this one.
	 */
	monthSeconds: number;
}

/** Everything needed to draw a session's card. Deleted sessions are included: their cards are redrawn as deleted. */
export async function loadCardRecord(db: D1Database, sessionId: number): Promise<CardRecord | null> {
	const [sessions, breaks] = await db.batch<SessionRow & { name: string | null } & BreakRow>([
		db
			.prepare(
				`SELECT s.id, s.user_id, s.started_at, s.ended_at, s.channel_id, s.message_id, s.rev, s.deleted_at, u.name
				 FROM sessions s LEFT JOIN users u ON u.user_id = s.user_id
				 WHERE s.id = ?1`,
			)
			.bind(sessionId),
		db.prepare(`SELECT started_at, ended_at FROM breaks WHERE session_id = ?1 ORDER BY started_at, id`).bind(sessionId),
	]);
	const row = sessions.results[0];
	if (!row) return null;
	const { name, ...session } = row;

	const month = monthRange(session.started_at);
	const total = await db
		.prepare(
			`SELECT COALESCE(SUM(o.ended_at - o.started_at
			          - COALESCE((SELECT SUM(b.ended_at - b.started_at) FROM breaks b WHERE b.session_id = o.id), 0)), 0) AS seconds
			 FROM sessions o
			 WHERE o.user_id = ?1 AND o.deleted_at IS NULL AND o.ended_at IS NOT NULL
			   AND o.started_at >= ?2 AND o.started_at < ?3
			   AND (o.started_at < ?4 OR (o.started_at = ?4 AND o.id <= ?5))`,
		)
		.bind(session.user_id, month.from, month.to, session.started_at, session.id)
		.first<{ seconds: number }>();

	return {
		session,
		name,
		breaks: breaks.results.map((b) => ({ started_at: b.started_at, ended_at: b.ended_at })),
		monthSeconds: total?.seconds ?? 0,
	};
}

export async function getRev(db: D1Database, sessionId: number): Promise<number | null> {
	const row = await db.prepare(`SELECT rev FROM sessions WHERE id = ?1`).bind(sessionId).first<{ rev: number }>();
	return row?.rev ?? null;
}

/** How long a claim on posting a session's first card is honoured before another request may take over. */
const CARD_CLAIM_SECONDS = 60;

/** Takes the right to post the session's card. False when it is already posted or another request is posting it. */
export async function claimCard(db: D1Database, sessionId: number, raw: number): Promise<boolean> {
	const claimed = await db
		.prepare(
			`UPDATE sessions SET card_claimed_at = ?2
			 WHERE id = ?1 AND message_id IS NULL AND (card_claimed_at IS NULL OR card_claimed_at <= ?2 - ${CARD_CLAIM_SECONDS})
			 RETURNING id`,
		)
		.bind(sessionId, raw)
		.first<{ id: number }>();
	return claimed !== null;
}

/** Gives a claim back after a failed post, so the next attempt does not have to wait for it to expire. */
export async function releaseCardClaim(db: D1Database, sessionId: number): Promise<void> {
	await db.prepare(`UPDATE sessions SET card_claimed_at = NULL WHERE id = ?1 AND message_id IS NULL`).bind(sessionId).run();
}

export async function saveCardMessage(db: D1Database, sessionId: number, channelId: string, messageId: string): Promise<void> {
	await db.prepare(`UPDATE sessions SET channel_id = ?2, message_id = ?3 WHERE id = ?1`).bind(sessionId, channelId, messageId).run();
}

/** Forgets a card whose message no longer exists, so a replacement can be posted. */
export async function forgetCardMessage(db: D1Database, sessionId: number, messageId: string): Promise<void> {
	await db
		.prepare(`UPDATE sessions SET channel_id = NULL, message_id = NULL, card_claimed_at = NULL WHERE id = ?1 AND message_id = ?2`)
		.bind(sessionId, messageId)
		.run();
}

// ---- /summary and /list ----

export interface Totals {
	/** Finished sessions that started in the range. */
	sessions: number;
	/** Seconds worked in those finished sessions, breaks excluded. */
	workSeconds: number;
	/** Seconds worked so far in a live session that started in the range, or null when there is none. */
	liveSeconds: number | null;
}

export interface ListRow {
	id: number;
	user_id: string;
	started_at: number;
	ended_at: number | null;
	/** Worked seconds, breaks excluded; up to now for a live session. */
	work_seconds: number;
}

export interface ReportQuery {
	userIds: string[];
	/** Sessions are matched on their start: from <= started_at < to. */
	from: number;
	to: number;
	now: number;
}

/** Sessions in the range for the given users, with rest already summed. An open break counts up to now. Binds ?1 now, ?2 from, ?3 to, ?4.. users. */
const sessionsInRange = (userCount: number) =>
	`SELECT s.id, s.user_id, s.started_at, s.ended_at,
	        COALESCE((SELECT SUM(COALESCE(b.ended_at, MAX(?1, b.started_at)) - b.started_at) FROM breaks b WHERE b.session_id = s.id), 0) AS rest
	 FROM sessions s
	 WHERE s.deleted_at IS NULL AND s.started_at >= ?2 AND s.started_at < ?3
	   AND s.user_id IN (${Array.from({ length: userCount }, (_, i) => `?${i + 4}`).join(", ")})`;

function totalsStatement(db: D1Database, q: ReportQuery): D1PreparedStatement {
	return db
		.prepare(
			`SELECT user_id,
			        SUM(ended_at IS NOT NULL) AS sessions,
			        SUM(CASE WHEN ended_at IS NOT NULL THEN ended_at - started_at - rest ELSE 0 END) AS work_seconds,
			        SUM(ended_at IS NULL) AS live_sessions,
			        SUM(CASE WHEN ended_at IS NULL THEN MAX(?1, started_at) - started_at - rest ELSE 0 END) AS live_seconds
			 FROM (${sessionsInRange(q.userIds.length)})
			 GROUP BY user_id`,
		)
		.bind(q.now, q.from, q.to, ...q.userIds);
}

interface TotalsRow {
	user_id: string;
	sessions: number;
	work_seconds: number;
	live_sessions: number;
	live_seconds: number;
}

/** Totals per requested user, in the order requested. Users without sessions get zeros. */
function toTotals(userIds: string[], rows: TotalsRow[]): Map<string, Totals> {
	const byUser = new Map(rows.map((row) => [row.user_id, row]));
	return new Map(
		userIds.map((userId) => {
			const row = byUser.get(userId);
			return [
				userId,
				{
					sessions: row?.sessions ?? 0,
					workSeconds: Math.max(0, row?.work_seconds ?? 0),
					liveSeconds: row && row.live_sessions > 0 ? Math.max(0, row.live_seconds) : null,
				},
			];
		}),
	);
}

export async function summarize(db: D1Database, q: ReportQuery): Promise<Map<string, Totals>> {
	const result = await totalsStatement(db, q).all<TotalsRow>();
	return toTotals(q.userIds, result.results);
}

/** The newest `limit` sessions in the range (newest first), plus totals over the whole range. */
export async function listSessions(
	db: D1Database,
	q: ReportQuery,
	limit: number,
): Promise<{ rows: ListRow[]; totals: Map<string, Totals> }> {
	const [totals, rows] = await db.batch<TotalsRow & ListRow>([
		totalsStatement(db, q),
		db
			.prepare(
				`SELECT id, user_id, started_at, ended_at, MAX(0, COALESCE(ended_at, MAX(?1, started_at)) - started_at - rest) AS work_seconds
				 FROM (${sessionsInRange(q.userIds.length)})
				 ORDER BY started_at DESC, id DESC
				 LIMIT ${Math.floor(limit)}`,
			)
			.bind(q.now, q.from, q.to, ...q.userIds),
	]);
	return { rows: rows.results, totals: toTotals(q.userIds, totals.results) };
}
