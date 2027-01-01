import { env } from "cloudflare:workers";
import {
	ApplicationCommandOptionType,
	ApplicationCommandType,
	InteractionType,
	type APIEmbed,
	type APIInteraction,
} from "discord-api-types/v10";
import type { Deps } from "../src/deps";
import type { DiscordApi, MessageBody } from "../src/discord/api";
import { handleInteraction } from "../src/router";

/** Unix seconds of a JST wall-clock time, e.g. jst('2026-11-25T09:00'). */
export const jst = (iso: string): number => Date.parse(`${iso}:00+09:00`) / 1000;

/**
 * A fresh Discord-like user id. Storage is only isolated per test file, so every test works on
 * its own users instead of resetting the database (which would also drop the schema).
 */
export const uid = (): string => String(BigInt.asUintN(62, BigInt(`0x${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`)));

export interface FakeCall {
	/** "original" fills in a deferred reply, "delete" removes it. */
	op: "create" | "edit" | "original" | "delete";
	channelId?: string;
	messageId?: string;
	/** Empty for "delete", which sends nothing. */
	body: MessageBody;
}

export interface FakeDiscord extends DiscordApi {
	/** Every call, in the order it took effect. */
	calls: FakeCall[];
	/** What each posted message currently shows. */
	messages: Map<string, MessageBody>;
	/** Bodies written to deferred replies, in order. */
	originals: MessageBody[];
	/** Hooks that run before a call takes effect. They may wait (to reorder calls) or throw (to fail them). */
	before: {
		create?: (channelId: string, body: MessageBody) => Promise<void> | void;
		edit?: (channelId: string, messageId: string, body: MessageBody) => Promise<void> | void;
		original?: (body: MessageBody) => Promise<void> | void;
		delete?: () => Promise<void> | void;
	};
	callsOf(op: FakeCall["op"]): FakeCall[];
}

/** Stands in for Discord: records calls and remembers the latest content of each message. */
export function fakeDiscord(): FakeDiscord {
	let nextMessage = 1;
	const fake: FakeDiscord = {
		calls: [],
		messages: new Map(),
		originals: [],
		before: {},
		callsOf: (op) => fake.calls.filter((call) => call.op === op),

		async createMessage(channelId, body) {
			await fake.before.create?.(channelId, body);
			const id = `message-${nextMessage++}`;
			fake.calls.push({ op: "create", channelId, messageId: id, body });
			fake.messages.set(id, body);
			return { id, channel_id: channelId };
		},
		async editMessage(channelId, messageId, body) {
			await fake.before.edit?.(channelId, messageId, body);
			fake.calls.push({ op: "edit", channelId, messageId, body });
			fake.messages.set(messageId, body);
		},
		async editOriginal(_applicationId, _token, body) {
			await fake.before.original?.(body);
			fake.calls.push({ op: "original", body });
			fake.originals.push(body);
		},
		async deleteOriginal(_applicationId, _token) {
			await fake.before.delete?.();
			fake.calls.push({ op: "delete", body: {} });
		},
	};
	return fake;
}

export interface TestDeps extends Deps {
	discord: FakeDiscord;
	/** Moves the fixed clock. Accepts unix seconds or a JST string like '2026-11-25T09:00'. */
	setNow(at: number | string): void;
	/** Every wait that was asked for, in milliseconds. None of them actually takes time. */
	slept: number[];
}

/** Real local D1, fake Discord, a clock that only moves when the test says so, and waits that are over at once. */
export function makeDeps(start: number | string = "2026-11-25T09:00"): TestDeps {
	let now = typeof start === "string" ? jst(start) : start;
	const slept: number[] = [];
	return {
		db: env.DB,
		discord: fakeDiscord(),
		now: () => now,
		sleep: async (ms) => {
			slept.push(ms);
		},
		slept,
		config: { guildId: env.DISCORD_GUILD_ID, cardChannelId: env.CARD_CHANNEL_ID },
		setNow(at) {
			now = typeof at === "string" ? jst(at) : at;
		},
	};
}

/** Rows of one user's sessions, oldest first, for asserting on stored state. */
export async function sessionsOf(userId: string) {
	const result = await env.DB.prepare(
		`SELECT id, started_at, ended_at, deleted_at, message_id, rev FROM sessions WHERE user_id = ?1 ORDER BY started_at, id`,
	)
		.bind(userId)
		.all<{ id: number; started_at: number; ended_at: number | null; deleted_at: number | null; message_id: string | null; rev: number }>();
	return result.results;
}

export async function breaksOf(sessionId: number) {
	const result = await env.DB.prepare(`SELECT started_at, ended_at FROM breaks WHERE session_id = ?1 ORDER BY started_at, id`)
		.bind(sessionId)
		.all<{ started_at: number; ended_at: number | null }>();
	return result.results;
}

// ---- driving the bot the way Discord does ----

export interface Member {
	id: string;
	/** Server nickname. */
	nick?: string;
	/** Profile display name. */
	globalName?: string;
	username?: string;
	bot?: boolean;
}

export const member = (nick: string, extra: Partial<Member> = {}): Member => ({ id: uid(), nick, ...extra });

type OptionValue = string | number | boolean | Member;

/** A slash-command interaction as Discord would send it for `who` running `/name` in the test server. */
export function slash(
	who: Member,
	name: string,
	options: Record<string, OptionValue> = {},
	guildId: string = env.DISCORD_GUILD_ID,
): APIInteraction {
	const apiUser = (m: Member) => ({
		id: m.id,
		username: m.username ?? `user${m.id.slice(-4)}`,
		global_name: m.globalName ?? null,
		bot: m.bot,
	});
	const resolved = { users: {} as Record<string, unknown>, members: {} as Record<string, unknown> };
	const apiOptions = Object.entries(options).map(([optionName, value]) => {
		if (typeof value === "string") return { name: optionName, type: ApplicationCommandOptionType.String, value };
		if (typeof value === "number") return { name: optionName, type: ApplicationCommandOptionType.Integer, value };
		if (typeof value === "boolean") return { name: optionName, type: ApplicationCommandOptionType.Boolean, value };
		resolved.users[value.id] = apiUser(value);
		resolved.members[value.id] = { nick: value.nick ?? null };
		return { name: optionName, type: ApplicationCommandOptionType.User, value: value.id };
	});
	return {
		id: `interaction-${uid()}`,
		application_id: "app-1",
		token: "interaction-token",
		type: InteractionType.ApplicationCommand,
		guild_id: guildId,
		channel_id: "some-channel",
		member: { user: apiUser(who), nick: who.nick ?? null },
		data: { id: "command-1", type: ApplicationCommandType.ChatInput, name, options: apiOptions, resolved },
	} as unknown as APIInteraction;
}

export interface Outcome {
	/** HTTP status of the immediate response. */
	status: number;
	/** Interaction response type: 4 inline message, 5 deferred. */
	type: number;
	/** Whether the reply is only visible to the caller. */
	ephemeral: boolean;
	/** Whether the reply was removed again afterwards, as the confirmation of a successful command is. */
	removed: boolean;
	/** The text the person ends up seeing. */
	content: string | undefined;
	/** The embed the person ends up seeing. */
	embed: APIEmbed | undefined;
}

/** Sends an interaction through the router and waits for all deferred work, like a full request would. */
export async function send(deps: TestDeps, interaction: APIInteraction): Promise<Outcome> {
	const background: Promise<unknown>[] = [];
	const before = { originals: deps.discord.originals.length, deletes: deps.discord.callsOf("delete").length };
	const response = await handleInteraction(deps, interaction, (work) => background.push(work));
	await Promise.all(background);

	const body = (await response.json()) as { type: number; data?: { flags?: number; content?: string; embeds?: APIEmbed[] } };
	// A deferred reply is finished afterwards: filled in with the error, or with a confirmation that is then removed.
	const delivered = deps.discord.originals.length > before.originals ? deps.discord.originals.at(-1) : body.data;
	return {
		status: response.status,
		type: body.type,
		ephemeral: body.data?.flags === 64,
		removed: deps.discord.callsOf("delete").length > before.deletes,
		content: delivered?.content,
		embed: delivered?.embeds?.[0],
	};
}

/** The card as it currently looks in the fake Discord. */
export const cardOf = (deps: TestDeps, messageId = "message-1"): APIEmbed | undefined => deps.discord.messages.get(messageId)?.embeds?.[0];

/** The two columns a card should show. Without breaks the second one is an invisible character. */
export const cardFields = (work: string, span: string, rest: string, breaks = "\u200b"): APIEmbed["fields"] => [
	{ name: `Active  -  ${work}_     _`, value: `-# ${span}`, inline: true },
	{ name: `Resting  -  ${rest}`, value: `-# ${breaks}`, inline: true },
];
