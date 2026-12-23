import type { Fetcher } from "../api-client.ts";
import type { ProviderOutcome } from "./adapter.ts";

export const PROVIDER_TIMEOUT_MS = 15_000;
export const RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;
export const RETRY_AFTER_CAP_MS = 60_000;

const REJECTED_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

/**
 * 3xx es rechazo: seguir una redirección llevaría la password a otro origen. 5xx es ambiguo: no se sabe si el proveedor aplicó el cambio, y
 * reaplicar la misma password es idempotente.
 */
export function classifyStatus(status: number, headers: Headers): ProviderOutcome {
	if (status >= 200 && status < 300) return { outcome: "applied", reason: `http_${status}` };
	if (status >= 300 && status < 400) return { outcome: "rejected", reason: "redirect" };
	if (status === 429) {
		const seconds = Number(headers.get("retry-after"));
		const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RETRY_AFTER_CAP_MS) : undefined;
		return { outcome: "rateLimited", reason: "http_429", ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
	}
	if (REJECTED_STATUSES.has(status)) return { outcome: "rejected", reason: `http_${status}` };
	if (status >= 500) return { outcome: "ambiguous", reason: `http_${status}` };
	return { outcome: "rejected", reason: `http_${status}` };
}

export type ProviderResponse = { result: ProviderOutcome; response?: Response };

/** No lee el cuerpo: lo descarta salvo que el caller pida `keepBody` (sólo para el token de Atlas). */
export async function providerRequest(fetcher: Fetcher, url: string, init: RequestInit, options: { timeoutMs?: number; keepBody?: boolean } = {}): Promise<ProviderResponse> {
	const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), timeoutMs);
	});
	const controller = new AbortController();
	try {
		const raced = await Promise.race([fetcher(url, { ...init, redirect: "manual", signal: controller.signal }), timeout]);
		if (raced === "timeout") {
			controller.abort();
			return { result: { outcome: "ambiguous", reason: "timeout" } };
		}
		const result = classifyStatus(raced.status, raced.headers);
		if (!options.keepBody) void raced.body?.cancel().catch(() => undefined);
		return { result, response: raced };
	} catch {
		return { result: { outcome: "ambiguous", reason: "network" } };
	} finally {
		clearTimeout(timer);
	}
}

export type RetryOptions = {
	sleep?: (ms: number) => Promise<void>;
	random?: () => number;
};

/** Reintenta sólo `ambiguous` y `rateLimited`, a 1 s, 4 s y 15 s con ±20 % de variación. */
export async function withRetries(fn: () => Promise<ProviderOutcome>, options: RetryOptions = {}): Promise<ProviderOutcome> {
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const random = options.random ?? Math.random;
	let attempts = 0;
	for (;;) {
		attempts += 1;
		const result = await fn();
		const retriable = result.outcome === "ambiguous" || result.outcome === "rateLimited";
		const planned = RETRY_DELAYS_MS[attempts - 1];
		if (!retriable || planned === undefined) return { ...result, attempts };
		const jittered = Math.round(planned * (0.8 + random() * 0.4));
		const wait = result.outcome === "rateLimited" && result.retryAfterMs !== undefined ? Math.min(Math.max(jittered, result.retryAfterMs), RETRY_AFTER_CAP_MS) : jittered;
		await sleep(wait);
	}
}
