import { Exception } from "@/services/exception";
import { randomBytes, toBase64Url, utf8Encode } from "./encoding";
import { aad, hkdfInfo, type HkdfLabel } from "./labels";
import { unwrapVaultKey, wrapVaultKey } from "./vault-key";

export const RECOVERY_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const RECOVERY_CODE_LENGTH = 20;
export const RECOVERY_CODE_GROUP = 5;
const RECOVERY_CODE_COUNT = 10;

export function generateRecoveryCode(): string {
	const bytes = randomBytes(RECOVERY_CODE_LENGTH);
	let raw = "";
	for (const byte of bytes) raw += RECOVERY_CODE_ALPHABET[byte & 31];
	const groups: string[] = [];
	for (let i = 0; i < raw.length; i += RECOVERY_CODE_GROUP) groups.push(raw.slice(i, i + RECOVERY_CODE_GROUP));
	return groups.join("-");
}

/** 20 símbolos del alfabeto sin separadores y en mayúsculas, o null (los códigos legacy de 10 los maneja mfa) */
export function normalizeRecoveryCode(raw: string): string | null {
	const normalized = raw.replace(/[\s-]/g, "").toUpperCase();
	if (normalized.length !== RECOVERY_CODE_LENGTH) return null;
	for (const char of normalized) if (!RECOVERY_CODE_ALPHABET.includes(char)) return null;
	return normalized;
}

async function hkdfBase(normalized: string): Promise<CryptoKey> {
	return globalThis.crypto.subtle.importKey("raw", utf8Encode(normalized) as BufferSource, "HKDF", false, ["deriveBits", "deriveKey"]);
}

const params = (label: HkdfLabel) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0) as BufferSource, info: hkdfInfo(label) as BufferSource });

/** 100 bits de entropía: no se fuerzan offline, así que no hace falta Argon2. El proof va al server; la wrapKey nunca sale del cliente */
export async function deriveRecoveryMaterial(normalized: string): Promise<{ proof: string; wrapKey: CryptoKey }> {
	const base = await hkdfBase(normalized);
	const proof = toBase64Url(new Uint8Array(await globalThis.crypto.subtle.deriveBits(params("recovery-proof"), base, 256)));
	const wrapKey = await globalThis.crypto.subtle.deriveKey(params("recovery-wrap"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
	return { proof, wrapKey };
}

export async function generateRecoverySet(
	vaultRaw: Uint8Array,
	vaultId: string,
	count: number = RECOVERY_CODE_COUNT,
): Promise<{ codes: string[]; entries: { proof: string; wrap: string }[] }> {
	const unique = new Set<string>();
	while (unique.size < count) unique.add(generateRecoveryCode());
	const codes = [...unique];
	const entries = await Promise.all(
		codes.map(async (code) => {
			const { proof, wrapKey } = await deriveRecoveryMaterial(normalizeRecoveryCode(code)!);
			return { proof, wrap: await wrapVaultKey(wrapKey, vaultRaw, aad.recoveryWrap(vaultId)) };
		}),
	);
	return { codes, entries };
}

export async function openRecoveryWrap(code: string, wrap: string, vaultId: string): Promise<Uint8Array> {
	const normalized = normalizeRecoveryCode(code);
	if (!normalized) throw new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });
	const { wrapKey } = await deriveRecoveryMaterial(normalized);
	return unwrapVaultKey(wrapKey, wrap, aad.recoveryWrap(vaultId));
}
