# nippo-max

A Discord bot for tracking working time. It runs as a Cloudflare Worker that Discord calls for every slash command, and stores sessions in D1.

Each work session has one message in a fixed channel. The message is posted when the session starts and edited in place as it changes; it is never deleted.

```
John Doe  •  40.50h
Active - 08:00      Resting - 01:00
09:00 - 18:00       12:00 - 13:00
#42  •  Status - Finished  •  2026/11/25 9:00
```

- **Title**: name, and hours this month through this session.
- **Active**: time worked, breaks excluded, over the session's start and end.
- **Resting**: total break time, over each break.
- **Footer**: session id, status and start. Discord shows the start in each reader's own time zone and format; the other times are JST.
- **Status** sets the colour: Active (lime), Resting (cyan), Finished (grey) or Deleted (red).

## Commands

| Command                          | What it does                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `/log`                           | Starts a session, or ends the one you are in (and its break, if you are on one). |
| `/break`                         | Starts a break in your live session, or ends the break you are on.               |
| `/summary [date] [target]`       | Hours worked, per person.                                                        |
| `/list [date] [target]`          | Sessions with their ids.                                                         |
| `/insert <start> <end> [target]` | Adds a finished session by hand.                                                 |
| `/update <id> [start] [end]`     | Changes a session's start or end. Giving an end to a live session finishes it.   |
| `/delete <id>`                   | Deletes a session. Its message stays, marked as deleted.                         |

- **`date`** is `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Default: the current month. A session counts towards the day and month it started in.
- **`target`** on `/summary` and `/list` is one or more @mentions typed into the option, for example `target:@John @Taro`. Default: you. On `/insert` it is a single user picked from Discord's list.
- **`start` / `end`** are `YYYY-MM-DD HH:mm`, or just `HH:mm`. A bare `HH:mm` means: for an inserted start, the most recent such time; for a changed start, the one nearest the current start; for any end, the first one after the start. The session message shows the times it settled on.
- All times are JST and are kept to the minute.
- Sessions of one person cannot overlap, cannot be in the future, and cannot be longer than 24 hours when entered by hand.
- Totals count finished sessions. `/list` shows a live session next to them as `live +HH:MM`; `/summary` leaves it out.
- Anyone can insert, update or delete anyone's sessions. Who did it is stored with the session and written to the Worker's logs.
- A command that works answers `> **Success** | ...`, which disappears after a few seconds: the session message shows the result. A failure is answered with `> **Error** | ...`, which stays. `/summary` and `/list` answer with their result.
- `/summary` posts its result in the channel it was run in, for everyone to see. All other replies, and all errors, are only visible to the person who ran the command. The session messages are public.

## Setup

You need a Cloudflare account and permission to add a bot to the Discord server.

1. **Create the Discord application** at <https://discord.com/developers/applications>. Copy the **Public Key** (General Information) and the **Token** (Bot). Optionally turn off **Public Bot** so only you can add it to a server; the Worker refuses other servers either way.
2. **Create the database** and put the id it prints into `wrangler.jsonc` under `d1_databases`:
   ```sh
   bunx wrangler d1 create nippo-max
   bunx wrangler d1 migrations apply nippo-max --remote
   ```
3. **Fill in the two ids** under `vars` in `wrangler.jsonc` (enable Developer Mode in Discord, then right-click > Copy ID):
   - `DISCORD_GUILD_ID`: the server. Interactions from any other server are refused.
   - `CARD_CHANNEL_ID`: the channel session messages are posted to.
4. **Set the secrets** (wrangler offers to create the Worker the first time):
   ```sh
   bunx wrangler secret put DISCORD_PUBLIC_KEY
   bunx wrangler secret put DISCORD_BOT_TOKEN
   ```
5. **Deploy**, then paste the Worker's URL into the application's **Interactions Endpoint URL**. Discord checks the URL when you save it, so the public key must already be set.
   ```sh
   bunx wrangler deploy
   ```
6. **Invite the bot** with the `bot` and `applications.commands` scopes. It needs View Channel, Send Messages and Embed Links in the card channel:
   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot+applications.commands&permissions=19456
   ```
7. **Register the commands.** Put `DISCORD_BOT_TOKEN` in `.env` (see `.env.example`), then:
   ```sh
   bun run register             # upload
   bun run register --dry-run   # only print what would be uploaded
   ```
   Run it again whenever `src/discord/commands.ts` changes.

## Development

```sh
bun install
bun run test        # vitest, inside the Workers runtime, against a local D1 database
bun run typecheck
bun run cf-typegen  # after changing bindings or vars in wrangler.jsonc
```

Tests use a fake Discord client and fixed fake secrets, so they never contact Discord and never read your `.env`.

To run the Worker locally, copy `.env.example` to `.env`, then:

```sh
bunx wrangler d1 migrations apply nippo-max --local
bunx wrangler dev
```

Discord can only reach a public URL, so real commands need a deployed Worker (or a tunnel to the local one).

## How it works

- `src/index.ts` checks Discord's Ed25519 signature on every request and hands the interaction to `src/router.ts`.
- Commands that change data (`/log`, `/break`, `/insert`, `/update`, `/delete`) reply with a private "thinking" placeholder straight away and do the work after the response. Then they turn the placeholder into `> **Success** | ...` and remove it a few seconds later, or fill it in with the error if the command failed. `/summary` and `/list` answer directly.
- `src/repo.ts` holds all SQL. Every state change is a single conditional statement, so two commands arriving together cannot leave two live sessions, or a break running on a finished session.
- `src/card.ts` draws the session message and keeps it in step with the database (`syncCard`). The database is the source of truth: if Discord cannot be reached, the change is still saved and the message catches up on the session's next change.
- `src/views.ts` draws `/summary` and `/list`; `src/text.ts` holds every message the bot replies with.
- `/delete` is a soft delete: the row stays in D1 with `deleted_at` set and is ignored everywhere.
