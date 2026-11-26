import {
	ApplicationCommandType,
	InteractionResponseType,
	InteractionType,
	MessageFlags,
	type APIInteraction,
	type APIInteractionResponse,
} from 'discord-api-types/v10';
import { commands } from './commands';
import type { Command, CommandContext, Reply } from './commands/shared';
import type { Deps } from './deps';
import { invoker, type CommandInteraction } from './discord/interaction';
import { UserError } from './errors';
import { text } from './text';

const json = (body: APIInteractionResponse): Response => Response.json(body);

/** An immediate reply only the person who ran the command can see. */
const ephemeral = (reply: Reply): Response =>
	json({
		type: InteractionResponseType.ChannelMessageWithSource,
		data: { ...reply, flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
	});

/** A slash command, as opposed to a context-menu command, button press or anything else Discord can send. */
function isSlashCommand(interaction: APIInteraction): interaction is CommandInteraction {
	return interaction.type === InteractionType.ApplicationCommand && interaction.data.type === ApplicationCommandType.ChatInput;
}

/** Runs a command and turns whatever happens into something to show the person. Never throws. */
async function runSafely(command: Command, deps: Deps, ctx: CommandContext): Promise<Reply> {
	try {
		return await command.run(deps, ctx);
	} catch (error) {
		if (error instanceof UserError) return { content: error.message };
		// The interaction id identifies the request in logs. The interaction token must never be logged.
		console.error(`/${ctx.interaction.data.name} failed (interaction ${ctx.interaction.id}):`, error);
		return { content: text.unexpected };
	}
}

/**
 * Answers one verified interaction.
 * `waitUntil` keeps the Worker alive for work that continues after the response has been sent.
 */
export async function handleInteraction(
	deps: Deps,
	interaction: APIInteraction,
	waitUntil: (work: Promise<unknown>) => void,
): Promise<Response> {
	if (interaction.type === InteractionType.Ping) return json({ type: InteractionResponseType.Pong });

	if (!isSlashCommand(interaction)) return new Response('Unsupported interaction', { status: 400 });
	if (!deps.config.guildId || !deps.config.cardChannelId) return ephemeral({ content: text.notConfigured });

	const actor = invoker(interaction);
	if (interaction.guild_id !== deps.config.guildId || !actor) return ephemeral({ content: text.wrongGuild });

	const command = commands[interaction.data.name];
	if (!command) return ephemeral({ content: text.unknownCommand(interaction.data.name) });
	const ctx: CommandContext = { interaction, actor };

	if (!command.defer) return ephemeral(await runSafely(command, deps, ctx));

	// Acknowledge now, do the work after the response, then replace the "thinking" placeholder with the result.
	waitUntil(
		runSafely(command, deps, ctx)
			.then((reply) => deps.discord.editOriginal(interaction.application_id, interaction.token, reply))
			.catch((error) => console.error(`could not deliver the reply to interaction ${interaction.id}:`, error)),
	);
	return json({ type: InteractionResponseType.DeferredChannelMessageWithSource, data: { flags: MessageFlags.Ephemeral } });
}
