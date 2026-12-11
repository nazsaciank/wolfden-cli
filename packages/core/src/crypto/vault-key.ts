import { randomBytes, toBase64Url } from "./encoding.ts";
import { importAesKey, openSymmetric, sealSymmetric } from "./envelope.ts";
import { aad, hkdfInfo } from "./labels.ts";
import { sealToPublicKey } from "./seal.ts";

export function generateVaultKey(): Uint8Array {
	return randomBytes(32);
}

/** Identificador público del vault: 16 B aleatorios en base64url (22 chars) */
export function generateVaultId(): string {
	return toBase64Url(randomBytes(16));
}

export function importVaultKey(raw: Uint8Array): Promise<CryptoKey> {
	return importAesKey(raw, false);
}

export function wrapVaultKey(kek: CryptoKey, raw: Uint8Array, aadBytes: Uint8Array): Promise<string> {
	return sealSymmetric(kek, raw, aadBytes);
}

/** El raw devuelto es transitorio: el caller lo importa y lo pisa con fill(0) */
export function unwrapVaultKey(kek: CryptoKey, envelope: string, aadBytes: Uint8Array): Promise<Uint8Array> {
	return openSymmetric(kek, envelope, aadBytes);
}

/** La salida PRF ya es de alta entropía: HKDF sin salt, con la etiqueta de separación de dominio */
export async function derivePasskeyWrapKey(prfOutput: Uint8Array): Promise<CryptoKey> {
	const base = await globalThis.crypto.subtle.importKey("raw", prfOutput as BufferSource, "HKDF", false, ["deriveKey"]);
	return globalThis.crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0) as BufferSource, info: hkdfInfo("passkey-wrap") as BufferSource },
		base,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

export function sealVaultKeyForRescue(rescuePublicRaw: Uint8Array, raw: Uint8Array, vaultId: string): Promise<string> {
	return sealToPublicKey(rescuePublicRaw, raw, aad.rescueWrap(vaultId));
}
