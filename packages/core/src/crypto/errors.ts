export const CORE_ERROR_CODES = ["VAULT_DECRYPT_ERROR", "INVALID_REQUEST_BODY", "KDF_TOO_WEAK"] as const;
export type CoreErrorCode = (typeof CORE_ERROR_CODES)[number];

/** Error de la cripto: sólo `code` y `status`, nunca datos de entrada. El consumidor decide cómo mostrarlo. */
export class CoreError extends Error {
	readonly code: CoreErrorCode;
	readonly status: number;

	constructor(code: CoreErrorCode, status: number) {
		super(code);
		this.name = "CoreError";
		this.code = code;
		this.status = status;
	}
}

/** Reconoce también por `name` y `code`: una instancia de otra copia del paquete o un objeto serializado cuentan igual. */
export function isCoreError(error: unknown): error is CoreError {
	if (error instanceof CoreError) return true;
	if (typeof error !== "object" || error === null) return false;
	const candidate = error as { name?: unknown; code?: unknown };
	return candidate.name === "CoreError" && typeof candidate.code === "string" && (CORE_ERROR_CODES as readonly string[]).includes(candidate.code);
}
