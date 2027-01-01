import {
	ApplicationCommandOptionType,
	ApplicationCommandType,
	InteractionContextType,
	type APIApplicationCommandOption,
	type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord-api-types/v10";

/**
 * The slash commands as Discord sees them. scripts/register-commands.ts uploads exactly this list.
 * Option names here are the names the handlers in src/commands read.
 */

const date: APIApplicationCommandOption = {
	type: ApplicationCommandOptionType.String,
	name: "date",
	description: "YYYY, YYYY-MM or YYYY-MM-DD (JST). Default: this month.",
};

const targets = (byDefault: string): APIApplicationCommandOption => ({
	type: ApplicationCommandOptionType.String,
	name: "target",
	description: `Whose sessions: mention one or more people with @. Default: ${byDefault}.`,
});

const isPublic: APIApplicationCommandOption = {
	type: ApplicationCommandOptionType.Boolean,
	name: "public",
	description: "Show the result to everyone in this channel. Default: only you.",
};

const sessionId: APIApplicationCommandOption = {
	type: ApplicationCommandOptionType.Integer,
	name: "id",
	description: "Session id, the number after # on the card or in /list.",
	required: true,
	min_value: 1,
};

const command = (
	name: string,
	description: string,
	options: APIApplicationCommandOption[] = [],
): RESTPostAPIChatInputApplicationCommandsJSONBody => ({
	type: ApplicationCommandType.ChatInput,
	name,
	description,
	options,
	contexts: [InteractionContextType.Guild],
});

export const commandDefinitions: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
	command("log", "Start a work session, or end the one you are in."),
	command("rest", "Start a break in your session, or end the break you are on."),
	command("summary", "Hours worked in a period.", [date, targets("everyone"), isPublic]),
	// command("list", "Sessions in a period, with their ids.", [date, targets("you")]),
	command("insert", "Add a finished session by hand.", [
		{
			type: ApplicationCommandOptionType.String,
			name: "start",
			description: "Start: YYYY-MM-DD HH:mm, or just HH:mm for the most recent one (JST).",
			required: true,
		},
		{
			type: ApplicationCommandOptionType.String,
			name: "end",
			description: "End: YYYY-MM-DD HH:mm, or just HH:mm for the first one after the start (JST).",
			required: true,
		},
		{ type: ApplicationCommandOptionType.User, name: "target", description: "Whose session this is. Default: you." },
	]),
	command("update", "Change a session's start or end.", [
		sessionId,
		{ type: ApplicationCommandOptionType.String, name: "start", description: "New start: YYYY-MM-DD HH:mm, or just HH:mm (JST)." },
		{
			type: ApplicationCommandOptionType.String,
			name: "end",
			description: "New end: YYYY-MM-DD HH:mm, or just HH:mm. Ends the session if it is live.",
		},
	]),
	command("delete", "Delete a session. Its message stays and is marked as deleted.", [sessionId]),
];
