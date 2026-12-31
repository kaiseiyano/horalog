/**
 * Every message the bot sends in reply to a command: one generic confirmation, which is removed again
 * after a few seconds, and the errors. Card, summary and list layouts live in card.ts and views.ts.
 * These replies are all ephemeral: only the person who ran the command sees them.
 */

/** Echoes something the user typed, as inline code that cannot break out of its backticks. */
const code = (s: string): string => "`" + s.replace(/`/g, "'").replace(/\s+/g, " ").slice(0, 60) + "`";

export const text = {
	// ---- any command that changed something ----
	success: "> **Success** | Ran command request.",

	// ---- setup and routing ----
	not_configured: "> **Error** | `DISCORD_GUILD_ID` and `CARD_CHANNEL_ID` are not set.",
	wrong_guild: "> **Error** | Bot not configured for this server.",
	unknown_command: (name: string) => `> **Error** | Unknown command ${code("/" + name)}.`,
	unexpected: "> **Error** | Unexpected error occurred. Try again later.",

	// ---- input ----
	badDate: (input: string) => `> **Error** | ${code(input)} is invalid. Use \`YYYY\`, \`YYYY-MM\` or \`YYYY-MM-DD\`.`,
	badDateTime: (input: string) => `> **Error** | ${code(input)} is invalid. Use \`YYYY-MM-DD HH:mm\`, or just \`HH:mm\`.`,
	badTarget: "> **Error** | Invalid target. Mention one or more, for example `@John @Taro`.",
	tooManyTargets: (max: number) => `> **Error** | Too many targets. Mention at most ${max}.`,
	targetIsBot: "> **Error** | Invalid target. Mention one or more, for example `@John @Taro`.", // same as badTarget

	// ---- /log ----
	logJustStarted: (id: number) => `> **Error** | Session #${id} was started a moment ago. Run \`/log\` again to end it.`,

	// ---- /break ----
	breakNoSession: "> **Error** | No live session. Start one with `/log`.",
	breakJustStarted: (id: number) => `> **Error** | Break was started a moment ago (session #${id}). Run \`/break\` again to end it.`,

	// ---- /insert, /update, /delete ----
	notFound: (id: number) => `> **Error** | Session #${id} not found.`,
	nothingToUpdate: "> **Error** | Nothing to update. Give `start`, `end`, or both.",
	startNotBeforeEnd: (start: string, end: string) => `> **Error** | Start (${start}) must be before end (${end}).`,
	inFuture: (when: string) => `> **Error** | ${when} is in the future.`,
	tooLong: (start: string, end: string) => `> **Error** | ${start} → ${end} is longer than 24 hours.`,
	overlaps: (start: string, end: string | null, ids: number[]) =>
		`> **Error** | ${start} → ${end ?? "now"} overlaps ${ids.length === 1 ? "session" : "sessions"} ${ids.map((id) => `#${id}`).join(", ")}.`,
	changedMeanwhile: (id: number) => `> **Error** | Session #${id} changed during the update. Run the command again.`,

	// ---- the change was saved, but the card could not follow ----
	cardFailed: "> **Error** | Saved, but the status message was not updated. It will update on the next change to this session.",
	cardForbidden: (channelId: string) =>
		`> **Error** | Saved, but cannot post in <#${channelId}>. Requires View Channel, Send Messages and Embed Links.`,
};
