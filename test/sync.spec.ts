import { describe, expect, it } from 'vitest';
import { syncCard } from '../src/card';
import { DiscordApiError, DiscordErrorCode } from '../src/discord/api';
import { deleteSession, insertSession, toggleBreak, toggleLog, upsertUser } from '../src/repo';
import { jst, makeDeps, sessionsOf, uid } from './helpers';

/** A promise plus the function that resolves it, for holding a fake Discord call open. */
function gate() {
	let open!: () => void;
	const wait = new Promise<void>((resolve) => (open = resolve));
	return { wait, open };
}

const statusLine = (body: { embeds?: { description?: string }[] } | undefined) => body?.embeds?.[0]?.description?.split('\n')[0];

async function liveSession(deps: ReturnType<typeof makeDeps>, at = '2026-11-25T09:00') {
	const user = uid();
	await upsertUser(deps.db, user, 'John Doe', jst(at));
	const { sessionId } = await toggleLog(deps.db, user, jst(at), jst(at));
	return { user, sessionId };
}

describe('syncCard', () => {
	it('posts the card once to the card channel and stores where it went', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);

		const outcome = await syncCard(deps, sessionId);
		expect(outcome).toMatchObject({
			status: 'synced',
			link: `https://discord.com/channels/${deps.config.guildId}/${deps.config.cardChannelId}/message-1`,
			record: { session: { id: sessionId }, name: 'John Doe' },
		});
		expect(deps.discord.calls).toHaveLength(1);
		expect(deps.discord.calls[0]).toMatchObject({ op: 'create', channelId: deps.config.cardChannelId });
		expect(deps.discord.calls[0].body.embeds?.[0]).toMatchObject({
			title: '`John Doe (0.00h)`',
			description: '`Status: Working`\n`Work: 00:00 (09:00 - )`\n`Rest: 00:00`',
		});
		expect((await sessionsOf(user))[0].message_id).toBe('message-1');
	});

	it('edits the same message on later changes instead of posting again', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);
		await syncCard(deps, sessionId);

		deps.setNow('2026-11-25T12:00');
		await toggleBreak(deps.db, user, jst('2026-11-25T12:00'), jst('2026-11-25T12:00'));
		await syncCard(deps, sessionId);

		deps.setNow('2026-11-25T18:00');
		await toggleLog(deps.db, user, jst('2026-11-25T18:00'), jst('2026-11-25T18:00'));
		const outcome = await syncCard(deps, sessionId);

		expect(outcome.status).toBe('synced');
		expect(deps.discord.calls.map((call) => [call.op, call.messageId])).toEqual([
			['create', 'message-1'],
			['edit', 'message-1'],
			['edit', 'message-1'],
		]);
		expect(deps.discord.messages.get('message-1')?.embeds?.[0]).toMatchObject({
			title: '`John Doe (3.00h)`', // the finished session now counts towards the month
			description: '`Status: Finished`\n`Work: 03:00 (09:00 - 18:00)`\n`Rest: 06:00 (12:00 - 18:00)`',
		});
	});

	it('two requests syncing a brand-new session post only one card, and it ends up current', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);

		// The first sync is held inside its POST while a /break arrives and syncs too.
		const posting = gate();
		const reachedPost = gate();
		deps.discord.before.create = async () => {
			reachedPost.open();
			await posting.wait;
		};
		const first = syncCard(deps, sessionId);
		await reachedPost.wait;

		await toggleBreak(deps.db, user, jst('2026-11-25T09:00'), jst('2026-11-25T09:00'));
		expect((await syncCard(deps, sessionId)).status).toBe('pending');

		posting.open();
		expect((await first).status).toBe('synced');

		expect(deps.discord.callsOf('create')).toHaveLength(1);
		expect(statusLine(deps.discord.messages.get('message-1'))).toBe('`Status: Resting`');
	});

	it('an edit that lands late with old content is corrected by the request that sent it', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);
		await syncCard(deps, sessionId);

		// Break starts; its edit (showing Resting) is held back.
		await toggleBreak(deps.db, user, jst('2026-11-25T12:00'), jst('2026-11-25T12:00'));
		deps.setNow('2026-11-25T12:00');
		const slowEdit = gate();
		const reachedEdit = gate();
		deps.discord.before.edit = async () => {
			deps.discord.before.edit = undefined; // only the first edit is slow
			reachedEdit.open();
			await slowEdit.wait;
		};
		const resting = syncCard(deps, sessionId);
		await reachedEdit.wait;

		// Meanwhile the break ends and that edit (showing Working) goes straight through.
		await toggleBreak(deps.db, user, jst('2026-11-25T12:00'), jst('2026-11-25T12:00'));
		expect((await syncCard(deps, sessionId)).status).toBe('synced');
		expect(statusLine(deps.discord.messages.get('message-1'))).toBe('`Status: Working`');

		// Now the stale edit lands on top of it...
		slowEdit.open();
		expect((await resting).status).toBe('synced');
		// ...and the slow request notices the session moved on and writes the current state again.
		expect(statusLine(deps.discord.messages.get('message-1'))).toBe('`Status: Working`');
		expect(deps.discord.callsOf('edit').map((call) => statusLine(call.body))).toEqual([
			'`Status: Working`',
			'`Status: Resting`',
			'`Status: Working`',
		]);
	});

	it('posts a replacement when the message was deleted by hand', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);
		await syncCard(deps, sessionId);

		deps.discord.before.edit = () => {
			throw new DiscordApiError('editMessage', 404, DiscordErrorCode.UnknownMessage);
		};
		const outcome = await syncCard(deps, sessionId);

		expect(outcome.status).toBe('synced');
		expect(outcome.link).toContain('/message-2');
		expect((await sessionsOf(user))[0].message_id).toBe('message-2');
		expect(deps.discord.callsOf('create')).toHaveLength(2);
	});

	it('reports a Discord outage without losing the session, and recovers on the next sync', async () => {
		const deps = makeDeps('2026-11-25T09:00');
		const { user, sessionId } = await liveSession(deps);

		deps.discord.before.create = () => {
			throw new DiscordApiError('createMessage', 503, undefined);
		};
		expect(await syncCard(deps, sessionId)).toMatchObject({ status: 'failed', link: undefined });
		expect(await sessionsOf(user)).toMatchObject([{ id: sessionId, ended_at: null, message_id: null }]);

		// The failed attempt gave its claim back, so the very next sync can post.
		deps.discord.before.create = undefined;
		expect((await syncCard(deps, sessionId)).status).toBe('synced');
		expect(deps.discord.callsOf('create')).toHaveLength(1);
	});

	it.each([DiscordErrorCode.MissingAccess, DiscordErrorCode.MissingPermissions, DiscordErrorCode.UnknownChannel])(
		'reports error %i as a channel permission problem',
		async (code) => {
			const deps = makeDeps('2026-11-25T09:00');
			const { sessionId } = await liveSession(deps);
			deps.discord.before.create = () => {
				throw new DiscordApiError('createMessage', 403, code);
			};
			expect((await syncCard(deps, sessionId)).status).toBe('forbidden');
		},
	);

	it('redraws a deleted session as Deleted, but never posts a new card just to say so', async () => {
		const deps = makeDeps('2026-11-25T19:00');
		const user = uid();
		await upsertUser(deps.db, user, 'John Doe', 0);
		const insert = async (start: string, end: string) => {
			const result = await insertSession(deps.db, { userId: user, actorId: user, start: jst(start), end: jst(end), raw: 0 });
			if (!result.ok) throw new Error('overlap');
			return result.sessionId;
		};

		const posted = await insert('2026-11-25T09:00', '2026-11-25T12:00');
		await syncCard(deps, posted);
		await deleteSession(deps.db, { id: posted, actorId: user, now: jst('2026-11-25T19:00'), raw: jst('2026-11-25T19:00') });
		expect((await syncCard(deps, posted)).status).toBe('synced');
		expect(statusLine(deps.discord.messages.get('message-1'))).toBe('`Status: Deleted`');
		expect(deps.discord.messages.get('message-1')?.embeds?.[0].title).toBe('`John Doe (0.00h)`');

		const neverPosted = await insert('2026-11-25T13:00', '2026-11-25T14:00');
		await deleteSession(deps.db, { id: neverPosted, actorId: user, now: jst('2026-11-25T19:00'), raw: jst('2026-11-25T19:00') });
		const outcome = await syncCard(deps, neverPosted);
		expect(outcome.status).toBe('synced');
		expect(outcome.link).toBeUndefined();
		expect(deps.discord.callsOf('create')).toHaveLength(1);
	});

	it('fails cleanly for a session that does not exist', async () => {
		const deps = makeDeps();
		expect(await syncCard(deps, 2_000_000_000)).toEqual({ status: 'failed' });
		expect(deps.discord.calls).toEqual([]);
	});
});
