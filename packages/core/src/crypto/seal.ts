import { decodeAuthenticatedEnvelope, deriveAuthenticatedKey } from "../internal/authenticated-seal.ts";
import { CoreError } from "./errors.ts";
import { concatBytes, fromBase64Url, toBase64Url } from "./encoding.ts";
import { openSymmetric, sealSymmetric } from "./envelope.ts";
import { generateUserKeyPair, importPublicKey } from "./keypair.ts";
import { hkdfInfo } from "./labels.ts";

export const SEALED_PATTERN = /^v1\.[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;

const decryptError = () => new CoreError("VAULT_DECRYPT_ERROR", 422);

/** ECDH + HKDF(salt = efímera || destinatario, info = seal) → clave AES-GCM de un solo uso */
async function deriveSealKey(privateKey: CryptoKey, peerPublic: CryptoKey, ephRaw: Uint8Array, recipientRaw: Uint8Array): Promise<CryptoKey> {
	const shared = await globalThis.crypto.subtle.deriveBits({ name: "ECDH", public: peerPublic }, privateKey, 256);
	const hkdfKey = await globalThis.crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
	return globalThis.crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: concatBytes(ephRaw, recipientRaw) as BufferSource, info: hkdfInfo("seal") as BufferSource },
		hkdfKey,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

/** Sellado ANÓNIMO (v1): sólo para el `rescueWrap`. Las copias entre usuarios se sellan con `sealItemKey` de `@wolfden-vault/core/seal`. */
export async function sealToPublicKey(recipientRaw: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<string> {
	const recipient = await importPublicKey(recipientRaw);
	const eph = await generateUserKeyPair();
	const key = await deriveSealKey(eph.privateKey, recipient, eph.publicKeyRaw, recipientRaw);
	const [, iv, ct] = (await sealSymmetric(key, plaintext, aad)).split(".");
	return `v1.${toBase64Url(eph.publicKeyRaw)}.${iv}.${ct}`;
}

export async function openSealed(privateKey: CryptoKey, recipientRaw: Uint8Array, sealed: string, aad: Uint8Array): Promise<Uint8Array> {
	try {
		if (!SEALED_PATTERN.test(sealed)) throw decryptError();
		const [, ephPart, iv, ct] = sealed.split(".");
		const ephRaw = fromBase64Url(ephPart);
		const key = await deriveSealKey(privateKey, await importPublicKey(ephRaw), ephRaw, recipientRaw);
		return await openSymmetric(key, `v1.${iv}.${ct}`, aad);
	} catch {
		throw decryptError();
	}
}

export const SEALED_AUTH_PATTERN = /^v2\.[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;

export async function openAuthenticated(privateKey: CryptoKey, ownRaw: Uint8Array, senderRaw: Uint8Array, sealed: string, aad: Uint8Array): Promise<Uint8Array> {
	try {
		if (!SEALED_AUTH_PATTERN.test(sealed)) throw decryptError();
		const { ephRaw, symmetricEnvelope } = decodeAuthenticatedEnvelope(sealed);
		const [eph, sender] = await Promise.all([importPublicKey(ephRaw), importPublicKey(senderRaw)]);
		const key = await deriveAuthenticatedKey({ privateKey, peer: eph }, { privateKey, peer: sender }, ephRaw, ownRaw, senderRaw);
		return await openSymmetric(key, symmetricEnvelope, aad);
	} catch {
		throw decryptError();
	}
}
