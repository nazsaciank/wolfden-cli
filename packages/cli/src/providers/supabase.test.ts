import { describe, expect, test } from "bun:test";
import { createFakeProviderFetcher } from "./fake-provider.test-utils.ts";
import { getProvider } from "./registry.ts";
import { supabaseAdapter } from "./supabase.ts";

const params = { projectRef: "abcdefghijklmnopqrst" };
const admin = { username: null, secret: "sbp_token" };

describe("supabase", () => {
	test("apply hace PATCH con la password", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([{ method: "PATCH", url: /\/v1\/projects\/abcdefghijklmnopqrst\/database\/password$/, respond: () => new Response("{}", { status: 200 }) }]);
		expect((await supabaseAdapter.apply({ params, admin, password: "pw", fetcher })).outcome).toBe("applied");
		expect(requests[0]?.body).toEqual({ password: "pw" });
	});
	test("check usa GET", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([{ method: "GET", url: /config\/database\/postgres$/, respond: () => new Response("{}", { status: 200 }) }]);
		expect((await supabaseAdapter.check({ params, admin, fetcher })).outcome).toBe("applied");
		expect(requests[0]?.method).toBe("GET");
	});
	test("503 es ambiguo y 429 trae espera", async () => {
		const a = createFakeProviderFetcher([{ method: "PATCH", url: /./, respond: () => new Response("SECRETO", { status: 503 }) }]);
		expect((await supabaseAdapter.apply({ params, admin, password: "pw", fetcher: a.fetcher })).outcome).toBe("ambiguous");
		const b = createFakeProviderFetcher([{ method: "PATCH", url: /./, respond: () => new Response("", { status: 429, headers: { "retry-after": "3" } }) }]);
		expect(await supabaseAdapter.apply({ params, admin, password: "pw", fetcher: b.fetcher })).toEqual({ outcome: "rateLimited", reason: "http_429", retryAfterMs: 3000 });
	});
});

describe("registry", () => {
	test("devuelve el adaptador o null", () => {
		expect(getProvider("atlas")?.id).toBe("atlas");
		expect(getProvider("supabase")?.id).toBe("supabase");
		expect(getProvider("otro")).toBeNull();
	});
});
