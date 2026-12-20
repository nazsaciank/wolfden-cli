import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";

const FORBIDDEN = /[&=?\s#]/;

/** 32 bytes aleatorios en base64url (43 caracteres). */
export function generateState(): string {
	return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function fragment(parts: string[]): string {
	for (const part of parts) {
		if (part.length === 0 || FORBIDDEN.test(part)) throw new Error("Componente inválido para el enlace de vínculo.");
	}
	return parts.join(".");
}

/** `<server>/link#<CODE>.<k>.<port>.<state>`: el código va sin guion y todo en el fragmento. */
export function buildLinkUrl(server: string, code: string, keyId: string, port: number, state: string): string {
	return `${server}/link#${fragment([code.replaceAll("-", ""), keyId, String(port), state])}`;
}

/** Enlace para copiar a mano: sin puerto ni state. */
export function buildPrintedLinkUrl(server: string, code: string, keyId: string): string {
	return `${server}/link#${fragment([code.replaceAll("-", ""), keyId])}`;
}
