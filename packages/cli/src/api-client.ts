import { CLIENT_HEADER } from "@wolfden-vault/core/protocol/constants";
import type {
	ItemsResult,
	LinkConfirmBody,
	LinkConfirmResult,
	LinkInitResult,
	LinkStartBody,
	LinkStartResult,
	LinkStatusResult,
	MeResult,
	OidcExchangeBody,
	OidcExchangeResult,
	RevealResult,
} from "@wolfden-vault/core/protocol/api";
import { sanitizeTerminalText } from "./core/sanitize.ts";
import { CLI_VERSION } from "./version.ts";

/** Cliente HTTP tipado de `/api/v1`. `ApiError` es sólo del CLI: el server usa `Exception`. */
export const REQUEST_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
	readonly code: string;
	readonly status: number;
	readonly minVersion?: string;
	readonly retryAfterMs?: number;

	constructor(input: { code: string; message: string; status: number; minVersion?: string; retryAfterMs?: number }) {
		super(input.message);
		this.name = "ApiError";
		this.code = input.code;
		this.status = input.status;
		this.minVersion = input.minVersion;
		this.retryAfterMs = input.retryAfterMs;
	}
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

type ApiEnvelope = { ok: true; data: unknown } | { ok: false; error: { code?: string; message?: string; minVersion?: string; retryAfterMs?: number } };

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient(input: { server: string; bearer?: string; fetcher?: Fetcher }) {
	const fetcher: Fetcher = input.fetcher ?? ((url, init) => fetch(url, init));
	const base = `${input.server.replace(/\/+$/, "")}/api/v1`;

	async function request<T>(method: "GET" | "POST", path: string, body?: unknown, bearerOverride?: string): Promise<T> {
		const headers: Record<string, string> = { [CLIENT_HEADER]: `cli/${CLI_VERSION}`, Accept: "application/json" };
		const bearer = bearerOverride ?? input.bearer;
		if (bearer) headers.Authorization = `Bearer ${bearer}`;
		if (body !== undefined) headers["Content-Type"] = "application/json";

		let response: Response;
		try {
			// Nunca se sigue una redirección: llevaría el pedido (y el JWT de OIDC del body) a otro origen, incluso a http.
			response = await fetcher(`${base}${path}`, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
				redirect: "manual",
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch {
			throw new ApiError({ code: "NETWORK_ERROR", message: "No se pudo conectar con el servidor.", status: 0 });
		}
		if (response.status >= 300 && response.status < 400) {
			throw new ApiError({ code: "REDIRECT_REFUSED", message: "El servidor respondió con una redirección.", status: response.status });
		}

		let envelope: ApiEnvelope | null = null;
		try {
			envelope = (await response.json()) as ApiEnvelope;
		} catch {
			envelope = null;
		}
		if (!envelope || typeof envelope !== "object") {
			throw new ApiError({ code: "BAD_RESPONSE", message: "Respuesta inesperada del servidor.", status: response.status });
		}
		if (envelope.ok === true) return envelope.data as T;
		const error = envelope.error ?? {};
		// Nada de lo que manda el server llega crudo a la terminal: el `message` se descarta y el código se sanitiza.
		const code = sanitizeTerminalText(typeof error.code === "string" ? error.code : "BAD_RESPONSE", 64);
		throw new ApiError({
			code,
			message: `Error del servidor (${code}).`,
			status: response.status,
			minVersion: typeof error.minVersion === "string" ? sanitizeTerminalText(error.minVersion, 32) : undefined,
			retryAfterMs: typeof error.retryAfterMs === "number" && Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : undefined,
		});
	}

	return {
		status: () => request<{ apiVersion: number; minCliVersion: string }>("GET", "/status"),
		linkInit: () => request<LinkInitResult>("POST", "/link/init"),
		linkStart: (body: LinkStartBody, replaceBearer?: string) => request<LinkStartResult>("POST", "/link/start", body, replaceBearer),
		linkStatus: () => request<LinkStatusResult>("GET", "/link/status"),
		linkConfirm: (body: LinkConfirmBody) => request<LinkConfirmResult>("POST", "/link/confirm", body),
		exchangeOidc: (body: OidcExchangeBody) => request<OidcExchangeResult>("POST", "/auth/oidc", body),
		me: () => request<MeResult>("GET", "/me"),
		items: () => request<ItemsResult>("GET", "/items"),
		reveal: (itemUids: string[]) => request<RevealResult>("POST", "/items/reveal", { itemUids }),
	};
}
