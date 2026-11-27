import type { DiscordApi } from "./discord/api";

export interface Config {
	/** The one server this bot serves. */
	guildId: string;
	/** The channel every session card is posted to. */
	cardChannelId: string;
}

/** Everything a command needs from the outside world. Tests pass a fake Discord client and a fixed clock. */
export interface Deps {
	db: D1Database;
	discord: DiscordApi;
	/** Current time in unix seconds. */
	now: () => number;
	config: Config;
}
