import { describe, expect, test } from "bun:test";
import { ApiError, createApiClient } from "./api-client.ts";
import { CLI_VERSION } from "./version.ts";
import { describeApiError } from "./session.ts";
import { fail, ok } from "./testing/session.ts";

describe("createApiClient", () => {
	test("manda el header del cliente y el bearer, y devuelve .data", async () => {
		const seen: { url: string; headers: Record<string, string> }[] = [];
		const api = createApiClient({
			server: "https://vault.example.com/",
			bearer: "wfd_acc_x",
			fetcher: async (url, init) => {
				seen.push({ url, headers: init.headers as Record<string, string> });
				return ok({ apiVersion: 1, minCliVersion: "1.0.0" });
			},
		});
		const result = await api.status();
		expect(result.minCliVersion).toBe("1.0.0");
		expect(seen[0].url).toBe("https://vault.example.com/api/v1/status");
		expect(seen[0].headers["x-wolfden-client"]).toBe(`cli/${CLI_VERSION}`);
		expect(seen[0].headers.Authorization).toBe("Bearer wfd_acc_x");
	});

	test("sin bearer no manda Authorization", async () => {
		let headers: Record<string, string> = {};
		const api = createApiClient({
			server: "https://vault.example.com",
			fetcher: async (_url, init) => {
				headers = init.headers as Record<string, string>;
				return ok({});
			},
		});
		await api.status();
		expect(headers.Authorization).toBeUndefined();
	});

	test("{ ok: false } se convierte en ApiError con code, status, minVersion y retryAfterMs", async () => {
		const api = createApiClient({ server: "https://vault.example.com", fetcher: async () => fail("CLI_OUTDATED", 426, { minVersion: "2.0.0", retryAfterMs: 5000 }) });
		let error: unknown;
		try {
			await api.me();
		} catch (caught) {
			error = caught;
		}
		expect(error instanceof ApiError).toBe(true);
		const apiError = error as ApiError;
		expect(apiError.code).toBe("CLI_OUTDATED");
		expect(apiError.status).toBe(426);
		expect(apiError.minVersion).toBe("2.0.0");
		expect(apiError.retryAfterMs).toBe(5000);
	});

	test("nunca sigue redirecciones: pide redirect manual y un 3xx es REDIRECT_REFUSED", async () => {
		const seen: RequestInit[] = [];
		const api = createApiClient({
			server: "https://vault.example.com",
			fetcher: async (_url, init) => {
				seen.push(init);
				return new Response(null, { status: 307, headers: { location: "http://evil.example.com/api/v1/auth/oidc" } });
			},
		});
		let error: unknown;
		try {
			await api.exchangeOidc({ machineUid: "AAAAAAAAAAAA", jwt: "JWT" });
		} catch (caught) {
			error = caught;
		}
		expect(seen[0].redirect).toBe("manual");
		expect((error as ApiError).code).toBe("REDIRECT_REFUSED");
		expect(describeApiError(error).message).toContain("redirección");
	});

	test("un fallo de red o una respuesta que no es JSON también son ApiError", async () => {
		const down = createApiClient({
			server: "https://vault.example.com",
			fetcher: async () => {
				throw new Error("boom");
			},
		});
		let code = "";
		try {
			await down.me();
		} catch (error) {
			code = (error as ApiError).code;
		}
		expect(code).toBe("NETWORK_ERROR");

		const html = createApiClient({ server: "https://vault.example.com", fetcher: async () => new Response("<html>", { status: 502 }) });
		try {
			await html.me();
		} catch (error) {
			code = (error as ApiError).code;
		}
		expect(code).toBe("BAD_RESPONSE");
	});
});
