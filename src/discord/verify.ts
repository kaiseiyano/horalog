/**
 * Discord signs every interaction with the application's Ed25519 key over `timestamp + raw body`.
 * Requests that fail this check must be answered with 401; Discord probes the endpoint with bad
 * signatures and disables it if they are accepted.
 */

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey | null>>();

function hexToBytes(hex: string, byteLength: number): Uint8Array | null {
	if (hex.length !== byteLength * 2 || !/^[0-9a-f]+$/i.test(hex)) {
		return null;
	}

	const bytes = new Uint8Array(byteLength);

	for (let i = 0; i < byteLength; i++) {
		bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}

	return bytes;
}

/** Imports the public key once per isolate. Null when the configured key is not a valid key. */
function importPublicKey(publicKeyHex: string): Promise<CryptoKey | null> {
	let key = keys.get(publicKeyHex);

	if (!key) {
		const bytes = hexToBytes(publicKeyHex, 32);
		key = bytes ? crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, false, ["verify"]).catch(() => null) : Promise.resolve(null);
		keys.set(publicKeyHex, key);
	}

	return key;
}

/**
 * Returns the raw request body when the request carries a valid signature for it, otherwise null.
 * The body must be used exactly as returned: the signature covers these bytes, not a re-serialized copy.
 */
export async function verifyRequest(request: Request, publicKeyHex: string): Promise<string | null> {
	const signature = hexToBytes(request.headers.get("X-Signature-Ed25519") ?? "", 64);
	const timestamp = request.headers.get("X-Signature-Timestamp");
	const body = await request.text();

	if (!signature || !timestamp) {
		return null;
	}

	const key = await importPublicKey(publicKeyHex);

	if (!key) {
		console.error("DISCORD_PUBLIC_KEY is not a valid Ed25519 public key (expected 64 hex characters)");

		return null;
	}

	const valid = await crypto.subtle.verify("Ed25519", key, signature, encoder.encode(timestamp + body)).catch(() => false);

	return valid ? body : null;
}
