import { describe, expect, test } from "bun:test";
import type { ProviderOutcome } from "./adapter.ts";
import { createFakeProviderFetcher } from "./fake-provider.test-utils.ts";
import { classifyStatus, providerRequest, withRetries } from "./http.ts";

const h = (init?: Record<string, string>) => new Headers(init);

describe("classifyStatus", () => {
	test("2xx se aplica", () => {
		expect(classifyStatus(200, h()).outcome).toBe("applied");
		expect(classifyStatus(204, h()).outcome).toBe("applied");
	});
	test("rechazos con código", () => {
		for (const status of [400, 401, 403, 404, 409, 422]) expect(classifyStatus(status, h())).toEqual({ outcome: "rejected", reason: `http_${status}` });
	});
	test("429 con Retry-After", () => {
		expect(classifyStatus(429, h({ "retry-after": "7" }))).toEqual({ outcome: "rateLimited", reason: "http_429", retryAfterMs: 7000 });
	});
	test("redirección rechazada", () => {
		expect(classifyStatus(301, h())).toEqual({ outcome: "rejected", reason: "redirect" });
		expect(classifyStatus(302, h())).toEqual({ outcome: "rejected", reason: "redirect" });
	});
	test("5xx ambiguo", () => {
		for (const status of [500, 502, 503]) expect(classifyStatus(status, h()).outcome).toBe("ambiguous");
	});
});

describe("providerRequest", () => {
	test("red caída es ambigua", async () => {
		const { fetcher } = createFakeProviderFetcher([{ method: "GET", url: /./, respond: () => "network" }]);
		expect((await providerRequest(fetcher, "https://x.test/a", { method: "GET" })).result).toEqual({ outcome: "ambiguous", reason: "network" });
	});
	test("timeout es ambiguo", async () => {
		const { fetcher } = createFakeProviderFetcher([{ method: "GET", url: /./, respond: () => "hang" }]);
		expect((await providerRequest(fetcher, "https://x.test/a", { method: "GET" }, { timeoutMs: 20 })).result).toEqual({ outcome: "ambiguous", reason: "timeout" });
	});
	test("no expone el cuerpo del proveedor", async () => {
		const { fetcher } = createFakeProviderFetcher([{ method: "PATCH", url: /./, respond: () => new Response("SECRETO", { status: 403 }) }]);
		const out = await providerRequest(fetcher, "https://x.test/a", { method: "PATCH" });
		expect(JSON.stringify(out.result)).not.toContain("SECRETO");
	});
});

describe("withRetries", () => {
	const ambiguous: ProviderOutcome = { outcome: "ambiguous", reason: "http_503" };
	const applied: ProviderOutcome = { outcome: "applied", reason: "http_200" };

	test("dos ambiguos y luego aplicado", async () => {
		const queue = [ambiguous, ambiguous, applied];
		const waits: number[] = [];
		const result = await withRetries(async () => queue.shift()!, { sleep: async (ms) => void waits.push(ms), random: () => 0.5 });
		expect(result).toEqual({ ...applied, attempts: 3 });
		expect(waits).toEqual([1000, 4000]);
	});
	test("las esperas varían ±20 %", async () => {
		const waits: number[] = [];
		await withRetries(async () => ambiguous, { sleep: async (ms) => void waits.push(ms), random: () => 0 });
		expect(waits).toEqual([800, 3200, 12000]);
		waits.length = 0;
		await withRetries(async () => ambiguous, { sleep: async (ms) => void waits.push(ms), random: () => 1 });
		expect(waits).toEqual([1200, 4800, 18000]);
	});
	test("cuatro ambiguos devuelven ambiguo con 4 intentos", async () => {
		const result = await withRetries(async () => ambiguous, { sleep: async () => undefined });
		expect(result).toEqual({ ...ambiguous, attempts: 4 });
	});
	test("rechazo no reintenta", async () => {
		let calls = 0;
		const result = await withRetries(
			async () => {
				calls += 1;
				return { outcome: "rejected", reason: "http_403" };
			},
			{ sleep: async () => undefined },
		);
		expect(calls).toBe(1);
		expect(result.attempts).toBe(1);
	});
	test("Retry-After mayor gana, con tope de 60 s", async () => {
		const waits: number[] = [];
		const queue: ProviderOutcome[] = [
			{ outcome: "rateLimited", reason: "http_429", retryAfterMs: 7000 },
			{ outcome: "rateLimited", reason: "http_429", retryAfterMs: 600_000 },
			applied,
		];
		await withRetries(async () => queue.shift()!, { sleep: async (ms) => void waits.push(ms), random: () => 0.5 });
		expect(waits).toEqual([7000, 60_000]);
	});
});
