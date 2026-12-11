import { fromBase64Url, randomBytes, toBase64Url, utf8Decode, utf8Encode } from "@/services/vault-crypto/encoding";

import { CREDENTIAL_PREFIX, LINK_CODE_ALPHABET, LINK_CODE_LENGTH } from "../constants/api";
import type { MachineCredential } from "../types/machine";

/**
 * la mitad de acceso autentica (el server guarda su sha256); la de llave abre la privada y el server nunca la ve.
 * El prefijo `wfd_` permite reglas de detección de secrets propias. Isomórfico: sin `node:*`.
 */
const SECRET_LENGTH = 32;
const SECRET_B64_LENGTH = 43;
const MACHINE_UID_PATTERN = /^[A-Za-z0-9_-]{12}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeDecode(value: string): Uint8Array | null {
	if (!B64URL.test(value)) return null;
	try {
		return fromBase64Url(value);
	} catch {
		return null;
	}
}

export function generateAccessHalf(): string {
	return CREDENTIAL_PREFIX.access + toBase64Url(randomBytes(SECRET_LENGTH));
}

export function parseAccessHalf(value: string): Uint8Array | null {
	if (typeof value !== "string" || !value.startsWith(CREDENTIAL_PREFIX.access)) return null;
	const body = value.slice(CREDENTIAL_PREFIX.access.length);
	if (body.length !== SECRET_B64_LENGTH) return null;
	const bytes = safeDecode(body);
	return bytes && bytes.length === SECRET_LENGTH ? bytes : null;
}

export async function hashAccessHalf(value: string): Promise<string | null> {
	const bytes = parseAccessHalf(value);
	return bytes ? toHex(await sha256(bytes)) : null;
}

async function keyChecksum(machineUid: string, ownerKeyId: string, secretB64: string): Promise<string> {
	return toBase64Url(await sha256(utf8Encode(`${machineUid}.${ownerKeyId}.${secretB64}`))).slice(0, 4);
}

export async function formatKeyHalf(input: { machineUid: string; ownerKeyId: string; secret: Uint8Array }): Promise<string> {
	const secretB64 = toBase64Url(input.secret);
	const checksum = await keyChecksum(input.machineUid, input.ownerKeyId, secretB64);
	return `${CREDENTIAL_PREFIX.key}${input.machineUid}.${input.ownerKeyId}.${secretB64}.${checksum}`;
}

export async function parseKeyHalf(value: string): Promise<{ machineUid: string; ownerKeyId: string; secret: Uint8Array } | null> {
	if (typeof value !== "string" || !value.startsWith(CREDENTIAL_PREFIX.key)) return null;
	const parts = value.slice(CREDENTIAL_PREFIX.key.length).split(".");
	if (parts.length !== 4) return null;
	const [machineUid, ownerKeyId, secretB64, checksum] = parts;
	if (!MACHINE_UID_PATTERN.test(machineUid) || !ownerKeyId || !B64URL.test(ownerKeyId)) return null;
	if (secretB64.length !== SECRET_B64_LENGTH) return null;
	const secret = safeDecode(secretB64);
	if (!secret || secret.length !== SECRET_LENGTH) return null;
	if ((await keyChecksum(machineUid, ownerKeyId, secretB64)) !== checksum) return null;
	return { machineUid, ownerKeyId, secret };
}

export function formatCredential(credential: MachineCredential): string {
	return CREDENTIAL_PREFIX.credential + toBase64Url(utf8Encode(JSON.stringify(credential)));
}

export function parseCredential(value: string): MachineCredential | null {
	if (typeof value !== "string" || !value.startsWith(CREDENTIAL_PREFIX.credential)) return null;
	const bytes = safeDecode(value.slice(CREDENTIAL_PREFIX.credential.length));
	if (!bytes) return null;
	try {
		const data: unknown = JSON.parse(utf8Decode(bytes));
		if (!data || typeof data !== "object") return null;
		const c = data as Record<string, unknown>;
		if (c.v !== 1) return null;
		for (const field of ["server", "machineUid", "ownerUid", "access", "key"] as const) {
			if (typeof c[field] !== "string" || !c[field]) return null;
		}
		return { v: 1, server: c.server as string, machineUid: c.machineUid as string, ownerUid: c.ownerUid as string, access: c.access as string, key: c.key as string };
	} catch {
		return null;
	}
}

/** 8 caracteres del alfabeto sin ambiguos, con rechazo uniforme para que los 31 símbolos queden equiprobables. */
export function generateLinkCode(): string {
	const limit = 256 - (256 % LINK_CODE_ALPHABET.length);
	let code = "";
	while (code.length < LINK_CODE_LENGTH) {
		for (const byte of randomBytes(16)) {
			if (byte >= limit) continue;
			code += LINK_CODE_ALPHABET[byte % LINK_CODE_ALPHABET.length];
			if (code.length === LINK_CODE_LENGTH) break;
		}
	}
	return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function normalizeLinkCode(input: string): string | null {
	if (typeof input !== "string") return null;
	const normalized = input.toUpperCase().replace(/[\s-]/g, "");
	if (normalized.length !== LINK_CODE_LENGTH) return null;
	for (const char of normalized) if (!LINK_CODE_ALPHABET.includes(char)) return null;
	return normalized;
}

export async function hashLinkCode(code: string): Promise<string> {
	return toHex(await sha256(utf8Encode(code)));
}
