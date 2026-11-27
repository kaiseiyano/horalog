import type { APIInteraction } from "discord-api-types/v10";
import type { Deps } from "./deps";
import { createDiscordApi } from "./discord/api";
import { verifyRequest } from "./discord/verify";
import { handleInteraction } from "./router";

/**
 * nippo-max: a Discord bot for tracking working time.
 * This Worker is the bot's Interactions Endpoint URL. Discord POSTs every slash command here.
 */
export default {
	async fetch(request, env, ctx): Promise<Response> {
		if (request.method !== "POST")
			return new Response("nippo-max: Discord interactions endpoint", { status: 405, headers: { Allow: "POST" } });

		const body = await verifyRequest(request, env.DISCORD_PUBLIC_KEY);
		if (body === null) return new Response("Bad request signature", { status: 401 });

		const deps: Deps = {
			db: env.DB,
			discord: createDiscordApi({ botToken: env.DISCORD_BOT_TOKEN }),
			now: () => Math.floor(Date.now() / 1000),
			config: { guildId: env.DISCORD_GUILD_ID, cardChannelId: env.CARD_CHANNEL_ID },
		};
		return handleInteraction(deps, JSON.parse(body) as APIInteraction, (work) => ctx.waitUntil(work));
	},
} satisfies ExportedHandler<Env>;
