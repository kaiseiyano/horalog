/**
 * Every sentence the bot says in a reply. Card, summary and list layouts live in card.ts and views.ts.
 * All replies are ephemeral: only the person who ran the command sees them.
 */

/** Echoes something the user typed, as inline code that cannot break out of its backticks. */
const code = (s: string): string => '`' + s.replace(/`/g, "'").replace(/\s+/g, ' ').slice(0, 60) + '`';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const text = {
	// ---- setup and routing ----
	notConfigured: '⚠️ This bot is not configured yet: `DISCORD_GUILD_ID` and `CARD_CHANNEL_ID` must be set on the Worker.',
	wrongGuild: '⚠️ This bot is not set up for this server.',
	unknownCommand: (name: string) => `⚠️ I do not know the command ${code('/' + name)}.`,
	unexpected: '⚠️ Something went wrong on my side. Check the status message before trying again.',

	// ---- input ----
	badDate: (input: string) => `⚠️ ${code(input)} is not a date I can read. Use \`YYYY\`, \`YYYY-MM\` or \`YYYY-MM-DD\`.`,
	badDateTime: (input: string) => `⚠️ ${code(input)} is not a time I can read. Use \`YYYY-MM-DD HH:mm\`, or just \`HH:mm\`. Times are JST.`,
	badTarget: '⚠️ I could not find anyone in `target`. Mention one or more people, for example `@John @Taro`.',
	tooManyTargets: (max: number) => `⚠️ That is too many people at once. Mention at most ${max}.`,
	targetIsBot: '⚠️ Bots do not have sessions. Pick a person.',

	// ---- /log ----
	logStarted: (id: number, at: string) => `▶️ Session #${id} started at ${at}.`,
	logEnded: (id: number, at: string, work: string, rest: string) => `⏹️ Session #${id} ended at ${at}. Work ${work}, rest ${rest}.`,
	logJustStarted: (id: number) => `⚠️ Session #${id} was started a moment ago. Run \`/log\` again if you want to end it.`,

	// ---- /break ----
	breakStarted: (id: number, at: string) => `☕ Break started at ${at} (session #${id}).`,
	breakEnded: (id: number, at: string, length: string) => `✅ Break ended at ${at} after ${length} (session #${id}).`,
	breakNoSession: '⚠️ You have no live session. Start one with `/log` first.',
	breakJustStarted: (id: number) => `⚠️ A break was started a moment ago (session #${id}). Run \`/break\` again if you want to end it.`,

	// ---- /insert, /update, /delete ----
	inserted: (id: number, userId: string, start: string, end: string, work: string) =>
		`✅ Session #${id} added for <@${userId}>: ${start} → ${end} (${work}).`,
	updated: (id: number, start: string, end: string | null, work: string) =>
		end === null ? `✅ Session #${id} updated: ${start} → still live.` : `✅ Session #${id} updated: ${start} → ${end} (${work}).`,
	breaksAdjusted: (removed: number, shortened: number) => {
		const parts = [];
		if (removed > 0) parts.push(`${plural(removed, 'break')} removed`);
		if (shortened > 0) parts.push(`${plural(shortened, 'break')} shortened`);
		return parts.length > 0 ? `${parts.join(', ')} to fit the new times.` : '';
	},
	deleted: (id: number, userId: string, start: string, end: string) => `🗑️ Session #${id} of <@${userId}> deleted (${start} → ${end}).`,
	notFound: (id: number) => `⚠️ There is no session #${id}.`,
	nothingToUpdate: '⚠️ Give a new `start`, a new `end`, or both.',
	startNotBeforeEnd: (start: string, end: string) => `⚠️ The start (${start}) has to be before the end (${end}).`,
	inFuture: (when: string) => `⚠️ ${when} is in the future. Sessions can only cover time that has already passed.`,
	tooLong: (start: string, end: string) => `⚠️ ${start} → ${end} is longer than 24 hours. Check the dates.`,
	overlaps: (start: string, end: string | null, ids: number[]) =>
		`⚠️ ${start} → ${end ?? 'now'} overlaps ${ids.length === 1 ? 'session' : 'sessions'} ${ids.map((id) => `#${id}`).join(', ')} of the same person.`,
	changedMeanwhile: (id: number) => `⚠️ Session #${id} changed while I was updating it. Please run the command again.`,

	// ---- appended to a confirmation when the card could not follow ----
	cardFailed: '⚠️ Saved, but I could not update the status message. It will catch up the next time this session changes.',
	cardForbidden: (channelId: string) =>
		`⚠️ Saved, but I cannot post in <#${channelId}>. I need View Channel, Send Messages and Embed Links there.`,
};
