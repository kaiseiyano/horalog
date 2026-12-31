import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { SUCCESS_VISIBLE_MS } from "../src/router";
import { member, sessionsOf, slash } from "./helpers";

// The whole HTTP path, as Discord uses it: a signed POST in, JSON out, follow-up calls to Discord's API.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

let keys: CryptoKeyPair;
let testEnv: Env;

beforeAll(async () => {
	keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
	const publicKey = toHex((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
	testEnv = { ...env, DISCORD_PUBLIC_KEY: publicKey };
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** A request signed the way Discord signs interactions. */
async function signed(payload: unknown, tamper: { body?: string; signature?: string; timestamp?: string | null } = {}) {
	const body = JSON.stringify(payload);
	const timestamp = "1764000000";
	const signature = toHex(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode(timestamp + body)));
	const headers = new Headers({ "Content-Type": "application/json", "X-Signature-Ed25519": tamper.signature ?? signature });
	if (tamper.timestamp !== null) headers.set("X-Signature-Timestamp", tamper.timestamp ?? timestamp);
	return new IncomingRequest("https://nippo-max.example/", { method: "POST", headers, body: tamper.body ?? body });
}

async function call(request: Request<unknown, IncomingRequestCfProperties>, withEnv: Env = testEnv) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(request, withEnv, ctx);
	await waitOnExecutionContext(ctx); // lets the deferred work finish before we look at its effects
	return response;
}

describe("worker", () => {
	it("only accepts POST", async () => {
		const response = await call(new IncomingRequest("https://nippo-max.example/"));
		expect(response.status).toBe(405);
	});

	it("answers a signed PING with PONG", async () => {
		const response = await call(await signed({ type: 1 }));
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ type: 1 });
	});

	it.each([
		["a signature for different content", { body: JSON.stringify({ type: 1, extra: true }) }],
		["a signature made with another timestamp", { timestamp: "1764000001" }],
		["a well-formed but wrong signature", { signature: "ab".repeat(64) }],
		["a signature that is not hex", { signature: "zz".repeat(64) }],
		["a signature of the wrong length", { signature: "abcd" }],
		["no timestamp header", { timestamp: null }],
	])("answers 401 to %s", async (_name, tamper) => {
		const response = await call(await signed({ type: 1 }, tamper));
		expect(response.status).toBe(401);
	});

	it("answers 401 when no signature is sent at all", async () => {
		const response = await call(new IncomingRequest("https://nippo-max.example/", { method: "POST", body: '{"type":1}' }));
		expect(response.status).toBe(401);
	});

	it("answers 401, not 500, when the configured public key is unusable", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		for (const key of ["", "not-hex", "ab".repeat(16)]) {
			const response = await call(await signed({ type: 1 }), { ...testEnv, DISCORD_PUBLIC_KEY: key });
			expect(response.status).toBe(401);
		}
	});

	it("rejects interactions it has no use for", async () => {
		const response = await call(await signed({ type: 3, data: { custom_id: "button", component_type: 2 } }));
		expect(response.status).toBe(400);
	});

	/** Stands in for Discord's API and records what the Worker sends to it. */
	function recordOutbound() {
		const outbound: { url: string; method: string; authorization: string | null; body: any }[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const request = new Request(input as RequestInfo, init);
			const sent = await request.text();
			outbound.push({
				url: request.url,
				method: request.method,
				authorization: request.headers.get("Authorization"),
				body: sent === "" ? null : JSON.parse(sent),
			});
			if (request.method === "DELETE") return new Response(null, { status: 204 });
			return request.method === "POST" ? Response.json({ id: "555", channel_id: env.CARD_CHANNEL_ID }) : Response.json({});
		});
		return outbound;
	}

	it("handles /log end to end: defers, records the session, posts the card, confirms, then removes the confirmation", async () => {
		const outbound = recordOutbound();
		// The confirmation stays for a moment before it is removed. Only that wait is cut short here.
		const realSetTimeout = setTimeout;
		const timer = vi
			.spyOn(globalThis, "setTimeout")
			.mockImplementation(((done: () => void, ms?: number) =>
				realSetTimeout(done, ms === SUCCESS_VISIBLE_MS ? 0 : ms)) as typeof setTimeout);
		const john = member("John Doe");
		const response = await call(await signed(slash(john, "log")));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ type: 5, data: { flags: 64 } });

		const [session] = await sessionsOf(john.id);
		expect(session).toMatchObject({ ended_at: null, message_id: "555" });

		expect(outbound.map((call) => `${call.method} ${call.url}`)).toEqual([
			`POST https://discord.com/api/v10/channels/${env.CARD_CHANNEL_ID}/messages`,
			"PATCH https://discord.com/api/v10/webhooks/app-1/interaction-token/messages/@original",
			"DELETE https://discord.com/api/v10/webhooks/app-1/interaction-token/messages/@original",
		]);
		const [card, confirmation, removal] = outbound;
		expect(card.authorization).toBe(`Bot ${env.DISCORD_BOT_TOKEN}`);
		expect(card.body.embeds[0].title).toBe("**John Doe**  •  0.00h");
		expect(card.body.embeds[0].footer.text).toContain("Status - Active");
		expect(card.body.allowed_mentions).toEqual({ parse: [] });
		expect(confirmation.authorization).toBeNull();
		expect(confirmation.body).toEqual({ content: "> **Success** | Ran command request.", allowed_mentions: { parse: [] } });
		expect(timer).toHaveBeenCalledWith(expect.any(Function), SUCCESS_VISIBLE_MS);
		expect(removal.authorization).toBeNull();
		expect(removal.body).toBeNull();
	});

	it("handles a failing /break end to end: defers, then fills the reply in with the error", async () => {
		const outbound = recordOutbound();
		const response = await call(await signed(slash(member("John Doe"), "break")));

		expect(await response.json()).toEqual({ type: 5, data: { flags: 64 } });
		expect(outbound.map((call) => `${call.method} ${call.url}`)).toEqual([
			"PATCH https://discord.com/api/v10/webhooks/app-1/interaction-token/messages/@original",
		]);
		expect(outbound[0].authorization).toBeNull();
		expect(outbound[0].body).toEqual({ content: "> **Error** | No live session. Start one with `/log`.", allowed_mentions: { parse: [] } });
	});

	it("answers /summary inline without calling Discord", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const john = member("John Doe");
		const response = await call(await signed(slash(john, "summary", { date: "2026-11" })));
		const body = (await response.json()) as {
			type: number;
			data: { flags?: number; embeds: { title: string; fields: { name: string; value: string }[] }[] };
		};

		expect(body.type).toBe(4);
		expect(body.data.flags).toBeUndefined(); // not ephemeral: the channel sees it
		expect(body.data.embeds[0]).toMatchObject({ title: "Summary  •  2026-11", fields: [{ name: "John Doe", value: "-# 0.00h" }] });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
