import type { DiscordApi } from "./discord/api";

export interface Config {
	/** The one server this bot serves. */
	guildId: string;
	/** The channel every session card is posted to. */
	cardChannelId: string;
}

/** Everything a command needs from the outside world. Tests pass a fake Discord client, a fixed clock and a wait that is over at once. */
export interface Deps {
	db: D1Database;
	discord: DiscordApi;
	/** Current time in unix seconds. */
	now: () => number;
	/** Resolves once the given time has passed. */
	sleep: (ms: number) => Promise<void>;
	config: Config;
}
