# Horalog

Lightweight Discord bot for tracking work hours across individuals and teams, self-hosted on Cloudflare.

> **All times are JST (UTC+9).** The time zone is not configurable yet.

Each work session has one message in a fixed channel. The message is posted when the session starts and edited in place as it changes; it is never deleted.

```
John Doe
Active - 08:00      Resting - 01:00
09:00 - 18:00       12:00 - 13:00
#42  •  Status - Finished  •  2026/11/25 9:00
```

- **Title**: name.
- **Active**: time worked, breaks excluded, over the session's start and end.
- **Resting**: total break time, over each break.
- **Footer**: session id, status and start. Discord shows the start in each reader's own time zone and format; the other times are JST.
- **Status** sets the colour: Active (lime), Resting (cyan), Finished (grey) or Deleted (red).

## Commands

| Command                             | What it does                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `/log`                              | Starts a session, or ends the one you are in (and its break, if you are on one). |
| `/rest`                             | Starts a break in your live session, or ends the break you are on.               |
| `/summary [date] [target] [public]` | Hours worked, per person.                                                        |
| `/insert <start> <end> [target]`    | Adds a finished session by hand.                                                 |
| `/update <id> [start] [end]`        | Changes a session's start or end. Giving an end to a live session finishes it.   |
| `/delete <id>`                      | Deletes a session. Its message stays, marked as deleted.                         |

- **`date`** is `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Default: the current month. A session counts towards the day and month it started in.
- **`target`** on `/summary` is one or more @mentions typed into the option, for example `target:@John @Taro`. Default: everyone with a session in that period, most hours first; if there are more than 25, the 25 with the most hours. On `/insert` it is a single user picked from Discord's list. Default: you.
- **`public`** on `/summary` shows the result to everyone in the channel when set to `True`. Default: only you see it. Errors are always private.
- **`start` / `end`** are `YYYY-MM-DD HH:mm`, or just `HH:mm`. A bare `HH:mm` means: for an inserted start, the most recent such time; for a changed start, the one nearest the current start; for any end, the first one after the start. The session message shows the times it settled on.
- Times are kept to the minute.
- Sessions of one person cannot overlap, cannot be in the future, and cannot be longer than 24 hours when entered by hand.
- Totals count finished sessions only.
- Anyone can insert, update or delete anyone's sessions. Who did it is stored with the session and written to the Worker's logs.
- A command that works answers `> **Success** | ...`, which disappears after a few seconds: the session message shows the result. A failure is answered with `> **Error** | ...`, which stays. `/summary` answers with its result.
- Replies are only visible to the person who ran the command, except a `/summary` with `public:True`. The session messages are public.

## Setup

You need [Bun](https://bun.sh), a Cloudflare account, and permission to add a bot to the Discord server.

1. **Get the code.**
   ```sh
   git clone https://github.com/kaiseiyano/horalog.git horalog
   cd horalog
   bun install
   ```
2. **Create the Discord application** at <https://discord.com/developers/applications>. Optionally turn off **Public Bot** so only you can add it to a server; the Worker refuses other servers either way.
3. **Fill in the settings.** Run `cp .env.example .env`, then set all four values in `.env`:

   | Name                 | Where to find it                                                                      |
   | -------------------- | ------------------------------------------------------------------------------------- |
   | `DISCORD_PUBLIC_KEY` | Your application > General Information > Public Key                                   |
   | `DISCORD_BOT_TOKEN`  | Your application > Bot > Token                                                        |
   | `DISCORD_GUILD_ID`   | The server. Turn on Developer Mode in Discord, then right-click the server > Copy ID. |
   | `CARD_CHANNEL_ID`    | The channel session messages are posted to. Right-click the channel > Copy ID.        |

   Keep nothing else in `.env`: deploying uploads every value in it to the Worker as a secret.

4. **Deploy.** The first deploy creates the Worker and its database, and the second command creates the tables.
   ```sh
   bunx wrangler login
   bun run deploy
   bunx wrangler d1 migrations apply DB --remote
   ```
   Wrangler may write the new database's id into `wrangler.jsonc`. You can discard that change; later deploys find the database by its name.
5. **Connect Discord to the Worker.** Paste the Worker's URL, which the deploy printed, into the application's **Interactions Endpoint URL**. Discord checks the URL when you save it.
6. **Invite the bot** with the `bot` and `applications.commands` scopes. It needs View Channel, Send Messages and Embed Links in the card channel:
   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=19456
   ```
7. **Register the commands.**
   ```sh
   bun run register             # upload
   bun run register --dry-run   # only print what would be uploaded
   ```
   Run it again whenever `src/discord/commands.ts` changes.

After changing a value in `.env`, run `bun run deploy` again.

### Updating

```sh
git pull
bun install
bunx wrangler d1 migrations apply DB --remote
bun run deploy
bun run register
```

## Development

```sh
bun install
bun run test        # vitest, inside the Workers runtime, against a local D1 database
bun run typecheck
bun run cf-typegen  # after changing bindings or secrets in wrangler.jsonc
```

Tests use a fake Discord client and fixed fake settings, so they never contact Discord and never read your `.env` or `.dev.vars`.

To run the Worker locally, give it its own settings in `.dev.vars`, separate from the deployed ones in `.env`. Use a second Discord application, ideally with a test server: an application has only one Interactions Endpoint URL, so sharing one would disconnect the deployed bot.

```sh
cp .env.example .dev.vars   # then fill in all four values
bunx wrangler d1 migrations apply DB --local
bun run dev
bun run register:local      # registers the commands for the development bot
```

When `.dev.vars` exists, `bun run dev` ignores `.env` completely. `bun run deploy` and `bun run register` always use `.env`. Don't use `.env.local`: Bun loads it automatically, so `bun run register` would pick up the local values.

Discord can only reach a public URL, so real commands need a deployed Worker (or a tunnel to the local one).

## How it works

- `src/index.ts` checks Discord's Ed25519 signature on every request and hands the interaction to `src/router.ts`.
- Commands that change data (`/log`, `/rest`, `/insert`, `/update`, `/delete`) reply with a private "thinking" placeholder straight away and do the work after the response. Then they turn the placeholder into `> **Success** | ...` and remove it a few seconds later, or fill it in with the error if the command failed. `/summary` answers directly.
- `src/repo.ts` holds all SQL. Every state change is a single conditional statement, so two commands arriving together cannot leave two live sessions, or a break running on a finished session.
- `src/card.ts` draws the session message and keeps it in step with the database (`syncCard`). The database is the source of truth: if Discord cannot be reached, the change is still saved and the message catches up on the session's next change.
- `src/views.ts` draws `/summary`; `src/text.ts` holds every message the bot replies with.
- `/delete` is a soft delete: the row stays in D1 with `deleted_at` set and is ignored everywhere.
