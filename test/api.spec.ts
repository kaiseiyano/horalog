import { describe, expect, it } from "vitest";
import { createDiscordApi, DiscordApiError } from "../src/discord/api";

interface Sent {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
	signal: AbortSignal | null | undefined;
}

/** A Discord client whose HTTP layer answers from a queue and records what was sent. */
function client(...responses: (() => Response)[]) {
	const sent: Sent[] = [];
	const slept: number[] = [];
	const api = createDiscordApi({
		botToken: "bot-token",
		fetch: async (url, init) => {
			sent.push({
				url,
				method: init.method ?? "GET",
				headers: init.headers as Record<string, string>,
				body: init.body == null ? undefined : JSON.parse(init.body as string),
				signal: init.signal,
			});
			const next = responses.shift();
			if (!next) throw new Error("unexpected extra request");
			return next();
		},
		sleep: async (ms) => {
			slept.push(ms);
		},
	});
	return { api, sent, slept };
}

const ok =
	(body: unknown = {}) =>
	() =>
		Response.json(body);
const fail =
	(status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
	() =>
		Response.json(body, { status, headers });
const embed = { title: "card" };

describe("Discord client", () => {
	it("posts a message as the bot, with mentions switched off", async () => {
		const { api, sent } = client(ok({ id: "m1", channel_id: "c1", content: "ignored" }));
		expect(await api.createMessage("c1", { embeds: [embed] })).toEqual({ id: "m1", channel_id: "c1" });

		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			url: "https://discord.com/api/v10/channels/c1/messages",
			method: "POST",
			body: { embeds: [embed], allowed_mentions: { parse: [] } },
		});
		expect(sent[0].headers).toMatchObject({ Authorization: "Bot bot-token", "Content-Type": "application/json" });
		expect(sent[0].headers["User-Agent"]).toMatch(/^DiscordBot \(https?:\/\/\S+, [\d.]+\)$/);
		expect(sent[0].signal).toBeInstanceOf(AbortSignal); // every call has a timeout
	});

	it("edits a message with PATCH", async () => {
		const { api, sent } = client(ok());
		await api.editMessage("c1", "m1", { embeds: [embed] });
		expect(sent[0]).toMatchObject({ url: "https://discord.com/api/v10/channels/c1/messages/m1", method: "PATCH" });
	});

	it("fills in a deferred reply through the interaction webhook, without the bot token", async () => {
		const { api, sent } = client(ok());
		await api.editOriginal("app", "interaction-token", { content: "done" });
		expect(sent[0]).toMatchObject({
			url: "https://discord.com/api/v10/webhooks/app/interaction-token/messages/@original",
			method: "PATCH",
			body: { content: "done", allowed_mentions: { parse: [] } },
		});
		expect(sent[0].headers.Authorization).toBeUndefined();
	});

	it("removes a reply through the interaction webhook, sending no body and no bot token", async () => {
		const { api, sent } = client(() => new Response(null, { status: 204 }));
		await api.deleteOriginal("app", "interaction-token");
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			url: "https://discord.com/api/v10/webhooks/app/interaction-token/messages/@original",
			method: "DELETE",
			body: undefined,
		});
		expect(sent[0].headers.Authorization).toBeUndefined();
		expect(sent[0].headers["Content-Type"]).toBeUndefined();
	});

	it("waits out a short rate limit once, then succeeds", async () => {
		const { api, sent, slept } = client(fail(429, { retry_after: 0.5 }), ok());
		await api.editMessage("c1", "m1", { embeds: [embed] });
		expect(sent).toHaveLength(2);
		expect(slept).toEqual([500]);
	});

	it("reads the wait from the Retry-After header when the body has none", async () => {
		const { api, slept } = client(fail(429, {}, { "Retry-After": "1" }), ok());
		await api.editMessage("c1", "m1", { embeds: [embed] });
		expect(slept).toEqual([1000]);
	});

	it("gives up on a long rate limit or a second one, instead of holding the request open", async () => {
		const long = client(fail(429, { retry_after: 30 }));
		await expect(long.api.editMessage("c1", "m1", {})).rejects.toMatchObject({ status: 429 });
		expect(long.slept).toEqual([]);

		const twice = client(fail(429, { retry_after: 0.1 }), fail(429, { retry_after: 0.1 }));
		await expect(twice.api.editMessage("c1", "m1", {})).rejects.toMatchObject({ status: 429 });
		expect(twice.sent).toHaveLength(2);
	});

	it("reports Discord's error code, and copes with a body that is not JSON", async () => {
		const unknownMessage = client(fail(404, { code: 10008, message: "Unknown Message" }));
		const error = await unknownMessage.api.editMessage("c1", "m1", {}).catch((e) => e);
		expect(error).toBeInstanceOf(DiscordApiError);
		expect(error).toMatchObject({ operation: "editMessage", status: 404, code: 10008 });

		const gateway = client(() => new Response("<html>bad gateway</html>", { status: 502 }));
		await expect(gateway.api.createMessage("c1", {})).rejects.toMatchObject({ status: 502, code: undefined });
	});

	it("retries a reply edit that arrives before Discord has registered the deferred reply", async () => {
		const notYet = fail(404, { code: 10015, message: "Unknown Webhook" });
		const { api, sent, slept } = client(notYet, notYet, ok());
		await api.editOriginal("app", "interaction-token", { content: "done" });
		expect(sent).toHaveLength(3);
		expect(slept).toEqual([300, 300]);
	});

	it("treats a reply that is already gone as removed, and reports any other failure of a removal", async () => {
		const gone = client(fail(404, { code: 10008, message: "Unknown Message" }));
		await gone.api.deleteOriginal("app", "interaction-token");
		expect(gone.sent).toHaveLength(1);
		expect(gone.slept).toEqual([]);

		const expired = client(fail(401, { code: 50027, message: "Invalid Webhook Token" }));
		await expect(expired.api.deleteOriginal("app", "interaction-token")).rejects.toMatchObject({
			operation: "deleteOriginal",
			status: 401,
			code: 50027,
		});
	});

	it("stops retrying a reply edit that keeps failing, and never puts the token in the error", async () => {
		const notYet = fail(404, { code: 10015 });
		const { api, sent } = client(notYet, notYet, notYet, notYet);
		const error = await api.editOriginal("app", "super-secret-interaction-token", { content: "done" }).catch((e) => e);
		expect(sent).toHaveLength(4);
		expect(error).toMatchObject({ operation: "editOriginal", status: 404 });
		expect(String(error)).not.toContain("super-secret-interaction-token");
		expect(JSON.stringify(error)).not.toContain("super-secret-interaction-token");
	});

	it("does not retry other failures of a reply edit", async () => {
		const { api, sent } = client(fail(401, { code: 50027, message: "Invalid Webhook Token" }));
		await expect(api.editOriginal("app", "token", { content: "late" })).rejects.toMatchObject({ status: 401, code: 50027 });
		expect(sent).toHaveLength(1);
	});
});
