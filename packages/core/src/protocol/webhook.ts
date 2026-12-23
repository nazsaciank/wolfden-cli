import { utf8Encode } from "../crypto/encoding.ts";

export const WEBHOOK_HEADERS = {
	timestamp: "X-Wolfden-Timestamp",
	signature: "X-Wolfden-Signature",
	eventId: "X-Wolfden-Event-Id",
} as const;

export const WEBHOOK_TOLERANCE_SECONDS = 300;
export const WEBHOOK_SIGNATURE_SCHEME = "v1";

const HEX_SIGNATURE = /^[0-9a-f]{64}$/;
const DECIMAL_INTEGER = /^\d{1,15}$/;

export type RotationEvent = {
	event: "item.rotated";
	id: string;
	item: { uid: string };
	revision: number;
	occurredAt: string;
};

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array {
	const bytes = new Uint8Array(value.length / 2);
	for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
	return bytes;
}

function importKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
	return globalThis.crypto.subtle.importKey("raw", utf8Encode(secret) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

function signedPayload(timestampSeconds: number | string, rawBody: string): BufferSource {
	return utf8Encode(`${timestampSeconds}.${rawBody}`) as BufferSource;
}

export async function signWebhook(secret: string, timestampSeconds: number, rawBody: string): Promise<string> {
	const key = await importKey(secret, "sign");
	const mac = await globalThis.crypto.subtle.sign("HMAC", key, signedPayload(timestampSeconds, rawBody));
	return `${WEBHOOK_SIGNATURE_SCHEME}=${toHex(new Uint8Array(mac))}`;
}

/**
 * Verifica la cabecera de firma. La tolerancia de tiempo (300 s por defecto) hace que un aviso capturado no se pueda repetir más tarde.
 * Nunca tira: cualquier cabecera ausente o malformada da false. La comparación es de tiempo constante (`subtle.verify`).
 */
export async function verifyWebhookSignature(input: {
	secret: string;
	timestamp: string | null;
	signature: string | null;
	rawBody: string;
	nowSeconds?: number;
	toleranceSeconds?: number;
}): Promise<boolean> {
	try {
		if (!input.timestamp || !input.signature || !DECIMAL_INTEGER.test(input.timestamp)) return false;
		const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
		const tolerance = input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
		if (Math.abs(now - Number(input.timestamp)) > tolerance) return false;

		const key = await importKey(input.secret, "verify");
		const data = signedPayload(input.timestamp, input.rawBody);
		for (const part of input.signature.split(",")) {
			const separator = part.indexOf("=");
			if (separator < 0) continue;
			if (part.slice(0, separator).trim() !== WEBHOOK_SIGNATURE_SCHEME) continue;
			const hex = part.slice(separator + 1).trim();
			if (!HEX_SIGNATURE.test(hex)) continue;
			if (await globalThis.crypto.subtle.verify("HMAC", key, fromHex(hex) as BufferSource, data)) return true;
		}
		return false;
	} catch {
		return false;
	}
}

export function buildRotationEvent(input: { runUid: string; itemUid: string; revision: number; occurredAt: Date }): { body: RotationEvent; rawBody: string } {
	const body: RotationEvent = {
		event: "item.rotated",
		id: input.runUid,
		item: { uid: input.itemUid },
		revision: input.revision,
		occurredAt: input.occurredAt.toISOString(),
	};
	return { body, rawBody: JSON.stringify(body) };
}
