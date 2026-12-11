import { Exception } from "@/services/exception";

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

const decryptError = () => new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });

export function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array {
	if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) throw decryptError();
	try {
		const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		throw decryptError();
	}
}

export function utf8Encode(value: string): Uint8Array {
	return new TextEncoder().encode(value);
}

export function utf8Decode(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export function randomBytes(length: number): Uint8Array {
	return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

/** NFKC para que la misma password tipeada en distintos teclados/SO derive la misma clave */
export function normalizePassword(password: string): Uint8Array {
	return utf8Encode(password.normalize("NFKC"));
}
