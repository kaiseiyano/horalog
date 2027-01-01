import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CardColor } from "../src/card";
import { commands } from "../src/commands";
import { list } from "../src/commands/list";
import { DiscordApiError } from "../src/discord/api";
import { commandDefinitions } from "../src/discord/commands";
import { SUCCESS_VISIBLE_MS } from "../src/router";
import { text } from "../src/text";
import { breaksOf, cardFields, cardOf, jst, makeDeps, member, send, sessionsOf, slash, type Member, type TestDeps } from "./helpers";

/** Runs /log for `who` at the given JST time. */
async function logAt(deps: TestDeps, who: Member, at: string) {
	deps.setNow(at);
	return send(deps, slash(who, "log"));
}

/** Inserts a finished session through the bot and returns its id. */
async function inserted(deps: TestDeps, who: Member, start: string, end: string, target?: Member): Promise<number> {
	const outcome = await send(deps, slash(who, "insert", target ? { start, end, target } : { start, end }));
	if (outcome.content !== text.success) throw new Error(`insert failed: ${outcome.content}`);
	// The confirmation is generic, so the id comes from the database: the newest row of that person.
	return Math.max(...(await sessionsOf((target ?? who).id)).map((session) => session.id));
}

describe("command registry", () => {
	it("has a handler for every command Discord is told about, and nothing else", () => {
		expect(Object.keys(commands).sort()).toEqual(commandDefinitions.map((c) => c.name).sort());
	});

	it("keeps every description within Discord limits", () => {
		for (const definition of commandDefinitions) {
			expect(definition.description.length).toBeLessThanOrEqual(100);
			for (const option of definition.options ?? []) expect(option.description.length).toBeLessThanOrEqual(100);
		}
	});
});

describe("/log", () => {
	it("starts a session: defers privately, posts the card to the card channel, confirms for a moment", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		const outcome = await logAt(deps, john, "2026-11-25T09:00");

		const [session] = await sessionsOf(john.id);
		expect(outcome).toMatchObject({
			status: 200,
			type: 5,
			ephemeral: true,
			content: "> **Success** | Ran command request.",
			removed: true,
		});
		// The confirmation is shown, stays for a moment, and is then removed.
		expect(deps.discord.calls.map((call) => call.op)).toEqual(["create", "original", "delete"]);
		expect(deps.slept).toEqual([SUCCESS_VISIBLE_MS]);

		expect(deps.discord.callsOf("create")).toMatchObject([{ channelId: deps.config.cardChannelId }]);
		expect(cardOf(deps)).toEqual({
			title: "**John Doe**",
			color: CardColor.Active,
			fields: cardFields("00:00", "09:00 - ", "00:00"),
			footer: { text: `#${session.id}  •  Status - Active` },
			timestamp: "2026-11-25T00:00:00.000Z",
		});
		expect(session).toMatchObject({ started_at: jst("2026-11-25T09:00"), ended_at: null, message_id: "message-1" });
	});

	it("a whole day edits one message: lime, cyan, lime, grey", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		const colors: (number | undefined)[] = [];
		const removed: boolean[] = [];
		const step = async (at: string, command: string) => {
			deps.setNow(at);
			const outcome = await send(deps, slash(john, command));
			colors.push(cardOf(deps)?.color);
			removed.push(outcome.removed);
		};

		await step("2026-11-25T09:00", "log");
		await step("2026-11-25T12:00", "rest");
		await step("2026-11-25T13:00", "rest");
		await step("2026-11-25T18:00", "log");

		expect(colors).toEqual([CardColor.Active, CardColor.Resting, CardColor.Active, CardColor.Finished]);
		expect(removed).toEqual([true, true, true, true]); // only the card is left behind
		expect(deps.discord.callsOf("create")).toHaveLength(1);
		expect(deps.discord.callsOf("edit")).toHaveLength(3);
		expect(cardOf(deps)).toMatchObject({
			title: "**John Doe**",
			fields: cardFields("08:00", "09:00 - 18:00", "01:00", "12:00 - 13:00"),
			footer: { text: expect.stringContaining("Status - Finished") },
		});
	});

	it("ending during a break ends the break too", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-25T09:00");
		deps.setNow("2026-11-25T12:00");
		await send(deps, slash(john, "rest"));

		await logAt(deps, john, "2026-11-25T12:30");
		const [session] = await sessionsOf(john.id);
		expect(session.ended_at).toBe(jst("2026-11-25T12:30"));
		expect(await breaksOf(session.id)).toEqual([{ started_at: jst("2026-11-25T12:00"), ended_at: jst("2026-11-25T12:30") }]);
		expect(cardOf(deps)).toMatchObject({
			fields: cardFields("03:00", "09:00 - 12:30", "00:30", "12:00 - 12:30"),
			footer: { text: expect.stringContaining("Status - Finished") },
		});
	});

	it("each session gets its own message", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-25T09:00");
		await logAt(deps, john, "2026-11-25T11:30");
		await logAt(deps, john, "2026-11-26T09:00");

		expect(deps.discord.callsOf("create")).toHaveLength(2);
		expect(cardOf(deps, "message-1")?.title).toBe("**John Doe**");
		expect(cardOf(deps, "message-2")).toMatchObject({ title: "**John Doe**", color: CardColor.Active });
	});

	it("stores seconds floored to the minute, so the card always adds up", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		deps.setNow(jst("2026-11-25T09:00") + 50);
		await send(deps, slash(john, "log"));
		deps.setNow(jst("2026-11-25T17:00") + 10);
		await send(deps, slash(john, "log"));
		expect(cardOf(deps)?.fields).toEqual(cardFields("08:00", "09:00 - 17:00", "00:00"));
	});

	it("uses the nickname, then the display name, then the username, and follows renames", async () => {
		const deps = makeDeps();
		const who = member("Nick", { globalName: "Global", username: "user" });
		await logAt(deps, who, "2026-11-25T09:00");
		expect(cardOf(deps)?.title).toBe("**Nick**");

		await logAt(deps, { ...who, nick: undefined }, "2026-11-25T10:00");
		expect(cardOf(deps)?.title).toBe("**Global**");

		await logAt(deps, { ...who, nick: undefined, globalName: undefined }, "2026-11-25T11:00");
		expect(cardOf(deps, "message-2")?.title).toBe("**user**");
	});

	it("keeps the session and says so when Discord refuses the card", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		deps.discord.before.create = () => {
			throw new DiscordApiError("createMessage", 403, 50013);
		};
		const outcome = await logAt(deps, john, "2026-11-25T09:00");
		const [session] = await sessionsOf(john.id);

		expect(session).toMatchObject({ ended_at: null, message_id: null });
		expect(outcome).toMatchObject({ removed: false, content: text.cardForbidden(deps.config.cardChannelId) });
		expect(outcome.content).toBe(
			`> **Error** | Saved, but cannot post in <#${deps.config.cardChannelId}>. Requires View Channel, Send Messages and Embed Links.`,
		);

		// Once the bot can post, the next change brings the card into existence.
		deps.discord.before.create = undefined;
		await logAt(deps, john, "2026-11-25T10:00");
		expect(cardOf(deps)?.footer?.text).toContain("Status - Finished");
	});

	it("keeps the session and says so when Discord cannot be reached for the card", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		deps.discord.before.create = () => {
			throw new DiscordApiError("createMessage", 503, undefined);
		};
		const outcome = await logAt(deps, john, "2026-11-25T09:00");

		expect(await sessionsOf(john.id)).toMatchObject([{ ended_at: null, message_id: null }]);
		expect(outcome).toMatchObject({
			removed: false, // an error stays
			content: "> **Error** | Saved, but the status message was not updated. It will update on the next change to this session.",
		});
	});

	it("still answers when something unexpected breaks, without leaking details", async () => {
		const deps = makeDeps();
		deps.db = {
			prepare() {
				throw new Error("D1_ERROR: secret internals");
			},
		} as unknown as D1Database;

		const outcome = await send(deps, slash(member("John Doe"), "log"));
		expect(outcome.type).toBe(5);
		expect(outcome.content).toBe(text.unexpected);
	});

	it("does not throw when the deferred reply can be neither removed nor filled in", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		deps.discord.before.delete = () => {
			throw new DiscordApiError("deleteOriginal", 500, undefined);
		};

		const worked = await logAt(deps, john, "2026-11-25T09:00"); // the confirmation stays, which is harmless
		expect(worked).toMatchObject({ type: 5, content: "> **Success** | Ran command request.", removed: false });
		expect(await sessionsOf(john.id)).toHaveLength(1);

		deps.discord.before.original = () => {
			throw new DiscordApiError("editOriginal", 404, 10015);
		};

		const unconfirmed = await logAt(deps, john, "2026-11-25T10:00"); // the session was still ended
		expect(unconfirmed).toMatchObject({ type: 5, content: undefined, removed: false });
		expect(await sessionsOf(john.id)).toMatchObject([{ ended_at: jst("2026-11-25T10:00") }]);

		const failed = await send(deps, slash(member("Taro"), "rest")); // an error that cannot be delivered either
		expect(failed).toMatchObject({ type: 5, content: undefined, removed: false });
	});
});

describe("/rest", () => {
	it("explains that a session is needed first, and changes nothing", async () => {
		const deps = makeDeps();
		const outcome = await send(deps, slash(member("John Doe"), "rest"));
		expect(outcome).toMatchObject({
			type: 5,
			ephemeral: true,
			removed: false,
			content: "> **Error** | No live session. Start one with `/log`.",
		});
		expect(deps.discord.callsOf("create")).toEqual([]);
	});

	it("lists every break on the card", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-25T09:00");
		for (const at of ["2026-11-25T10:00", "2026-11-25T10:15", "2026-11-25T15:00"]) {
			deps.setNow(at);
			await send(deps, slash(john, "rest"));
		}
		expect(cardOf(deps)).toMatchObject({
			fields: cardFields("05:45", "09:00 - ", "00:15", "10:00 - 10:15, 15:00 - "),
			footer: { text: expect.stringContaining("Status - Resting") },
			color: CardColor.Resting,
		});
	});
});

describe("/insert", () => {
	it("adds a finished session for the caller and posts its card", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const outcome = await send(deps, slash(john, "insert", { start: "2026-11-25 09:00", end: "2026-11-25 18:00" }));

		const [session] = await sessionsOf(john.id);
		expect(outcome).toMatchObject({ type: 5, ephemeral: true, content: "> **Success** | Ran command request.", removed: true });
		expect(session).toMatchObject({ started_at: jst("2026-11-25T09:00"), ended_at: jst("2026-11-25T18:00") });
		expect(cardOf(deps)).toEqual({
			title: "**John Doe**",
			color: CardColor.Finished,
			fields: cardFields("09:00", "09:00 - 18:00", "00:00"),
			footer: { text: `#${session.id}  •  Status - Finished` },
			timestamp: "2026-11-25T00:00:00.000Z", // the day it happened, not the day it was entered
		});
	});

	it("reads bare times as the most recent start and the first end after it", async () => {
		const deps = makeDeps("2026-11-26T01:30");
		const john = member("John Doe");
		await send(deps, slash(john, "insert", { start: "23:00", end: "1:00" }));
		expect(await sessionsOf(john.id)).toMatchObject([{ started_at: jst("2026-11-25T23:00"), ended_at: jst("2026-11-26T01:00") }]);
		expect(cardOf(deps)).toMatchObject({
			fields: cardFields("02:00", "23:00 - 01:00", "00:00"),
			timestamp: "2026-11-25T14:00:00.000Z",
		});
	});

	it("adds a session for someone else under their name, and records who entered it", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const manager = member("Manager");
		const taro = member("Taro Yamada");
		const id = await inserted(deps, manager, "2026-11-25 09:00", "2026-11-25 12:00", taro);

		expect(await sessionsOf(manager.id)).toEqual([]);
		expect(await sessionsOf(taro.id)).toMatchObject([{ id }]);
		expect(cardOf(deps)?.title).toBe("**Taro Yamada**");
		const row = await deps.db.prepare(`SELECT created_by FROM sessions WHERE id = ?1`).bind(id).first("created_by");
		expect(row).toBe(manager.id);
	});

	it.each([
		[
			{ start: "2026-11-25 18:00", end: "2026-11-25 09:00" },
			"> **Error** | Start (2026-11-25 18:00) must be before end (2026-11-25 09:00).",
		],
		[
			{ start: "2026-11-25 09:00", end: "2026-11-25 09:00" },
			"> **Error** | Start (2026-11-25 09:00) must be before end (2026-11-25 09:00).",
		],
		[{ start: "9:00", end: "11:00" }, "> **Error** | 2026-11-26 11:00 is in the future."],
		[{ start: "2026-11-27 09:00", end: "2026-11-27 10:00" }, "> **Error** | 2026-11-27 09:00 is in the future."],
		[{ start: "2026-10-25 09:00", end: "2026-11-25 18:00" }, "> **Error** | 2026-10-25 09:00 → 2026-11-25 18:00 is longer than 24 hours."],
		[{ start: "yesterday", end: "18:00" }, "> **Error** | `yesterday` is invalid. Use `YYYY-MM-DD HH:mm`, or just `HH:mm`."],
	])("refuses %j", async (options, message) => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const outcome = await send(deps, slash(john, "insert", options));
		expect(outcome.content).toBe(message);
		expect(await sessionsOf(john.id)).toEqual([]);
		expect(deps.discord.callsOf("create")).toEqual([]);
	});

	it("refuses an overlap and names the session in the way", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const existing = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 12:00");
		const outcome = await send(deps, slash(john, "insert", { start: "2026-11-25 11:00", end: "2026-11-25 13:00" }));
		expect(outcome.content).toBe(`> **Error** | 2026-11-25 11:00 → 2026-11-25 13:00 overlaps session #${existing}.`);
		expect(await sessionsOf(john.id)).toHaveLength(1);
	});

	it("refuses a bot as the target", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const outcome = await send(
			deps,
			slash(member("John Doe"), "insert", {
				start: "2026-11-25 09:00",
				end: "2026-11-25 10:00",
				target: member("Some Bot", { bot: true }),
			}),
		);
		expect(outcome.content).toBe(text.targetIsBot);
	});
});

describe("/update", () => {
	it("moves the end of a finished session and redraws its card in place", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const id = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 18:00");

		const outcome = await send(deps, slash(john, "update", { id, end: "19:30" }));
		expect(outcome).toMatchObject({ type: 5, ephemeral: true, content: "> **Success** | Ran command request.", removed: true });
		expect(await sessionsOf(john.id)).toMatchObject([{ started_at: jst("2026-11-25T09:00"), ended_at: jst("2026-11-25T19:30") }]);
		expect(deps.discord.callsOf("create")).toHaveLength(1);
		expect(cardOf(deps)).toMatchObject({
			title: "**John Doe**",
			fields: cardFields("10:30", "09:00 - 19:30", "00:00"),
		});
	});

	it("lets anyone correct someone else, keeping the owner on the card and noting the editor", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const taro = member("Taro Yamada");
		const colleague = member("Colleague");
		const id = await inserted(deps, taro, "2026-11-25 09:00", "2026-11-25 18:00");

		await send(deps, slash(colleague, "update", { id, start: "2026-11-25 10:00" }));
		expect(await sessionsOf(taro.id)).toMatchObject([{ started_at: jst("2026-11-25T10:00"), ended_at: jst("2026-11-25T18:00") }]);
		expect(cardOf(deps)?.title).toBe("**Taro Yamada**");
		expect(await deps.db.prepare(`SELECT updated_by FROM sessions WHERE id = ?1`).bind(id).first("updated_by")).toBe(colleague.id);
	});

	it("finishes a forgotten live session at the first such time after it started", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-24T09:00");
		const [{ id }] = await sessionsOf(john.id);

		deps.setNow("2026-11-26T10:00"); // two days later
		await send(deps, slash(john, "update", { id, end: "18:00" }));
		expect(await sessionsOf(john.id)).toMatchObject([{ started_at: jst("2026-11-24T09:00"), ended_at: jst("2026-11-24T18:00") }]);
		expect(cardOf(deps)).toMatchObject({ color: CardColor.Finished, title: "**John Doe**" });

		// The person is free to start a new session.
		await logAt(deps, john, "2026-11-26T10:05");
		expect(await sessionsOf(john.id)).toMatchObject([{ id }, { started_at: jst("2026-11-26T10:05"), ended_at: null }]);
	});

	it("moves the start of a live session, which stays live", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-25T09:20");
		const [{ id }] = await sessionsOf(john.id);

		deps.setNow("2026-11-25T11:00");
		const outcome = await send(deps, slash(john, "update", { id, start: "9:00" }));
		expect(outcome.removed).toBe(true);
		expect(await sessionsOf(john.id)).toMatchObject([{ started_at: jst("2026-11-25T09:00"), ended_at: null }]);
		expect(cardOf(deps)).toMatchObject({
			fields: cardFields("02:00", "09:00 - ", "00:00"),
			footer: { text: expect.stringContaining("Status - Active") },
		});
	});

	it("removes or shortens breaks that no longer fit, and the card shows what is left", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		await logAt(deps, john, "2026-11-25T09:00");
		for (const at of ["2026-11-25T10:00", "2026-11-25T10:30", "2026-11-25T15:00", "2026-11-25T16:00"]) {
			deps.setNow(at);
			await send(deps, slash(john, "rest"));
		}
		await logAt(deps, john, "2026-11-25T18:00");
		const [{ id }] = await sessionsOf(john.id);

		const outcome = await send(deps, slash(john, "update", { id, start: "10:15", end: "15:00" }));
		expect(outcome.removed).toBe(true);
		expect(await breaksOf(id)).toEqual([{ started_at: jst("2026-11-25T10:15"), ended_at: jst("2026-11-25T10:30") }]);
		expect(cardOf(deps)).toMatchObject({
			fields: cardFields("04:30", "10:15 - 15:00", "00:15", "10:15 - 10:30"),
			footer: { text: expect.stringContaining("Status - Finished") },
		});
	});

	it.each([
		[{}, text.nothingToUpdate],
		[{ end: "25:00" }, "> **Error** | `25:00` is invalid. Use `YYYY-MM-DD HH:mm`, or just `HH:mm`."],
		[{ start: "2026-11-25 19:00" }, "> **Error** | Start (2026-11-25 19:00) must be before end (2026-11-25 18:00)."],
		[{ end: "2026-11-27 09:00" }, "> **Error** | 2026-11-27 09:00 is in the future."],
	])("refuses %j and leaves the session alone", async (options, message) => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const id = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 18:00");

		const outcome = await send(deps, slash(john, "update", { id, ...options }));
		expect(outcome.content).toBe(message);
		expect(await sessionsOf(john.id)).toMatchObject([{ started_at: jst("2026-11-25T09:00"), ended_at: jst("2026-11-25T18:00"), rev: 0 }]);
		expect(deps.discord.callsOf("edit")).toEqual([]);
	});

	it("refuses to run into another session, and to touch one that does not exist", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const morning = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 12:00");
		const afternoon = await inserted(deps, john, "2026-11-25 13:00", "2026-11-25 18:00");

		const overlap = await send(deps, slash(john, "update", { id: afternoon, start: "11:00" }));
		expect(overlap.content).toBe(`> **Error** | 2026-11-25 11:00 → 2026-11-25 18:00 overlaps session #${morning}.`);

		const missing = await send(deps, slash(john, "update", { id: 2_000_000_000, start: "11:00" }));
		expect(missing.content).toBe("> **Error** | Session #2000000000 not found.");
	});
});

describe("/delete", () => {
	it("removes the session from totals but keeps its message, marked as deleted", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const kept = await inserted(deps, john, "2026-11-24 09:00", "2026-11-24 12:00");
		const gone = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 18:00");

		const outcome = await send(deps, slash(john, "delete", { id: gone }));
		expect(outcome).toMatchObject({ type: 5, ephemeral: true, content: "> **Success** | Ran command request.", removed: true });
		expect(deps.discord.messages.size).toBe(2); // nothing was removed from the channel
		expect(cardOf(deps, "message-2")).toMatchObject({
			title: "**John Doe**",
			fields: cardFields("09:00", "09:00 - 18:00", "00:00"),
			footer: { text: expect.stringContaining("Status - Deleted") },
			color: CardColor.Deleted,
		});

		const summary = await send(deps, slash(john, "summary", { target: `<@${john.id}>` }));
		expect(summary.embed?.fields).toEqual([{ name: "John Doe", value: "-# 3.00h", inline: true }]);
		expect(kept).not.toBe(gone);
	});

	it("cannot be repeated, and reports unknown ids", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const id = await inserted(deps, john, "2026-11-25 09:00", "2026-11-25 18:00");
		await send(deps, slash(john, "delete", { id }));

		expect((await send(deps, slash(john, "delete", { id }))).content).toBe(`> **Error** | Session #${id} not found.`);
		expect((await send(deps, slash(john, "update", { id, end: "19:00" }))).content).toBe(`> **Error** | Session #${id} not found.`);
	});

	it("deleting a live session ends it, so /log starts a new one", async () => {
		const deps = makeDeps();
		const john = member("John Doe");
		const colleague = member("Colleague");
		await logAt(deps, john, "2026-11-25T09:00");
		const [{ id }] = await sessionsOf(john.id);

		deps.setNow("2026-11-25T09:30");
		await send(deps, slash(colleague, "delete", { id })); // anyone may delete
		expect(cardOf(deps)).toMatchObject({ footer: { text: expect.stringContaining("Status - Deleted") }, color: CardColor.Deleted });

		const next = await logAt(deps, john, "2026-11-25T09:40");
		expect(next.removed).toBe(true);
		expect(await sessionsOf(john.id)).toMatchObject([{ id }, { started_at: jst("2026-11-25T09:40"), ended_at: null }]);
		expect(deps.discord.callsOf("create")).toHaveLength(2);
	});
});

describe("/summary", () => {
	// Tests in this file share a database, so the ones about everyone each use a year no other test touches.
	it("answers inline and privately, for everyone with a session in the current month by default, most hours first", async () => {
		const deps = makeDeps("2031-11-26T10:00");
		const [john, taro, hana, ken, yui] = ["John Doe", "Taro", "Hana", "Ken", "Yui"].map((name) => member(name));
		await inserted(deps, john, "2031-11-24 09:00", "2031-11-24 18:00");
		await inserted(deps, john, "2031-11-25 09:00", "2031-11-25 12:30");
		await inserted(deps, john, "2031-10-30 09:00", "2031-10-30 12:00"); // last month
		await inserted(deps, taro, "2031-11-24 06:00", "2031-11-24 20:00");
		await logAt(deps, hana, "2031-11-26T09:00"); // only a live session, which is not counted yet
		await inserted(deps, ken, "2031-10-30 09:00", "2031-10-30 12:00"); // nothing this month
		await send(deps, slash(yui, "delete", { id: await inserted(deps, yui, "2031-11-24 09:00", "2031-11-24 18:00") }));
		deps.setNow("2031-11-26T10:00");
		const callsBefore = deps.discord.calls.length;

		const outcome = await send(deps, slash(ken, "summary"));
		expect(outcome).toMatchObject({ status: 200, type: 4, ephemeral: true });
		expect(outcome.embed).toEqual({
			title: "Summary  •  2031-11",
			fields: [
				{ name: "Taro", value: "-# 14.00h", inline: true },
				{ name: "John Doe", value: "-# 12.50h", inline: true },
				{ name: "Hana", value: "-# 0.00h", inline: true },
			],
		});
		expect(deps.discord.calls).toHaveLength(callsBefore); // a read needs no Discord call at all
	});

	it("shows the 25 people with the most hours when there are more, and says so", async () => {
		const deps = makeDeps("2032-06-30T10:00");
		const crowd = Array.from({ length: 120 }, (_, i) => member(`Person ${i}`)); // more than D1 allows as parameters
		const start = jst("2032-06-01T00:00");
		await deps.db.batch(
			crowd.map((who, i) =>
				deps.db
					.prepare(
						`INSERT INTO sessions (user_id, started_at, ended_at, created_by, updated_by, created_at, updated_at)
						 VALUES (?1, ?2, ?3, ?1, ?1, 0, 0)`,
					)
					.bind(who.id, start, start + (i + 1) * 360),
			),
		);

		const { embed } = await send(deps, slash(crowd[0], "summary"));
		expect(embed?.fields).toHaveLength(25);
		expect(embed?.fields?.[0].value).toBe(`12.00h  •  <@${crowd[119].id}>`);
		expect(embed?.fields?.[24].value).toBe(`9.60h  •  <@${crowd[95].id}>`);
		expect(embed?.footer?.text).toBe("Showing the 25 with the most hours, of 120 people. Use target to see others.");
	});

	it("says so when nobody has a session in the period", async () => {
		const deps = makeDeps("2033-01-15T10:00");
		const outcome = await send(deps, slash(member("John Doe"), "summary"));
		expect(outcome).toMatchObject({ type: 4, ephemeral: true });
		expect(outcome.embed).toEqual({ title: "Summary  •  2033-01", description: "No sessions in this period." });
	});

	it("shows the result to the channel only when asked to, and never an error", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const shared = await send(deps, slash(john, "summary", { public: true }));
		expect(shared).toMatchObject({ type: 4, ephemeral: false, embed: { title: "Summary  •  2026-11" } });
		expect(await send(deps, slash(john, "summary", { public: false }))).toMatchObject({ type: 4, ephemeral: true });
		const refused = await send(deps, slash(john, "summary", { public: true, target: "everyone" }));
		expect(refused).toMatchObject({ type: 4, ephemeral: true, content: text.badTarget });
	});

	it("offers `public` as an optional setting", () => {
		const option = commandDefinitions.find((c) => c.name === "summary")?.options?.find((o) => o.name === "public");
		expect(option).toMatchObject({ type: ApplicationCommandOptionType.Boolean });
		expect(option?.required).not.toBe(true);
	});

	it("takes a year, a month or a day", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		await inserted(deps, john, "2026-11-24 09:00", "2026-11-24 18:00");
		await inserted(deps, john, "2026-10-30 09:00", "2026-10-30 12:00");

		const of = async (date: string) => (await send(deps, slash(john, "summary", { date, target: `<@${john.id}>` }))).embed;
		expect(await of("2026")).toMatchObject({ title: "Summary  •  2026", fields: [{ value: "-# 12.00h" }] });
		expect(await of("2026-10")).toMatchObject({ title: "Summary  •  2026-10", fields: [{ value: "-# 3.00h" }] });
		expect(await of("2026-11-24")).toMatchObject({ title: "Summary  •  2026-11-24", fields: [{ value: "-# 9.00h" }] });
		expect(await of("2026-11-23")).toMatchObject({ fields: [{ value: "-# 0.00h" }] });
	});

	it("takes several mentioned people, in the order given, by name", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const [john, taro, hana] = [member("John Doe"), member("Taro"), member("Hana")];
		for (let day = 2; day <= 13; day++) {
			const d = String(day).padStart(2, "0");
			await inserted(deps, john, `2026-11-${d} 09:00`, `2026-11-${d} 20:00`);
		}
		await inserted(deps, taro, "2026-11-24 09:00", "2026-11-24 17:15");
		await logAt(deps, taro, "2026-11-26T09:00"); // live for an hour at "now"
		deps.setNow("2026-11-26T10:00");

		const outcome = await send(
			deps,
			slash(hana, "summary", { date: "2026-11", target: `<@${taro.id}> <@!${john.id}>,<@${hana.id}> <@${taro.id}>` }),
		);
		expect(outcome.embed?.fields).toEqual([
			{ name: "Taro", value: "-# 8.25h", inline: true }, // without the live hour
			{ name: "John Doe", value: "-# 132.00h", inline: true },
			{ name: "Hana", value: "-# 0.00h", inline: true }, // the caller, who has never been stored
		]);
	});

	it("mentions a person the bot has never seen", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const stranger = member("Stranger");
		const outcome = await send(deps, slash(member("John Doe"), "summary", { target: `<@${stranger.id}>` }));
		expect(outcome.embed?.fields).toEqual([{ name: "Unknown", value: `0.00h  •  <@${stranger.id}>`, inline: true }]);
	});

	it.each([
		[{ date: "2026-13" }, "> **Error** | `2026-13` is invalid. Use `YYYY`, `YYYY-MM` or `YYYY-MM-DD`."],
		[{ target: "everyone" }, text.badTarget],
		[{ target: "<@&123456789012345678>" }, text.badTarget], // a role, not a person
	])("refuses %j", async (options, message) => {
		const deps = makeDeps("2026-11-26T10:00");
		const outcome = await send(deps, slash(member("John Doe"), "summary", options));
		expect(outcome).toMatchObject({ type: 4, ephemeral: true, content: message });
	});

	it("refuses more people than fit in one reply", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const crowd = Array.from({ length: 26 }, (_, i) => `<@${100000000000000000n + BigInt(i)}>`).join(" ");
		expect((await send(deps, slash(member("John Doe"), "summary", { target: crowd }))).content).toBe(text.tooManyTargets(25));
	});
});

describe("/list", () => {
	// The command is switched off in src/commands/index.ts. It is switched on here only, so its code stays tested.
	const registered = commands.list;
	beforeAll(() => {
		commands.list = list;
	});
	afterAll(() => {
		if (registered) commands.list = registered;
		else delete commands.list;
	});

	it("lists sessions oldest first with their ids, then the totals", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const john = member("John Doe");
		const first = await inserted(deps, john, "2026-11-24 09:00", "2026-11-24 18:00");
		const second = await inserted(deps, john, "2026-11-25 22:00", "2026-11-26 01:30");
		await logAt(deps, john, "2026-11-26T09:00");
		const live = (await sessionsOf(john.id)).at(-1)!.id;
		deps.setNow("2026-11-26T10:15");

		const outcome = await send(deps, slash(john, "list"));
		const width = String(live).length;
		const id = (n: number) => `#${String(n).padStart(width)}`;
		expect(outcome).toMatchObject({ type: 4, ephemeral: true });
		expect(outcome.embed).toEqual({
			title: "`Sessions 2026-11`",
			description: [
				`<@${john.id}>`,
				`\`${id(first)}  11-24  09:00 - 18:00  09:00\``,
				`\`${id(second)}  11-25  22:00 - 01:30  03:30\``,
				`\`${id(live)}  11-26  09:00 -        01:15  live\``,
				"`12.50h · 2 sessions · live +01:15`",
			].join("\n"),
			color: CardColor.Finished,
		});
	});

	it("groups by person when several are mentioned", async () => {
		const deps = makeDeps("2026-11-26T10:00");
		const [john, taro] = [member("John Doe"), member("Taro")];
		const a = await inserted(deps, john, "2026-11-24 09:00", "2026-11-24 10:00");
		const b = await inserted(deps, taro, "2026-11-24 09:00", "2026-11-24 11:00");

		const outcome = await send(deps, slash(john, "list", { date: "2026-11-24", target: `<@${john.id}> <@${taro.id}>` }));
		const width = Math.max(String(a).length, String(b).length);
		expect(outcome.embed?.title).toBe("`Sessions 2026-11-24`");
		expect(outcome.embed?.description).toBe(
			[
				`<@${john.id}>\n\`#${String(a).padStart(width)}  11-24  09:00 - 10:00  01:00\`\n\`1.00h · 1 session\``,
				`<@${taro.id}>\n\`#${String(b).padStart(width)}  11-24  09:00 - 11:00  02:00\`\n\`2.00h · 1 session\``,
			].join("\n\n"),
		);
	});

	it("shows only the latest sessions when a period holds more than fit, and says so", async () => {
		const deps = makeDeps("2026-12-31T23:00");
		const john = member("John Doe");
		const statements = [];
		for (let i = 0; i < 130; i++) {
			const start = jst("2026-01-01T00:00") + i * 2 * 86400;
			statements.push(
				deps.db
					.prepare(
						`INSERT INTO sessions (user_id, started_at, ended_at, created_by, updated_by, created_at, updated_at)
						 VALUES (?1, ?2, ?3, ?1, ?1, 0, 0)`,
					)
					.bind(john.id, start, start + 3600),
			);
		}
		await deps.db.batch(statements);

		const { embed } = await send(deps, slash(john, "list", { date: "2026" }));
		const lines = embed!.description!.split("\n");
		expect(embed!.description!.length).toBeLessThanOrEqual(4096);
		expect(lines.filter((line) => line.startsWith("`#"))).toHaveLength(100);
		expect(lines.at(-1)).toBe("Showing the latest 100 of 130. Narrow the date range to see the rest.");
		expect(lines).toContain("`130.00h · 130 sessions`"); // totals still cover the whole year
		expect(lines[1]).toContain("  03-02  "); // the 31st session: the 30 oldest were left out
	});
});

describe("routing", () => {
	it("refuses another server", async () => {
		const deps = makeDeps();
		const outcome = await send(deps, slash(member("Stranger"), "log", {}, "999999999999999999"));
		expect(outcome).toMatchObject({ type: 4, ephemeral: true, content: text.wrong_guild });
		expect(deps.discord.calls).toEqual([]);
	});

	it("says so when the server or card channel is not configured", async () => {
		const deps = makeDeps();
		deps.config = { guildId: "", cardChannelId: "" };
		expect((await send(deps, slash(member("John Doe"), "log", {}, ""))).content).toBe(text.not_configured);
	});

	it("answers an unknown command instead of timing out", async () => {
		const deps = makeDeps();
		expect((await send(deps, slash(member("John Doe"), "dance"))).content).toBe("> **Error** | Unknown command `/dance`.");
	});
});
