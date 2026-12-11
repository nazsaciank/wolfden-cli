import { concatBytes, fromBase64Url, toBase64Url } from "../crypto/encoding.ts";
import { hkdfInfo } from "../crypto/labels.ts";

/** ikm = ECDH(a, destinatario) || ECDH(b, par); salt ata efímera, destinatario y remitente */
export async function deriveAuthenticatedKey(
	first: { privateKey: CryptoKey; peer: CryptoKey },
	second: { privateKey: CryptoKey; peer: CryptoKey },
	ephRaw: Uint8Array,
	recipientRaw: Uint8Array,
	senderRaw: Uint8Array,
): Promise<CryptoKey> {
	const [a, b] = await Promise.all([
		globalThis.crypto.subtle.deriveBits({ name: "ECDH", public: first.peer }, first.privateKey, 256),
		globalThis.crypto.subtle.deriveBits({ name: "ECDH", public: second.peer }, second.privateKey, 256),
	]);
	const hkdfKey = await globalThis.crypto.subtle.importKey("raw", concatBytes(new Uint8Array(a), new Uint8Array(b)) as BufferSource, "HKDF", false, ["deriveKey"]);
	return globalThis.crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: concatBytes(ephRaw, recipientRaw, senderRaw) as BufferSource, info: hkdfInfo("seal-auth") as BufferSource },
		hkdfKey,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

/** `symmetricEnvelope` es la salida de `sealSymmetric` (`v1.<iv>.<ct>`); el formato `v2.` le antepone la efímera. */
export function encodeAuthenticatedEnvelope(ephRaw: Uint8Array, symmetricEnvelope: string): string {
	const [, iv, ct] = symmetricEnvelope.split(".");
	return `v2.${toBase64Url(ephRaw)}.${iv}.${ct}`;
}

/** Parte un `v2.<eph>.<iv>.<ct>` ya validado por patrón y devuelve la efímera y el sobre simétrico. */
export function decodeAuthenticatedEnvelope(sealed: string): { ephRaw: Uint8Array; symmetricEnvelope: string } {
	const [, ephPart, iv, ct] = sealed.split(".");
	return { ephRaw: fromBase64Url(ephPart), symmetricEnvelope: `v1.${iv}.${ct}` };
}
