/** SHA-256("wolfden-vault/v1/prf-salt"), literal para que cambiar la etiqueta no cambie el salt en silencio */
export const PRF_SALT = new Uint8Array([
	0x20, 0x08, 0x27, 0x30, 0x08, 0xab, 0x52, 0x28, 0xe1, 0xb4, 0xac, 0xf1, 0xb1, 0xc4, 0x11, 0x3a, 0xd9, 0x30, 0xbc, 0x96, 0x71, 0xc0, 0x18, 0xe0, 0x33, 0x53, 0xdb, 0x2b, 0x84,
	0x03, 0xe8, 0x5e,
]);

/** Agrega la evaluación PRF a las opciones WebAuthn sin mutar el input */
export function withPrfEval<T extends { extensions?: Record<string, unknown> }>(options: T): T {
	return { ...options, extensions: { ...options.extensions, prf: { eval: { first: PRF_SALT } } } };
}

/**
 * Separa la salida PRF de la respuesta WebAuthn. El output PRF nunca se serializa hacia una server action (Pitfall 2):
 * la respuesta devuelta ya no lleva `prf` en `clientExtensionResults`.
 */
export function extractPrfOutput<T extends { clientExtensionResults?: Record<string, unknown> }>(response: T): { response: T; prfOutput: Uint8Array | null } {
	const results = response.clientExtensionResults;
	if (!results || !("prf" in results)) return { response, prfOutput: null };
	const { prf, ...rest } = results;
	const first = (prf as { results?: { first?: unknown } } | undefined)?.results?.first;
	let prfOutput: Uint8Array | null = null;
	if (first instanceof ArrayBuffer) prfOutput = new Uint8Array(first.slice(0));
	else if (ArrayBuffer.isView(first)) prfOutput = new Uint8Array(first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength));
	return { response: { ...response, clientExtensionResults: rest }, prfOutput };
}
