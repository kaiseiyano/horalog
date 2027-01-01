import { ApplicationCommandType, InteractionResponseType, InteractionType, MessageFlags, type APIInteraction } from "discord-api-types/v10";
import { commands } from "./commands";
import type { CommandContext, Reply } from "./commands/shared";
import type { Deps } from "./deps";
import { booleanOption, invoker, type CommandInteraction } from "./discord/interaction";
import { UserError } from "./errors";
import { text } from "./text";

/** How long the confirmation of a successful command stays before it is removed. */
export const SUCCESS_VISIBLE_MS = 2200;

/** An immediate reply that stays in the channel for everyone to see. */
const visible = (reply: Reply): Response =>
	Response.json({
		type: InteractionResponseType.ChannelMessageWithSource,
		data: { ...reply, allowed_mentions: { parse: [] } },
	});

/** An immediate reply only the person who ran the command can see. */
const ephemeral = (reply: Reply): Response =>
	Response.json({
		type: InteractionResponseType.ChannelMessageWithSource,
		data: { ...reply, flags: MessageFlags.Ephemeral, allowed_mentions: { parse: [] } },
	});

function isSlashCommand(interaction: APIInteraction): interaction is CommandInteraction {
	return interaction.type === InteractionType.ApplicationCommand && interaction.data.type === ApplicationCommandType.ChatInput;
}

/** What to tell the person when a command throws. */
function failure(ctx: CommandContext, error: unknown): Reply {
	if (error instanceof UserError) {
		return { content: error.message };
	}

	// log unexpected errors to the console
	console.error(`/${ctx.interaction.data.name} failed (interaction ${ctx.interaction.id}):`, error);

	return { content: text.unexpected };
}

/** Confirms a successful command for a moment, then removes the confirmation so nothing is left behind. */
async function confirmBriefly(deps: Deps, interaction: CommandInteraction): Promise<void> {
	await deps.discord.editOriginal(interaction.application_id, interaction.token, { content: text.success });
	await deps.sleep(SUCCESS_VISIBLE_MS);
	await deps.discord.deleteOriginal(interaction.application_id, interaction.token);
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

	// read-only commands answer inline: the reply is the answer, private unless `public` is set. Errors are always private.
	if (!command.defer) {
		const answer = booleanOption(interaction, "public") ? visible : ephemeral;
		return command.run(deps, ctx).then(answer, (error) => ephemeral(failure(ctx, error)));
	}

	// the "thinking" reply becomes a confirmation that is removed after a moment, or the error, which stays
	waitUntil(
		command
			.run(deps, ctx)
			.then(
				() => confirmBriefly(deps, interaction),
				(error) => deps.discord.editOriginal(interaction.application_id, interaction.token, failure(ctx, error)),
			)
			.catch((error) => console.error(`could not finish the reply to interaction ${interaction.id}:`, error)),
	);

	return Response.json({ type: InteractionResponseType.DeferredChannelMessageWithSource, data: { flags: MessageFlags.Ephemeral } });
}
