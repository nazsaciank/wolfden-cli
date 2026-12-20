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

describe("link/confirm y reemplazo de credencial", () => {
	test("linkConfirm hace POST con el bearer de la máquina y el cuerpo exacto", async () => {
		const seen: { url: string; method?: string; auth?: string; body?: unknown }[] = [];
		const api = createApiClient({
			server: "https://vault.example.com",
			bearer: "wfd_acc_nueva",
			fetcher: async (url, init) => {
				seen.push({ url, method: init.method, auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(init.body as string) });
				return ok({ outcome: "saved", machine: { uid: "M", name: "n", kind: "laptop", expiresAt: "2027-01-01T00:00:00.000Z" }, itemCount: 3, groupCount: 2 });
			},
		});
		const saved = await api.linkConfirm({ outcome: "saved" });
		expect(saved).toEqual({ outcome: "saved", machine: { uid: "M", name: "n", kind: "laptop", expiresAt: "2027-01-01T00:00:00.000Z" }, itemCount: 3, groupCount: 2 });
		expect(seen[0]).toEqual({ url: "https://vault.example.com/api/v1/link/confirm", method: "POST", auth: "Bearer wfd_acc_nueva", body: { outcome: "saved" } });
	});

	test("linkConfirm aborted devuelve el resultado abortado", async () => {
		const api = createApiClient({ server: "https://vault.example.com", bearer: "x", fetcher: async () => ok({ outcome: "aborted" }) });
		expect(await api.linkConfirm({ outcome: "aborted" })).toEqual({ outcome: "aborted" });
	});

	test("linkStart con replaceBearer manda ese Authorization sólo en ese pedido; sin él no manda ninguno", async () => {
		const auths: (string | undefined)[] = [];
		const api = createApiClient({
			server: "https://vault.example.com",
			fetcher: async (_url, init) => {
				auths.push((init.headers as Record<string, string>).Authorization);
				return ok({ machineUid: "M", code: "ABCD-2345", expiresAt: "2099-01-01T00:00:00.000Z" });
			},
		});
		const body = { linkToken: "t" } as never;
		await api.linkStart(body, "wfd_acc_vieja");
		await api.linkStart(body);
		expect(auths).toEqual(["Bearer wfd_acc_vieja", undefined]);
	});
});
