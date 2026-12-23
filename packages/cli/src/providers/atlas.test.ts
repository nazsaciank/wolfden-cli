import { describe, expect, test } from "bun:test";
import { atlasAdapter } from "./atlas.ts";
import { createFakeProviderFetcher } from "./fake-provider.test-utils.ts";

const params = { groupId: "a".repeat(24), username: "app", databaseName: "admin" };
const admin = { username: "client-id", secret: "client-secret" };
const PASSWORD = "nueva-password-x";
const tokenRoute = { method: "POST", url: /\/api\/oauth\/token$/, respond: () => new Response(JSON.stringify({ access_token: "tok-1" }), { status: 200 }) };

describe("atlas", () => {
	test("apply pide token y hace PATCH", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([tokenRoute, { method: "PATCH", url: /databaseUsers\/admin\/app$/, respond: () => new Response("{}", { status: 200 }) }]);
		const out = await atlasAdapter.apply({ params, admin, password: PASSWORD, fetcher });
		expect(out.outcome).toBe("applied");
		expect(requests[0]?.body).toBe("grant_type=client_credentials");
		expect(requests[1]?.method).toBe("PATCH");
		expect(requests[1]?.headers["accept"]).toBe("application/vnd.atlas.2023-01-01+json");
		expect(requests[1]?.body).toEqual({ password: PASSWORD });
	});
	test("token 401 no intenta el PATCH", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([{ method: "POST", url: /oauth\/token/, respond: () => new Response("SECRETO", { status: 401 }) }]);
		const out = await atlasAdapter.apply({ params, admin, password: PASSWORD, fetcher });
		expect(out).toEqual({ outcome: "rejected", reason: "token_http_401" });
		expect(requests.length).toBe(1);
	});
	test("admin sin usuario no toca la red", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([]);
		const out = await atlasAdapter.apply({ params, admin: { username: null, secret: "s" }, password: PASSWORD, fetcher });
		expect(out.reason).toBe("admin_username_missing");
		expect(requests.length).toBe(0);
	});
	test("check usa GET y nunca PATCH", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([tokenRoute, { method: "GET", url: /databaseUsers\/admin\/app$/, respond: () => new Response("{}", { status: 200 }) }]);
		const out = await atlasAdapter.check({ params, admin, fetcher });
		expect(out.outcome).toBe("applied");
		expect(requests.some((r) => r.method === "PATCH")).toBe(false);
	});
	test("codifica username y databaseName", async () => {
		const { fetcher, requests } = createFakeProviderFetcher([tokenRoute, { method: "PATCH", url: /./, respond: () => new Response("{}", { status: 200 }) }]);
		await atlasAdapter.apply({ params: { ...params, username: "../x", databaseName: "a/b" }, admin, password: PASSWORD, fetcher });
		expect(requests[1]?.url.endsWith("/databaseUsers/a%2Fb/..%2Fx")).toBe(true);
	});
	test("ni la password ni el cuerpo del proveedor aparecen en el resultado", async () => {
		const { fetcher } = createFakeProviderFetcher([tokenRoute, { method: "PATCH", url: /./, respond: () => new Response(`SECRETO ${PASSWORD}`, { status: 403 }) }]);
		const out = await atlasAdapter.apply({ params, admin, password: PASSWORD, fetcher });
		expect(out).toEqual({ outcome: "rejected", reason: "http_403" });
		expect(JSON.stringify(out)).not.toContain("SECRETO");
	});
});
