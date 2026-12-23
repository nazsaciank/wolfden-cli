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

describe("cliente de corridas", () => {
	function capture() {
		const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
		const api = createApiClient({
			server: "https://vault.example.com",
			bearer: "wfd_acc_x",
			fetcher: async (url, init) => {
				seen.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body as string | undefined });
				return ok({});
			},
		});
		return { api, seen };
	}
	const SECRET = "wfd_run_secreto";

	test("runGet manda el secreto sólo en x-wolfden-run, nunca en la URL", async () => {
		const { api, seen } = capture();
		await api.runGet("RUNUID123456", SECRET);
		expect(seen[0].url).toBe("https://vault.example.com/api/v1/runs/RUNUID123456");
		expect(seen[0].method).toBe("GET");
		expect(seen[0].headers["x-wolfden-run"]).toBe(SECRET);
		expect(seen[0].url.includes(SECRET)).toBe(false);
		expect(seen[0].headers["x-wolfden-client"]).toBe(`cli/${CLI_VERSION}`);
		expect(seen[0].headers.Authorization).toBe("Bearer wfd_acc_x");
	});

	test("runCreate y runsList", async () => {
		const { api, seen } = capture();
		await api.runCreate({ itemUid: "ITEMITEM0001", kind: "rotate", runPublicKey: "p", runKeyId: "k", runAuthHash: "h" });
		await api.runsList("a b/c");
		await api.runsList();
		expect(seen[0].url).toBe("https://vault.example.com/api/v1/runs");
		expect(seen[0].method).toBe("POST");
		expect(seen[1].url).toBe("https://vault.example.com/api/v1/runs?item=a%20b%2Fc");
		expect(seen[2].url).toBe("https://vault.example.com/api/v1/runs");
	});

	test("pending, report y promote van por POST con el header", async () => {
		const { api, seen } = capture();
		await api.runPending("RUNUID123456", SECRET, { ciphertext: "c", newVersion: 2, keyEpoch: 1, bits: null, weak: false });
		await api.runReport("RUNUID123456", SECRET, { step: "abort" });
		await api.runPromote("RUNUID123456", SECRET);
		expect(seen.map((call) => call.url.replace("https://vault.example.com/api/v1/runs/RUNUID123456", ""))).toEqual(["/pending", "/report", "/promote"]);
		for (const call of seen) {
			expect(call.method).toBe("POST");
			expect(call.headers["x-wolfden-run"]).toBe(SECRET);
			expect(call.url.includes(SECRET)).toBe(false);
		}
	});
});

describe("describeApiError con corridas", () => {
	const make = (code: string) => describeApiError(new ApiError({ code, message: "x", status: 409 }));

	test("traduce los códigos de corridas", () => {
		expect(make("RUN_ALREADY_OPEN").message).toContain("Otra máquina tiene una corrida abierta sobre ese secret");
		expect(make("ITEM_ROTATION_IN_PROGRESS").message).toContain("wolfden runs");
		expect(make("RUN_EXPIRED").message).toContain("El pedido venció");
		for (const code of ["RUN_STATE_CONFLICT", "ROTATION_CONFIG_INVALID", "ITEM_VERSION_NOT_FOUND"]) {
			expect(make(code).message).not.toContain("Error del servidor");
			expect(make(code).message).not.toContain(code);
		}
	});
});
