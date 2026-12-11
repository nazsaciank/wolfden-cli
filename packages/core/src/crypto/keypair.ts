import { Exception } from "@/services/exception";
import { toBase64Url } from "./encoding";
import { openSymmetric, sealSymmetric } from "./envelope";
import { aad } from "./labels";

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

const decryptError = () => new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });

/** La privada nace extraíble sólo para exportarla una vez (PKCS8) y envolverla; al desenvolverla ya no lo es */
export async function generateUserKeyPair(): Promise<{ publicKeyRaw: Uint8Array; privateKey: CryptoKey }> {
	const pair = await globalThis.crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
	const publicKeyRaw = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
	return { publicKeyRaw, privateKey: pair.privateKey };
}

export async function importPublicKey(raw: Uint8Array): Promise<CryptoKey> {
	try {
		return await globalThis.crypto.subtle.importKey("raw", raw as BufferSource, ECDH, true, []);
	} catch {
		throw decryptError();
	}
}

export async function importPrivateKey(pkcs8: Uint8Array, extractable = false): Promise<CryptoKey> {
	try {
		return await globalThis.crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, ECDH, extractable, ["deriveBits"]);
	} catch {
		throw decryptError();
	}
}

async function sha256(raw: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", raw as BufferSource));
}

export async function publicKeyId(raw: Uint8Array): Promise<string> {
	return toBase64Url((await sha256(raw)).slice(0, 16));
}

export async function fingerprint(raw: Uint8Array): Promise<string> {
	const hex = Array.from((await sha256(raw)).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0"))
		.join("")
		.toUpperCase();
	return hex.match(/.{4}/g)!.join(" ");
}

export async function wrapPrivateKey(vaultKey: CryptoKey, privateKey: CryptoKey, vaultId: string): Promise<string> {
	const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", privateKey));
	return sealSymmetric(vaultKey, pkcs8, aad.privateKey(vaultId));
}

export async function unwrapPrivateKey(vaultKey: CryptoKey, envelope: string, vaultId: string): Promise<CryptoKey> {
	const pkcs8 = await openSymmetric(vaultKey, envelope, aad.privateKey(vaultId));
	return importPrivateKey(pkcs8, false);
}

