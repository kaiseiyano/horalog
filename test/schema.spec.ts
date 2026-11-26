import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

// These pin down the SQLite features the repository layer relies on, on the same engine D1 runs.

const uid = () => crypto.randomUUID();

const insertSession = (userId: string, startedAt: number, endedAt: number | null) =>
	env.DB.prepare(
		`INSERT INTO sessions (user_id, started_at, ended_at, created_by, updated_by, created_at, updated_at)
		 VALUES (?1, ?2, ?3, ?1, ?1, ?2, ?2) RETURNING id`,
	).bind(userId, startedAt, endedAt);

describe('schema', () => {
	it('returns rows from INSERT ... RETURNING and UPDATE ... RETURNING', async () => {
		const user = uid();
		const inserted = await insertSession(user, 600, null).first<{ id: number }>();
		expect(inserted?.id).toBeTypeOf('number');

		const updated = await env.DB.prepare(`UPDATE sessions SET ended_at = ?2 WHERE user_id = ?1 AND ended_at IS NULL RETURNING id, ended_at`)
			.bind(user, 1200)
			.all<{ id: number; ended_at: number }>();
		expect(updated.results).toEqual([{ id: inserted!.id, ended_at: 1200 }]);
	});

	it('rejects a wrong column type because the tables are STRICT', async () => {
		await expect(insertSession(uid(), 'not-a-number' as unknown as number, null).run()).rejects.toThrow();
	});

	it('allows only one live session per user, and frees the slot when it ends or is deleted', async () => {
		const user = uid();
		await insertSession(user, 600, null).run();
		await expect(insertSession(user, 660, null).run()).rejects.toThrow(/UNIQUE constraint failed/);

		await env.DB.prepare(`UPDATE sessions SET ended_at = 720 WHERE user_id = ?1 AND ended_at IS NULL`).bind(user).run();
		await insertSession(user, 780, null).run();

		await env.DB.prepare(`UPDATE sessions SET deleted_at = 840 WHERE user_id = ?1 AND ended_at IS NULL`).bind(user).run();
		await insertSession(user, 900, null).run();
	});

	it('allows only one live break per session', async () => {
		const session = await insertSession(uid(), 600, null).first<{ id: number }>();
		const openBreak = () => env.DB.prepare(`INSERT INTO breaks (session_id, started_at) VALUES (?1, 660)`).bind(session!.id);
		await openBreak().run();
		await expect(openBreak().run()).rejects.toThrow(/UNIQUE constraint failed/);
	});

	it('rejects an end before the start', async () => {
		await expect(insertSession(uid(), 600, 540).run()).rejects.toThrow(/CHECK constraint failed/);
	});

	it('rolls back the whole batch when one statement fails', async () => {
		const user = uid();
		await expect(
			env.DB.batch([
				insertSession(user, 600, 660),
				insertSession(user, 600, 540), // violates the CHECK
			]),
		).rejects.toThrow();
		const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?1`).bind(user).first<{ n: number }>();
		expect(count?.n).toBe(0);
	});

	it('cascades break deletion with the session', async () => {
		const session = await insertSession(uid(), 600, 1200).first<{ id: number }>();
		await env.DB.prepare(`INSERT INTO breaks (session_id, started_at, ended_at) VALUES (?1, 660, 720)`).bind(session!.id).run();
		await env.DB.prepare(`DELETE FROM sessions WHERE id = ?1`).bind(session!.id).run();
		const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM breaks WHERE session_id = ?1`).bind(session!.id).first<{ n: number }>();
		expect(count?.n).toBe(0);
	});
});
