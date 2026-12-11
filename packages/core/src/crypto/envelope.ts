import { Exception } from "@/services/exception";
import { fromBase64Url, randomBytes, toBase64Url } from "./encoding";

export const ENVELOPE_PATTERN = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/;

const IV_LENGTH = 12;

const decryptError = () => new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });

export async function importAesKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
	return globalThis.crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, extractable, ["encrypt", "decrypt"]);
}

/** El AAD es obligatorio: ata el ciphertext a su contexto y el IV es aleatorio por envelope (nunca reutilizar) */
export async function sealSymmetric(key: CryptoKey, plaintext: Uint8Array, aad: Uint8Array): Promise<string> {
	const iv = randomBytes(IV_LENGTH);
	const ciphertext = new Uint8Array(
		await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource }, key, plaintext as BufferSource),
	);
	return `v1.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

export async function openSymmetric(key: CryptoKey, envelope: string, aad: Uint8Array): Promise<Uint8Array> {
	try {
		if (!ENVELOPE_PATTERN.test(envelope)) throw decryptError();
		const [, ivPart, ctPart] = envelope.split(".");
		const iv = fromBase64Url(ivPart);
		const plaintext = await globalThis.crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource },
			key,
			fromBase64Url(ctPart) as BufferSource,
		);
		return new Uint8Array(plaintext);
	} catch {
		throw decryptError();
	}
}
