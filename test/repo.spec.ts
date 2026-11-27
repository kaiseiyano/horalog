import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
	claimCard,
	deleteSession,
	getSession,
	insertSession,
	listSessions,
	loadCardRecord,
	releaseCardClaim,
	saveCardMessage,
	summarize,
	toggleBreak,
	toggleLog,
	updateSession,
	upsertUser,
} from "../src/repo";
import { breaksOf, jst, sessionsOf, uid } from "./helpers";

const db = env.DB;

/** Adds a finished session and returns its id. Fails the test if it overlaps. */
async function finished(userId: string, start: string, end: string): Promise<number> {
	const result = await insertSession(db, { userId, actorId: userId, start: jst(start), end: jst(end), raw: jst(end) });
	if (!result.ok) throw new Error(`setup overlap with ${result.conflicts.join(", ")}`);
	return result.sessionId;
}

/** Adds a closed break directly, for arranging state that /break alone cannot build after the fact. */
async function addBreak(sessionId: number, start: string, end: string | null): Promise<void> {
	await db
		.prepare(`INSERT INTO breaks (session_id, started_at, ended_at) VALUES (?1, ?2, ?3)`)
		.bind(sessionId, jst(start), end === null ? null : jst(end))
		.run();
}

const at = (iso: string) => ({ now: jst(iso), raw: jst(iso) + 17 }); // a clock that is a few seconds into the minute

describe("toggleLog", () => {
	it("starts, ends, then starts a different session", async () => {
		const user = uid();
		const t1 = at("2026-11-25T09:00");
		const started = await toggleLog(db, user, t1.now, t1.raw);
		expect(started.action).toBe("started");

		const t2 = at("2026-11-25T18:00");
		expect(await toggleLog(db, user, t2.now, t2.raw)).toEqual({ action: "ended", sessionId: started.sessionId });

		const t3 = at("2026-11-26T09:00");
		const again = await toggleLog(db, user, t3.now, t3.raw);
		expect(again.action).toBe("started");
		expect(again.sessionId).not.toBe(started.sessionId);

		expect(await sessionsOf(user)).toMatchObject([
			{ id: started.sessionId, started_at: jst("2026-11-25T09:00"), ended_at: jst("2026-11-25T18:00") },
			{ id: again.sessionId, started_at: jst("2026-11-26T09:00"), ended_at: null },
		]);
	});

	it("ending a session also ends its live break, at the same minute", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"));

		expect(await toggleLog(db, user, jst("2026-11-25T12:20"), jst("2026-11-25T12:20"))).toEqual({ action: "ended", sessionId });
		expect(await breaksOf(sessionId)).toEqual([{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T12:20") }]);
		expect((await sessionsOf(user))[0].ended_at).toBe(jst("2026-11-25T12:20"));
	});

	it("never ends a session before it started or before its last break, even with a clock that is behind", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T09:05"), jst("2026-11-25T09:05"));

		await toggleLog(db, user, jst("2026-11-25T08:59"), jst("2026-11-25T08:59"));
		expect(await breaksOf(sessionId)).toEqual([{ started_at: jst("2026-11-25T09:05"), ended_at: jst("2026-11-25T09:05") }]);
		expect((await sessionsOf(user))[0].ended_at).toBe(jst("2026-11-25T09:05"));
	});

	it("a new session never starts before the previous one ended", async () => {
		const user = uid();
		await finished(user, "2026-11-25T09:00", "2026-11-25T12:00");
		const started = await toggleLog(db, user, jst("2026-11-25T11:59"), jst("2026-11-25T11:59"));
		expect((await getSession(db, started.sessionId))?.started_at).toBe(jst("2026-11-25T12:00"));
	});

	it("two simultaneous /log calls never leave two live sessions", async () => {
		for (let round = 0; round < 25; round++) {
			const user = uid();
			const now = jst("2026-11-25T09:00");
			const results = await Promise.all([toggleLog(db, user, now, now), toggleLog(db, user, now, now)]);
			const actions = results.map((r) => r.action).sort();
			const rows = await sessionsOf(user);

			expect(rows).toHaveLength(1);
			// Either the second call noticed the first (session stays live), or it ran after it and ended it.
			if (rows[0].ended_at === null) expect(actions).toEqual(["just_started", "started"]);
			else expect(actions).toEqual(["ended", "started"]);
		}
	});
});

describe("toggleBreak", () => {
	it("needs a live session", async () => {
		const user = uid();
		expect(await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"))).toEqual({ action: "no_session" });
		await finished(user, "2026-11-25T09:00", "2026-11-25T11:00");
		expect(await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"))).toEqual({ action: "no_session" });
	});

	it("starts and ends breaks, any number of times, and moves the session rev each time", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		const rev = async () => (await getSession(db, sessionId))!.rev;
		const rev0 = await rev();

		expect(await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"))).toEqual({
			action: "started",
			sessionId,
			startedAt: jst("2026-11-25T12:00"),
		});
		const rev1 = await rev();
		expect(rev1).toBeGreaterThan(rev0);

		expect(await toggleBreak(db, user, jst("2026-11-25T13:00"), jst("2026-11-25T13:00"))).toEqual({
			action: "ended",
			sessionId,
			startedAt: jst("2026-11-25T12:00"),
			endedAt: jst("2026-11-25T13:00"),
		});
		expect(await rev()).toBeGreaterThan(rev1);

		await toggleBreak(db, user, jst("2026-11-25T15:00"), jst("2026-11-25T15:00"));
		expect(await breaksOf(sessionId)).toEqual([
			{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T13:00") },
			{ started_at: jst("2026-11-25T15:00"), ended_at: null },
		]);
	});

	it("a break never starts before its session or before the previous break ended", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T08:58"), jst("2026-11-25T08:58"));
		await toggleBreak(db, user, jst("2026-11-25T09:30"), jst("2026-11-25T09:30"));
		await toggleBreak(db, user, jst("2026-11-25T09:20"), jst("2026-11-25T09:20"));
		expect(await breaksOf(sessionId)).toEqual([
			{ started_at: jst("2026-11-25T09:00"), ended_at: jst("2026-11-25T09:30") },
			{ started_at: jst("2026-11-25T09:30"), ended_at: null },
		]);
	});

	it("/log and /break at the same moment never leave an open break on a finished session", async () => {
		for (let round = 0; round < 25; round++) {
			const user = uid();
			const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
			const now = jst("2026-11-25T12:00");
			const [log, brk] = await Promise.all([toggleLog(db, user, now, now), toggleBreak(db, user, now, now)]);

			expect(log).toEqual({ action: "ended", sessionId });
			expect(["started", "no_session"]).toContain(brk.action);
			const [session] = await sessionsOf(user);
			for (const b of await breaksOf(sessionId)) {
				expect(b.ended_at).not.toBeNull();
				expect(b.started_at).toBeGreaterThanOrEqual(session.started_at);
				expect(b.ended_at!).toBeLessThanOrEqual(session.ended_at!);
			}
		}
	});
});

describe("insertSession", () => {
	it("allows sessions that touch, and names the sessions an overlap hits", async () => {
		const user = uid();
		const morning = await finished(user, "2026-11-25T09:00", "2026-11-25T12:00");
		const evening = await finished(user, "2026-11-25T18:00", "2026-11-25T20:00");
		await finished(user, "2026-11-25T12:00", "2026-11-25T13:00"); // starts where the morning ends
		await finished(user, "2026-11-25T17:00", "2026-11-25T18:00"); // ends where the evening starts

		const inside = await insertSession(db, {
			userId: user,
			actorId: user,
			start: jst("2026-11-25T10:00"),
			end: jst("2026-11-25T11:00"),
			raw: 0,
		});
		expect(inside).toEqual({ ok: false, conflicts: [morning] });

		const across = await insertSession(db, {
			userId: user,
			actorId: user,
			start: jst("2026-11-25T08:00"),
			end: jst("2026-11-25T21:00"),
			raw: 0,
		});
		expect(across.ok).toBe(false);
		expect(across.ok ? [] : across.conflicts).toContain(evening);
		expect(await sessionsOf(user)).toHaveLength(4);
	});

	it("treats a live session as running forever", async () => {
		const user = uid();
		const live = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));

		// Wholly before the live session, even touching its start: fine.
		const before = await insertSession(db, {
			userId: user,
			actorId: user,
			start: jst("2026-11-25T07:00"),
			end: jst("2026-11-25T08:00"),
			raw: 0,
		});
		expect(before.ok).toBe(true);
		const touching = await insertSession(db, {
			userId: user,
			actorId: user,
			start: jst("2026-11-25T08:00"),
			end: jst("2026-11-25T08:15"),
			raw: 0,
		});
		expect(touching.ok).toBe(true);

		for (const [start, end] of [
			["2026-11-25T08:30", "2026-11-25T09:30"], // contains the live start
			["2026-11-25T10:00", "2026-11-25T11:00"], // wholly after it
		]) {
			expect(await insertSession(db, { userId: user, actorId: user, start: jst(start), end: jst(end), raw: 0 })).toEqual({
				ok: false,
				conflicts: [live.sessionId],
			});
		}
	});

	it("ignores other people and deleted sessions", async () => {
		const user = uid();
		const other = uid();
		await finished(other, "2026-11-25T09:00", "2026-11-25T12:00");
		const mine = await finished(user, "2026-11-25T09:00", "2026-11-25T12:00");
		await deleteSession(db, { id: mine, actorId: user, now: jst("2026-11-25T13:00"), raw: jst("2026-11-25T13:00") });
		await finished(user, "2026-11-25T10:00", "2026-11-25T11:00");
	});

	it("records who created it", async () => {
		const user = uid();
		const admin = uid();
		const result = await insertSession(db, {
			userId: user,
			actorId: admin,
			start: jst("2026-11-25T09:00"),
			end: jst("2026-11-25T10:00"),
			raw: 123,
		});
		const row = await db
			.prepare(`SELECT user_id, created_by, updated_by, created_at FROM sessions WHERE id = ?1`)
			.bind(result.ok ? result.sessionId : 0)
			.first();
		expect(row).toEqual({ user_id: user, created_by: admin, updated_by: admin, created_at: 123 });
	});
});

describe("updateSession", () => {
	const update = async (id: number, start: string, end: string | null, actorId = "editor") => {
		const session = await getSession(db, id);
		return updateSession(db, { id, expectedRev: session!.rev, start: jst(start), end: end === null ? null : jst(end), actorId, raw: 999 });
	};

	it("moves both ends and records the editor", async () => {
		const user = uid();
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		expect(await update(id, "2026-11-25T08:30", "2026-11-25T18:30")).toEqual({ status: "ok", removedBreaks: 0, shortenedBreaks: 0 });
		expect(await getSession(db, id)).toMatchObject({ started_at: jst("2026-11-25T08:30"), ended_at: jst("2026-11-25T18:30"), rev: 1 });
		expect(await db.prepare(`SELECT updated_by FROM sessions WHERE id = ?1`).bind(id).first("updated_by")).toBe("editor");
	});

	it("refuses to overlap a neighbour but not itself", async () => {
		const user = uid();
		const first = await finished(user, "2026-11-25T09:00", "2026-11-25T12:00");
		const second = await finished(user, "2026-11-25T13:00", "2026-11-25T18:00");

		expect(await update(second, "2026-11-25T11:00", "2026-11-25T18:00")).toEqual({ status: "overlap", conflicts: [first] });
		expect(await getSession(db, second)).toMatchObject({ started_at: jst("2026-11-25T13:00"), rev: 0 });

		expect(await update(second, "2026-11-25T12:00", "2026-11-25T17:00")).toMatchObject({ status: "ok" });
	});

	it("reports a stale rev and a missing session without writing", async () => {
		const user = uid();
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		const stale = await updateSession(db, {
			id,
			expectedRev: 7,
			start: jst("2026-11-25T08:00"),
			end: jst("2026-11-25T18:00"),
			actorId: user,
			raw: 0,
		});
		expect(stale).toEqual({ status: "stale" });
		expect((await getSession(db, id))?.started_at).toBe(jst("2026-11-25T09:00"));

		const missing = await updateSession(db, { id: 2_000_000_000, expectedRev: 0, start: 0, end: 60, actorId: user, raw: 0 });
		expect(missing).toEqual({ status: "not_found" });
	});

	it("fits breaks into the new range: removes those outside, clips the rest", async () => {
		const user = uid();
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		await addBreak(id, "2026-11-25T10:00", "2026-11-25T10:30"); // wholly before the new start
		await addBreak(id, "2026-11-25T12:00", "2026-11-25T13:00"); // straddles the new start
		await addBreak(id, "2026-11-25T14:00", "2026-11-25T14:15"); // untouched
		await addBreak(id, "2026-11-25T16:45", "2026-11-25T17:15"); // straddles the new end
		await addBreak(id, "2026-11-25T17:00", "2026-11-25T17:30"); // starts at the new end

		expect(await update(id, "2026-11-25T12:30", "2026-11-25T17:00")).toEqual({ status: "ok", removedBreaks: 2, shortenedBreaks: 2 });
		expect(await breaksOf(id)).toEqual([
			{ started_at: jst("2026-11-25T12:30"), ended_at: jst("2026-11-25T13:00") },
			{ started_at: jst("2026-11-25T14:00"), ended_at: jst("2026-11-25T14:15") },
			{ started_at: jst("2026-11-25T16:45"), ended_at: jst("2026-11-25T17:00") },
		]);
	});

	it("leaves breaks alone when the update is refused", async () => {
		const user = uid();
		await finished(user, "2026-11-25T06:00", "2026-11-25T08:00");
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		await addBreak(id, "2026-11-25T12:00", "2026-11-25T13:00");

		expect((await update(id, "2026-11-25T07:00", "2026-11-25T12:30")).status).toBe("overlap");
		expect(await breaksOf(id)).toEqual([{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T13:00") }]);
	});

	it("setting an end on a live session finishes it and closes its open break there", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"));

		expect(await update(sessionId, "2026-11-25T09:00", "2026-11-25T12:45")).toEqual({ status: "ok", removedBreaks: 0, shortenedBreaks: 1 });
		expect(await breaksOf(sessionId)).toEqual([{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T12:45") }]);
		// The live slot is free again.
		expect((await toggleLog(db, user, jst("2026-11-25T13:00"), jst("2026-11-25T13:00"))).action).toBe("started");
	});

	it("an end at or before an open break removes that break", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"));
		expect(await update(sessionId, "2026-11-25T09:00", "2026-11-25T12:00")).toEqual({ status: "ok", removedBreaks: 1, shortenedBreaks: 0 });
		expect(await breaksOf(sessionId)).toEqual([]);
	});

	it("moving the start of a live session past the start of its open break keeps the break open", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T10:00"), jst("2026-11-25T10:00"));

		expect(await update(sessionId, "2026-11-25T10:30", null)).toEqual({ status: "ok", removedBreaks: 0, shortenedBreaks: 1 });
		expect(await breaksOf(sessionId)).toEqual([{ started_at: jst("2026-11-25T10:30"), ended_at: null }]);
		expect((await getSession(db, sessionId))?.ended_at).toBeNull();
	});

	it("a live session cannot be moved to start before an earlier session ended", async () => {
		const user = uid();
		const earlier = await finished(user, "2026-11-25T06:00", "2026-11-25T08:00");
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		expect(await update(sessionId, "2026-11-25T07:30", null)).toEqual({ status: "overlap", conflicts: [earlier] });
		expect(await update(sessionId, "2026-11-25T08:00", null)).toMatchObject({ status: "ok" });
	});
});

describe("deleteSession", () => {
	it("hides the session, frees its time range, and cannot be repeated", async () => {
		const user = uid();
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		const deleted = await deleteSession(db, { id, actorId: "admin", now: jst("2026-11-26T09:00"), raw: jst("2026-11-26T09:00") + 5 });
		expect(deleted).toMatchObject({ id, user_id: user, ended_at: jst("2026-11-25T18:00"), deleted_at: jst("2026-11-26T09:00") + 5 });

		expect(await getSession(db, id)).toBeNull();
		expect(await deleteSession(db, { id, actorId: "admin", now: 0, raw: 0 })).toBeNull();
		await finished(user, "2026-11-25T10:00", "2026-11-25T11:00");
	});

	it("ends a live session and its open break first, so the next /log starts fresh", async () => {
		const user = uid();
		const { sessionId } = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, user, jst("2026-11-25T12:00"), jst("2026-11-25T12:00"));

		const deleted = await deleteSession(db, { id: sessionId, actorId: user, now: jst("2026-11-25T12:30"), raw: jst("2026-11-25T12:30") });
		expect(deleted?.ended_at).toBe(jst("2026-11-25T12:30"));
		expect(await breaksOf(sessionId)).toEqual([{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T12:30") }]);

		const next = await toggleLog(db, user, jst("2026-11-25T13:00"), jst("2026-11-25T13:00"));
		expect(next.action).toBe("started");
		expect(next.sessionId).not.toBe(sessionId);
	});
});

describe("loadCardRecord", () => {
	it("returns the session, its owner name and its breaks oldest first", async () => {
		const user = uid();
		await upsertUser(db, user, "John Doe", 1);
		await upsertUser(db, user, "John", 2); // a rename replaces the name
		const id = await finished(user, "2026-11-25T09:00", "2026-11-25T18:00");
		await addBreak(id, "2026-11-25T15:00", "2026-11-25T15:10");
		await addBreak(id, "2026-11-25T12:00", "2026-11-25T13:00");

		const record = await loadCardRecord(db, id);
		expect(record?.name).toBe("John");
		expect(record?.session).toMatchObject({ id, user_id: user, message_id: null, deleted_at: null });
		expect(record?.breaks).toEqual([
			{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T13:00") },
			{ started_at: jst("2026-11-25T15:00"), ended_at: jst("2026-11-25T15:10") },
		]);
		expect(await loadCardRecord(db, 2_000_000_000)).toBeNull();
	});

	it("month total runs from the first of the JST month through this session, finished sessions only", async () => {
		const user = uid();
		const other = uid();
		await finished(user, "2026-10-31T20:00", "2026-10-31T23:00"); // previous month
		const first = await finished(user, "2026-11-01T00:00", "2026-11-01T02:00"); // 2h, still Oct 31 in UTC
		const second = await finished(user, "2026-11-10T09:00", "2026-11-10T12:00"); // 3h with a 30 min break
		await addBreak(second, "2026-11-10T10:00", "2026-11-10T10:30");
		const removed = await finished(user, "2026-11-12T09:00", "2026-11-12T19:00");
		await deleteSession(db, { id: removed, actorId: user, now: 0, raw: 1 });
		const third = await finished(user, "2026-11-20T09:00", "2026-11-20T10:00"); // 1h
		await finished(other, "2026-11-05T09:00", "2026-11-05T17:00");
		const live = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));

		const hours = async (id: number) => (await loadCardRecord(db, id))!.monthSeconds / 3600;
		expect(await hours(first)).toBe(2);
		expect(await hours(second)).toBe(4.5);
		expect(await hours(third)).toBe(5.5);
		expect(await hours(live.sessionId)).toBe(5.5); // a live session is not counted yet
		expect(await hours(removed)).toBe(4.5); // a deleted session does not count itself
	});
});

describe("card claim", () => {
	it("is granted once, again after release or expiry, and never once the card exists", async () => {
		const id = await finished(uid(), "2026-11-25T09:00", "2026-11-25T18:00");
		expect(await claimCard(db, id, 1000)).toBe(true);
		expect(await claimCard(db, id, 1001)).toBe(false);
		expect(await claimCard(db, id, 1060)).toBe(true); // the first claim expired

		await releaseCardClaim(db, id);
		expect(await claimCard(db, id, 1061)).toBe(true);

		await saveCardMessage(db, id, "channel", "message");
		await releaseCardClaim(db, id); // no effect once posted
		expect(await claimCard(db, id, 5000)).toBe(false);
	});
});

describe("summarize and listSessions", () => {
	it("totals finished sessions per user and reports a live one separately", async () => {
		const [a, b, c] = [uid(), uid(), uid()];
		const first = await finished(a, "2026-11-02T09:00", "2026-11-02T18:00"); // 8h after a 1h break
		await addBreak(first, "2026-11-02T12:00", "2026-11-02T13:00");
		await finished(a, "2026-11-03T09:00", "2026-11-03T10:30"); // 1.5h
		await finished(a, "2026-12-01T00:00", "2026-12-01T01:00"); // next month: out of range
		await finished(a, "2026-10-31T23:00", "2026-11-01T02:00"); // started in October: out of range
		const gone = await finished(a, "2026-11-04T09:00", "2026-11-04T19:00");
		await deleteSession(db, { id: gone, actorId: a, now: 0, raw: 1 });

		await finished(b, "2026-11-01T00:00", "2026-11-01T01:00"); // starts exactly at the range start
		await toggleLog(db, b, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));
		await toggleBreak(db, b, jst("2026-11-25T10:00"), jst("2026-11-25T10:00")); // still resting at "now"

		const totals = await summarize(db, {
			userIds: [b, a, c],
			from: jst("2026-11-01T00:00"),
			to: jst("2026-12-01T00:00"),
			now: jst("2026-11-25T10:20"),
		});
		expect([...totals.keys()]).toEqual([b, a, c]); // the order asked for
		expect(totals.get(a)).toEqual({ sessions: 2, workSeconds: 9.5 * 3600, liveSeconds: null });
		expect(totals.get(b)).toEqual({ sessions: 1, workSeconds: 3600, liveSeconds: 3600 }); // 80 min elapsed, 20 of them resting
		expect(totals.get(c)).toEqual({ sessions: 0, workSeconds: 0, liveSeconds: null });
	});

	it("lists the newest sessions first, cut at the limit, with totals over the whole range", async () => {
		const user = uid();
		const ids = [];
		for (const day of ["02", "03", "04"]) ids.push(await finished(user, `2026-11-${day}T09:00`, `2026-11-${day}T11:00`));
		await addBreak(ids[2], "2026-11-04T10:00", "2026-11-04T10:30");
		const live = await toggleLog(db, user, jst("2026-11-25T09:00"), jst("2026-11-25T09:00"));

		const query = { userIds: [user], from: jst("2026-11-01T00:00"), to: jst("2026-12-01T00:00"), now: jst("2026-11-25T09:45") };
		const all = await listSessions(db, query, 100);
		expect(all.rows.map((row) => [row.id, row.work_seconds])).toEqual([
			[live.sessionId, 45 * 60],
			[ids[2], 90 * 60],
			[ids[1], 120 * 60],
			[ids[0], 120 * 60],
		]);
		expect(all.rows[0].ended_at).toBeNull();

		const cut = await listSessions(db, query, 2);
		expect(cut.rows.map((row) => row.id)).toEqual([live.sessionId, ids[2]]);
		expect(cut.totals.get(user)).toEqual({ sessions: 3, workSeconds: 5.5 * 3600, liveSeconds: 45 * 60 });
	});
});
