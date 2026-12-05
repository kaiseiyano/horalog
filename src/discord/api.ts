import type { APIEmbed } from "discord-api-types/v10";

const API_BASE = "https://discord.com/api/v10";
const REQUEST_TIMEOUT_MS = 5000;
/** A 429 asking us to wait longer than this is treated as a failure instead of being waited out. */
const MAX_RETRY_AFTER_SECONDS = 2;
/** The edit of a deferred reply can arrive before Discord has registered the reply itself. */
const ORIGINAL_NOT_READY_RETRIES = 3;
const ORIGINAL_NOT_READY_DELAY_MS = 300;

/** Discord JSON error codes this app reacts to. */
export const DiscordErrorCode = {
	UnknownChannel: 10003,
	UnknownMessage: 10008,
	MissingAccess: 50001,
	MissingPermissions: 50013,
} as const;

export interface MessageBody {
	content?: string;
	embeds?: APIEmbed[];
}

export interface PostedMessage {
	id: string;
	channel_id: string;
}

/** The four Discord calls the bot makes. Tests replace this with a recording fake. */
export interface DiscordApi {
	/** Posts a message as the bot. */
	createMessage(channelId: string, body: MessageBody): Promise<PostedMessage>;
	/** Edits a message the bot posted. Works for as long as the message exists. */
	editMessage(channelId: string, messageId: string, body: MessageBody): Promise<void>;
	/** Fills in the deferred reply to an interaction. Only valid for 15 minutes after the interaction. */
	editOriginal(applicationId: string, interactionToken: string, body: MessageBody): Promise<void>;
	/** Removes the reply to an interaction, leaving nothing behind. Same 15 minutes. A reply that is already gone is fine. */
	deleteOriginal(applicationId: string, interactionToken: string): Promise<void>;
}

export class DiscordApiError extends Error {
	override name = "DiscordApiError";
	constructor(
		/** Which call failed. Never contains a token. */
		readonly operation: string,
		readonly status: number,
		/** Discord's JSON error code, when the response carried one. */
		readonly code: number | undefined,
	) {
		super(`Discord ${operation} failed: HTTP ${status}${code === undefined ? "" : ` (code ${code})`}`);
	}
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface DiscordApiOptions {
	botToken: string;
	/** Injected in tests. The default wraps the global so it is never called with a foreign `this`. */
	fetch?: FetchLike;
	sleep?: (ms: number) => Promise<void>;
}

export function createDiscordApi(options: DiscordApiOptions): DiscordApi {
	const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
	const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	async function request(
		operation: string,
		method: string,
		path: string,
		body: MessageBody | undefined,
		useBotToken: boolean,
	): Promise<Response> {
		const headers: Record<string, string> = {
			"User-Agent": "DiscordBot (https://developers.cloudflare.com/workers/, 1.0.0)",
		};
		if (useBotToken) headers.Authorization = `Bot ${options.botToken}`;
		if (body !== undefined) headers["Content-Type"] = "application/json";
		// Nothing this bot sends should ever ping anyone.
		const payload = body === undefined ? undefined : JSON.stringify({ ...body, allowed_mentions: { parse: [] } });

		for (let attempt = 0; ; attempt++) {
			const response = await doFetch(`${API_BASE}${path}`, {
				method,
				headers,
				body: payload,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
			if (response.ok) return response;

			const error = (await response.json().catch(() => null)) as { code?: unknown; retry_after?: unknown } | null;
			if (response.status === 429 && attempt === 0) {
				const retryAfter = typeof error?.retry_after === "number" ? error.retry_after : Number(response.headers.get("Retry-After"));
				if (Number.isFinite(retryAfter) && retryAfter <= MAX_RETRY_AFTER_SECONDS) {
					await sleep(Math.max(0, retryAfter) * 1000);
					continue;
				}
			}
			throw new DiscordApiError(operation, response.status, typeof error?.code === "number" ? error.code : undefined);
		}
	}

	const originalPath = (applicationId: string, interactionToken: string): string =>
		`/webhooks/${applicationId}/${interactionToken}/messages/@original`;

	return {
		async createMessage(channelId, body) {
			const response = await request("createMessage", "POST", `/channels/${channelId}/messages`, body, true);
			const message = (await response.json()) as PostedMessage;
			return { id: message.id, channel_id: message.channel_id };
		},

		async editMessage(channelId, messageId, body) {
			await request("editMessage", "PATCH", `/channels/${channelId}/messages/${messageId}`, body, true);
		},

		async editOriginal(applicationId, interactionToken, body) {
			const path = originalPath(applicationId, interactionToken);
			for (let attempt = 0; ; attempt++) {
				try {
					await request("editOriginal", "PATCH", path, body, false);
					return;
				} catch (error) {
					const notReadyYet = error instanceof DiscordApiError && error.status === 404 && attempt < ORIGINAL_NOT_READY_RETRIES;
					if (!notReadyYet) throw error;
					await sleep(ORIGINAL_NOT_READY_DELAY_MS);
				}
			}
		},

		async deleteOriginal(applicationId, interactionToken) {
			try {
				await request("deleteOriginal", "DELETE", originalPath(applicationId, interactionToken), undefined, false);
			} catch (error) {
				// The reply is only removed after it was edited, so a 404 means it is already gone.
				if (!(error instanceof DiscordApiError && error.status === 404)) throw error;
			}
		},
	};
}
