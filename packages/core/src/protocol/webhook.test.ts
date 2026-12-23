import { describe, expect, test } from "bun:test";

import { buildRotationEvent, signWebhook, verifyWebhookSignature, WEBHOOK_HEADERS, WEBHOOK_TOLERANCE_SECONDS } from "./webhook.ts";

const SECRET = "whsec_test_secret";
const BODY = '{"event":"item.rotated"}';
const NOW = 1_800_000_000;

describe("signWebhook", () => {
	test("devuelve v1= más 64 hex", async () => {
		expect(await signWebhook(SECRET, NOW, BODY)).toMatch(/^v1=[0-9a-f]{64}$/);
	});

	test("es determinista", async () => {
		expect(await signWebhook(SECRET, NOW, BODY)).toBe(await signWebhook(SECRET, NOW, BODY));
	});

	test("expone los nombres de cabecera y la tolerancia", () => {
		expect(WEBHOOK_HEADERS.timestamp).toBe("X-Wolfden-Timestamp");
		expect(WEBHOOK_HEADERS.signature).toBe("X-Wolfden-Signature");
		expect(WEBHOOK_HEADERS.eventId).toBe("X-Wolfden-Event-Id");
		expect(WEBHOOK_TOLERANCE_SECONDS).toBe(300);
	});
});

describe("verifyWebhookSignature", () => {
	async function verify(overrides: Partial<Parameters<typeof verifyWebhookSignature>[0]> = {}) {
		const signature = await signWebhook(SECRET, NOW, BODY);
		return verifyWebhookSignature({ secret: SECRET, timestamp: String(NOW), signature, rawBody: BODY, nowSeconds: NOW, ...overrides });
	}

	test("acepta firma válida", async () => {
		expect(await verify()).toBe(true);
	});

	test("rechaza un byte cambiado en el cuerpo", async () => {
		expect(await verify({ rawBody: BODY + " " })).toBe(false);
	});

	test("rechaza otro secreto", async () => {
		expect(await verify({ secret: "otro" })).toBe(false);
	});

	test("tolerancia: 299 s pasa, 301 s no, en ambos sentidos", async () => {
		expect(await verify({ nowSeconds: NOW + 299 })).toBe(true);
		expect(await verify({ nowSeconds: NOW - 299 })).toBe(true);
		expect(await verify({ nowSeconds: NOW + 301 })).toBe(false);
		expect(await verify({ nowSeconds: NOW - 301 })).toBe(false);
	});

	test("acepta una v1 válida entre varias", async () => {
		const valid = await signWebhook(SECRET, NOW, BODY);
		expect(await verify({ signature: `v0=abc,${valid}` })).toBe(true);
		expect(await verify({ signature: `v1=${"0".repeat(64)}, ${valid}` })).toBe(true);
	});

	test("ignora esquemas distintos de v1", async () => {
		const hex = (await signWebhook(SECRET, NOW, BODY)).slice(3);
		expect(await verify({ signature: `v0=${hex}` })).toBe(false);
	});

	test("hex malformado o cabeceras ausentes dan false sin tirar", async () => {
		expect(await verify({ signature: "v1=zz" })).toBe(false);
		expect(await verify({ signature: "basura" })).toBe(false);
		expect(await verify({ signature: "" })).toBe(false);
		expect(await verify({ signature: null })).toBe(false);
		expect(await verify({ timestamp: null })).toBe(false);
		expect(await verify({ timestamp: "12abc" })).toBe(false);
		expect(await verify({ timestamp: "1.5" })).toBe(false);
	});
});

describe("buildRotationEvent", () => {
	const occurredAt = new Date("2026-12-23T12:00:00.000Z");

	test("arma el cuerpo exacto con las 5 claves", () => {
		const { body, rawBody } = buildRotationEvent({ runUid: "run123", itemUid: "item456", revision: 3, occurredAt });
		expect(body).toEqual({ event: "item.rotated", id: "run123", item: { uid: "item456" }, revision: 3, occurredAt: "2026-12-23T12:00:00.000Z" });
		expect(rawBody).toBe('{"event":"item.rotated","id":"run123","item":{"uid":"item456"},"revision":3,"occurredAt":"2026-12-23T12:00:00.000Z"}');
		expect(Object.keys(body)).toEqual(["event", "id", "item", "revision", "occurredAt"]);
	});

	test("no incluye título ni valor", () => {
		const { rawBody } = buildRotationEvent({ runUid: "r", itemUid: "i", revision: 1, occurredAt });
		expect(rawBody).not.toContain("title");
		expect(rawBody).not.toContain("secret");
	});
});
