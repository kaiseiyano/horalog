import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Fixed fake secrets. Specs that exercise signature checks pass their own generated key.
const TEST_SECRETS = {
	DISCORD_BOT_TOKEN: "test-bot-token",
	DISCORD_PUBLIC_KEY: "00".repeat(32),
};

// wrangler.jsonc lists these as required secrets. Supplying them through the environment keeps
// a checkout without a .env from warning; the bindings below are what tests actually see.
Object.assign(process.env, TEST_SECRETS);

export default defineConfig(async () => {
	const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				miniflare: {
					// These take precedence over wrangler.jsonc and over a developer's .env,
					// so tests never run with real credentials.
					bindings: {
						...TEST_SECRETS,
						DISCORD_GUILD_ID: "100000000000000001",
						CARD_CHANNEL_ID: "200000000000000002",
						// Applied to the local D1 database by test/apply-migrations.ts.
						TEST_MIGRATIONS: migrations,
					},
				},
			}),
		],
		test: {
			setupFiles: ["./test/apply-migrations.ts"],
			// discord-api-types ships CommonJS behind an ESM wrapper. Pre-bundling it gives tests the same
			// named exports (the enums) that wrangler's bundler produces for the deployed Worker.
			deps: { optimizer: { ssr: { enabled: true, include: ["discord-api-types/v10"] } } },
		},
	};
});
