import { Exception } from "@/services/exception";
import { argon2idRaw } from "./argon2";
import { fromBase64Url, normalizePassword, randomBytes, toBase64Url } from "./encoding";
import { hkdfInfo } from "./labels";
import type { KdfParams } from "./types";

export const DEFAULT_KDF_PARAMS: Omit<KdfParams, "salt"> = { alg: "argon2id", v: 19, m: 65536, t: 3, p: 1 };
export const KDF_FLOOR = { m: 19456, t: 2 } as const;
export const KDF_CEILING = { m: 1048576, t: 10, p: 4 } as const;

export function createKdfParams(overrides: Partial<Omit<KdfParams, "alg" | "v" | "salt">> = {}): KdfParams {
	return { ...DEFAULT_KDF_PARAMS, ...overrides, salt: toBase64Url(randomBytes(16)) };
}

export function isKdfAboveFloor(params: Pick<KdfParams, "m" | "t">): boolean {
	return params.m >= KDF_FLOOR.m && params.t >= KDF_FLOOR.t;
}

/** El cliente lo aplica a lo que recibe del server: un server comprometido no puede rebajar el costo */
export function assertKdfFloor(params: Pick<KdfParams, "m" | "t">): void {
	if (!isKdfAboveFloor(params)) throw new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.kdfTooWeak" });
}

/** No aplica el piso: los tests usan parámetros bajos */
export async function deriveMasterKey(password: string, params: KdfParams): Promise<Uint8Array> {
	return argon2idRaw({ password: normalizePassword(password), salt: fromBase64Url(params.salt), m: params.m, t: params.t, p: params.p });
}

export async function splitMasterKey(masterKey: Uint8Array): Promise<{ authKey: string; kek: CryptoKey }> {
	const base = await globalThis.crypto.subtle.importKey("raw", masterKey as BufferSource, "HKDF", false, ["deriveBits", "deriveKey"]);
	const salt = new Uint8Array(0);
	const authBits = await globalThis.crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: hkdfInfo("auth") as BufferSource }, base, 256);
	const kek = await globalThis.crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: hkdfInfo("kek") as BufferSource }, base, { name: "AES-GCM", length: 256 }, false, [
		"encrypt",
		"decrypt",
	]);
	return { authKey: toBase64Url(new Uint8Array(authBits)), kek };
}
