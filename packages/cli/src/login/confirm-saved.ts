import type { LinkConfirmResult } from "@wolfden-vault/core/protocol/api";
import { ApiError, type ApiClient } from "../api-client.ts";

/** Cuánto se reintenta `link/confirm saved` desde el primer envío: el server lo resuelve igual aunque llegue tarde o repetido. */
export const SAVED_RETRY_WINDOW_MS = 5 * 60_000;
export const SAVED_RETRY_INITIAL_MS = 1_000;
export const SAVED_RETRY_MAX_MS = 30_000;

export type SavedConfirmation =
	| { kind: "saved"; result: Extract<LinkConfirmResult, { outcome: "saved" }> }
	/** Respuesta definitiva: la máquina nueva no quedó activa (409) o su credencial está muerta (401). Deshacer es seguro. */
	| { kind: "undo"; verifyPrevious: boolean }
	| { kind: "outdated"; error: ApiError }
	/** Sin respuesta definitiva: la máquina pudo quedar activa y la anterior revocada, así que no se toca nada. */
	| { kind: "unresolved" };

export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };

const isRetryable = (error: ApiError) => error.code === "NETWORK_ERROR" || error.status === 429 || error.status >= 500;

/**
 * Manda `saved` hasta tener una respuesta definitiva. Reintenta errores de red, 5xx y 429 (respetando `retryAfterMs`) con espera exponencial
 * durante `SAVED_RETRY_WINDOW_MS`. Cualquier otra respuesta que no sea 200, 409 `MACHINE_LINK_INVALID`, 401 de credencial o 426 queda sin resolver.
 */
export async function confirmSaved(api: ApiClient, clock: Clock): Promise<SavedConfirmation> {
	const deadline = clock.now() + SAVED_RETRY_WINDOW_MS;
	let backoff = SAVED_RETRY_INITIAL_MS;
	for (;;) {
		let failure: unknown;
		try {
			const answer = await api.linkConfirm({ outcome: "saved" });
			return answer.outcome === "saved" ? { kind: "saved", result: answer } : { kind: "unresolved" };
		} catch (error) {
			failure = error;
		}
		if (!(failure instanceof ApiError)) return { kind: "unresolved" };
		if (failure.status === 426 || failure.code === "CLI_OUTDATED") return { kind: "outdated", error: failure };
		if (failure.status === 409 && failure.code === "MACHINE_LINK_INVALID") return { kind: "undo", verifyPrevious: false };
		if (failure.status === 401 && (failure.code === "MACHINE_AUTH_INVALID" || failure.code === "MACHINE_REVOKED")) return { kind: "undo", verifyPrevious: true };
		if (!isRetryable(failure)) return { kind: "unresolved" };

		const remaining = deadline - clock.now();
		const retryAfter = failure.status === 429 ? Math.max(0, failure.retryAfterMs ?? 0) : 0;
		if (remaining <= 0 || retryAfter > remaining) return { kind: "unresolved" };
		await clock.sleep(Math.min(Math.max(backoff, retryAfter), remaining));
		backoff = Math.min(backoff * 2, SAVED_RETRY_MAX_MS);
	}
}
