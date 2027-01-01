/**
 * Tells Discord which slash commands this bot has, for the one server it serves.
 *
 *   bun run register             upload the commands (replaces the server's existing ones for this bot)
 *   bun run register --dry-run   print what would be uploaded, without contacting Discord
 *   bun run register:local       the same upload, for the local development bot in `.dev.vars`
 *
 * Needs DISCORD_BOT_TOKEN and DISCORD_GUILD_ID in the environment (bun reads `.env`; `register:local` reads `.dev.vars` instead).
 * Run it again whenever src/discord/commands.ts changes. Server commands update immediately.
 */
import { commandDefinitions } from "../src/discord/commands";

const API_BASE = "https://discord.com/api/v10";
const dryRun = process.argv.includes("--dry-run");

function fail(message: string): never {
	console.error(`✗ ${message}`);
	process.exit(1);
}

if (dryRun) {
	console.log(JSON.stringify(commandDefinitions, null, 2));
	process.exit(0);
}

const token = process.env.DISCORD_BOT_TOKEN;
const guildId = process.env.DISCORD_GUILD_ID;
if (!token) fail("DISCORD_BOT_TOKEN is not set. Put it in .env, or .dev.vars for register:local (see .env.example).");
if (!guildId) fail("DISCORD_GUILD_ID is not set. Put it in .env, or .dev.vars for register:local (see .env.example).");

const headers = {
	Authorization: `Bot ${token}`,
	"Content-Type": "application/json",
	"User-Agent": "DiscordBot (https://developers.cloudflare.com/workers/, 1.0.0)",
};

/** Calls Discord and returns the parsed body, or stops with Discord's own explanation. */
async function discord<T>(method: string, path: string, body?: unknown): Promise<T> {
	const response = await fetch(`${API_BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
	if (!response.ok) fail(`${method} ${path} failed: HTTP ${response.status} ${await response.text()}`);
	return (await response.json()) as T;
}

// The application id is not configured anywhere: the token already identifies the application.
const application = await discord<{ id: string; name: string }>("GET", "/applications/@me");
const registered = await discord<{ name: string }[]>(
	"PUT",
	`/applications/${application.id}/guilds/${guildId}/commands`,
	commandDefinitions,
);

console.log(`✓ ${application.name}: registered ${registered.map((c) => `/${c.name}`).join(" ")} in server ${guildId}`);
