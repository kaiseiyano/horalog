import { ApplicationCommandType, InteractionResponseType, InteractionType, MessageFlags, type APIInteraction } from "discord-api-types/v10";
import { commands } from "./commands";
import type { Command, CommandContext, Reply } from "./commands/shared";
import type { Deps } from "./deps";
import { invoker, type CommandInteraction } from "./discord/interaction";
import { UserError } from "./errors";
import { text } from "./text";

/** An immediate reply only the person who ran the command can see. */
const ephemeral = (reply: Reply): Response =>
	Response.json({
		type: InteractionResponseType.ChannelMessageWithSource,
		data: { ...reply, flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
	});

function isSlashCommand(interaction: APIInteraction): interaction is CommandInteraction {
	return interaction.type === InteractionType.ApplicationCommand && interaction.data.type === ApplicationCommandType.ChatInput;
}

/** Runs a command without throwing. */
async function runSafely(command: Command, deps: Deps, ctx: CommandContext): Promise<Reply> {
	try {
		return await command.run(deps, ctx);
	} catch (error) {
		if (error instanceof UserError) {
			return { content: error.message };
		}

		// log unexpected errors to the console
		console.error(`/${ctx.interaction.data.name} failed (interaction ${ctx.interaction.id}):`, error);

		return { content: text.unexpected };
	}
}

/** Answers a verified interaction. */
export async function handleInteraction(
	deps: Deps,
	interaction: APIInteraction,
	waitUntil: (work: Promise<unknown>) => void, // keep worker alive during work
): Promise<Response> {
	if (interaction.type === InteractionType.Ping) {
		return Response.json({ type: InteractionResponseType.Pong });
	}

	if (!isSlashCommand(interaction)) {
		return new Response("Unsupported interaction", { status: 400 });
	}

	if (!deps.config.guildId || !deps.config.cardChannelId) {
		return ephemeral({ content: text.not_configured });
	}

	const actor = invoker(interaction);

	if (interaction.guild_id !== deps.config.guildId || !actor) {
		return ephemeral({ content: text.wrong_guild });
	}

	const command = commands[interaction.data.name];

	if (!command) {
		return ephemeral({ content: text.unknown_command(interaction.data.name) });
	}

	const ctx: CommandContext = { interaction, actor };

	if (!command.defer) {
		return ephemeral(await runSafely(command, deps, ctx));
	}

	waitUntil(
		runSafely(command, deps, ctx)
			.then((reply) => deps.discord.editOriginal(interaction.application_id, interaction.token, reply))
			.catch((error) => console.error(`could not deliver the reply to interaction ${interaction.id}:`, error)),
	);

	return Response.json({ type: InteractionResponseType.DeferredChannelMessageWithSource, data: { flags: MessageFlags.Ephemeral } });
}
