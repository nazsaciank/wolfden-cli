import { describe, expect, test } from "bun:test";
import { createFakeWebhookFetcher } from "./fake-webhook.test-utils.ts";
import { sendDeployHook, sendWebhook } from "./send.ts";

const URL_OK = "https://hooks.example.com/deploy/abc123secret";
const resolver = async () => ["76.76.21.21"];
const secret = "whsec_test_secret";

function sleeper() {
	const waits: number[] = [];
	return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

const webhook = (extra: Record<string, unknown> = {}) => ({ url: URL_OK, secret, runUid: "run-1", itemUid: "item-1", revision: 4, resolver, ...extra });

describe("sendDeployHook", () => {
	test("POST sin cuerpo", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [200] });
		const outcome = await sendDeployHook({ url: URL_OK, fetcher, resolver });
		expect(outcome).toEqual({ status: "ok", attempts: 1 });
		expect(received[0]?.method).toBe("POST");
		expect(received[0]?.rawBody).toBe("");
		expect(received[0]?.redirect).toBe("manual");
	});
});

describe("sendWebhook", () => {
	test("evento firmado, sin título ni valor", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [200] });
		const outcome = await sendWebhook({ ...webhook(), fetcher });
		expect(outcome.status).toBe("ok");
		const first = received[0];
		expect(first?.signatureValid).toBe(true);
		expect(first?.eventId).toBe("run-1");
		expect(first?.event).toMatchObject({ event: "item.rotated", id: "run-1", item: { uid: "item-1" }, revision: 4 });
		expect(first?.rawBody).not.toContain("Mi título secreto");
		expect(first?.rawBody).not.toContain("valor-super-secreto");
	});
	test("500, 500, 200 reintenta a 2 s y 6 s", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [500, 500, 200] });
		const { waits, sleep } = sleeper();
		const outcome = await sendWebhook({ ...webhook(), fetcher, sleep });
		expect(outcome).toEqual({ status: "ok", attempts: 3 });
		expect(waits).toEqual([2000, 6000]);
		expect(new Set(received.map((r) => r.rawBody)).size).toBe(1);
	});
	test("agota los reintentos", async () => {
		const { fetcher } = createFakeWebhookFetcher({ secret, responses: ["network"] });
		const { sleep } = sleeper();
		expect(await sendWebhook({ ...webhook(), fetcher, sleep })).toEqual({ status: "failed", reason: "network", attempts: 3 });
	});
	test("404 no reintenta y 302 es redirect", async () => {
		const a = createFakeWebhookFetcher({ secret, responses: [404] });
		expect(await sendWebhook({ ...webhook(), fetcher: a.fetcher })).toEqual({ status: "failed", reason: "http_404", attempts: 1 });
		const b = createFakeWebhookFetcher({ secret, responses: [302] });
		expect(await sendWebhook({ ...webhook(), fetcher: b.fetcher })).toEqual({ status: "failed", reason: "redirect", attempts: 1 });
	});
	test("re-firma si el reintento excede la tolerancia", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [500, 200] });
		let t = 1_700_000_000_000;
		const outcome = await sendWebhook({ ...webhook(), fetcher, now: () => new Date(t), sleep: async () => void (t += 400_000) });
		expect(outcome.status).toBe("ok");
		expect(received).toHaveLength(2);
		expect(received[0]?.rawBody).toBe(received[1]?.rawBody);
	});
	test("guard rechaza sin pedidos de red", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [200] });
		const outcome = await sendWebhook({ ...webhook({ url: "https://10.0.0.1/hook" }), fetcher });
		expect(outcome).toEqual({ status: "failed", reason: "guard_address", attempts: 0 });
		expect(received).toHaveLength(0);
		const hook = await sendDeployHook({ url: "http://x.example.com/", fetcher, resolver });
		expect(hook.reason).toBe("guard_scheme");
		expect(received).toHaveLength(0);
	});
	test("revalida en cada reintento (DNS rebinding)", async () => {
		const { fetcher, received } = createFakeWebhookFetcher({ secret, responses: [500, 200] });
		let calls = 0;
		const rebinding = async () => (++calls === 1 ? ["76.76.21.21"] : ["10.0.0.5"]);
		const outcome = await sendWebhook({ ...webhook(), fetcher, resolver: rebinding, sleep: async () => undefined });
		expect(outcome).toEqual({ status: "failed", reason: "guard_address", attempts: 1 });
		expect(received).toHaveLength(1);
	});
	test("el resultado no contiene URL ni secreto", async () => {
		const { fetcher } = createFakeWebhookFetcher({ secret, responses: [404] });
		const text = JSON.stringify(await sendWebhook({ ...webhook(), fetcher }));
		expect(text).not.toContain("abc123secret");
		expect(text).not.toContain(secret);
	});
});
