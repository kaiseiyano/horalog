import { ApplicationCommandOptionType, type APIChatInputApplicationCommandInteraction } from "discord-api-types/v10";
import { cleanName } from "../card";

export type CommandInteraction = APIChatInputApplicationCommandInteraction;

export interface Person {
	id: string;
	/** Display name, safe to put in a card title. */
	name: string;
}

/** Server nickname, then profile display name, then username: what people see in the member list. */
function displayName(user: { username: string; global_name?: string | null }, nick?: string | null): string {
	return cleanName(nick ?? user.global_name ?? user.username);
}

/** The server member who ran the command, or null outside a server. */
export function invoker(interaction: CommandInteraction): Person | null {
	const member = interaction.member;
	if (!member) return null;
	return { id: member.user.id, name: displayName(member.user, member.nick) };
}

function option(interaction: CommandInteraction, name: string) {
	return interaction.data.options?.find((o) => o.name === name);
}

export function stringOption(interaction: CommandInteraction, name: string): string | undefined {
	const found = option(interaction, name);
	return found?.type === ApplicationCommandOptionType.String ? found.value : undefined;
}

export function integerOption(interaction: CommandInteraction, name: string): number | undefined {
	const found = option(interaction, name);
	return found?.type === ApplicationCommandOptionType.Integer ? found.value : undefined;
}

export function booleanOption(interaction: CommandInteraction, name: string): boolean | undefined {
	const found = option(interaction, name);
	return found?.type === ApplicationCommandOptionType.Boolean ? found.value : undefined;
}

/** A user picked with Discord's user picker, with the name Discord resolved for them. */
export function userOption(interaction: CommandInteraction, name: string): (Person & { bot: boolean }) | undefined {
	const found = option(interaction, name);
	if (found?.type !== ApplicationCommandOptionType.User) return undefined;
	const user = interaction.data.resolved?.users?.[found.value];
	const member = interaction.data.resolved?.members?.[found.value];
	return {
		id: found.value,
		name: user ? displayName(user, member?.nick) : cleanName(""),
		bot: user?.bot === true,
	};
}

/**
 * User ids from free text: every `<@id>` mention (what Discord sends when a mention is picked while
 * typing a text option), plus bare ids for people who paste them. Role mentions are ignored.
 * Each id appears once, in the order first seen.
 */
export function parseMentions(input: string): string[] {
	const withoutRoles = input.replace(/<@&\d+>/g, " ");
	const ids = [...withoutRoles.matchAll(/<@!?(\d{15,21})>|(?<![\d&])(\d{17,20})(?!\d)/g)].map((m) => m[1] ?? m[2]);
	return [...new Set(ids)];
}
