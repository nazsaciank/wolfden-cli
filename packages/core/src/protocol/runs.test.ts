import { describe, expect, test } from "bun:test";

import {
	CreateRunBody,
	generateRunSecret,
	hashRunSecret,
	OPEN_RUN_STATUSES,
	PendingBody,
	ProviderConfigSchema,
	PromoteBody,
	ReportBody,
	RotationConfigSchema,
} from "./runs.ts";

const UID = "abcdefghijkl";
const PUBLIC_KEY = "A".repeat(87);
const KEY_ID = "k".repeat(22);
const AUTH_HASH = "h".repeat(43);

const baseRun = { itemUid: UID, kind: "rotate", runPublicKey: PUBLIC_KEY, runKeyId: KEY_ID, runAuthHash: AUTH_HASH } as const;

function messages(result: { success: boolean; error?: { issues: { message: string }[] } }): string[] {
	return result.error ? result.error.issues.map((issue) => issue.message) : [];
}

describe("run secret", () => {
	test("generateRunSecret lleva el prefijo y 32 bytes", () => {
		const secret = generateRunSecret();
		expect(secret.startsWith("wfd_run_")).toBe(true);
		expect(secret.slice("wfd_run_".length)).toHaveLength(43);
		expect(generateRunSecret()).not.toBe(secret);
	});

	test("hashRunSecret devuelve base64url de 43 caracteres y rechaza lo mal formado", async () => {
		const hash = await hashRunSecret(generateRunSecret());
		expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(await hashRunSecret("sin-prefijo")).toBeNull();
		expect(await hashRunSecret("wfd_run_corto")).toBeNull();
		expect(await hashRunSecret(`wfd_acc_${"A".repeat(43)}`)).toBeNull();
	});
});

describe("ProviderConfigSchema", () => {
	test("atlas completa databaseName", () => {
		const parsed = ProviderConfigSchema.parse({ id: "atlas", params: { groupId: "a".repeat(24), username: "app" } });
		expect(parsed.id === "atlas" && parsed.params.databaseName).toBe("admin");
	});

	test("atlas rechaza groupId de 23 caracteres o no hex", () => {
		const short = ProviderConfigSchema.safeParse({ id: "atlas", params: { groupId: "a".repeat(23), username: "app" } });
		const nonHex = ProviderConfigSchema.safeParse({ id: "atlas", params: { groupId: "g".repeat(24), username: "app" } });
		expect(messages(short)).toContain("rotation.provider.invalid");
		expect(messages(nonHex)).toContain("rotation.provider.invalid");
	});

	test("supabase acepta 20 minúsculas y rechaza mayúsculas", () => {
		expect(ProviderConfigSchema.safeParse({ id: "supabase", params: { projectRef: "abcdefghijklmnopqrst" } }).success).toBe(true);
		const upper = ProviderConfigSchema.safeParse({ id: "supabase", params: { projectRef: "ABCDEFGHIJKLMNOPQRST" } });
		expect(messages(upper)).toContain("rotation.provider.invalid");
	});
});

describe("RotationConfigSchema", () => {
	const provider = { id: "supabase", params: { projectRef: "abcdefghijklmnopqrst" } };
	const hook = { kind: "deployHook", urlItemUid: UID };

	test("proveedor y admin van juntos", () => {
		expect(messages(RotationConfigSchema.safeParse({ provider, adminItemUid: null, signals: [] }))).toContain("rotation.admin.required");
		expect(messages(RotationConfigSchema.safeParse({ provider: null, adminItemUid: UID, signals: [] }))).toContain("rotation.admin.required");
		expect(RotationConfigSchema.safeParse({ provider, adminItemUid: UID, signals: [hook] }).success).toBe(true);
		expect(RotationConfigSchema.safeParse({ provider: null, adminItemUid: null, signals: [] }).success).toBe(true);
	});

	test("máximo 5 señales", () => {
		const result = RotationConfigSchema.safeParse({ provider: null, adminItemUid: null, signals: Array.from({ length: 6 }, () => hook) });
		expect(messages(result)).toContain("rotation.signals.max");
	});

	test("webhook exige secretItemUid y deploy hook no lo admite", () => {
		const noSecret = RotationConfigSchema.safeParse({ provider: null, adminItemUid: null, signals: [{ kind: "webhook", urlItemUid: UID }] });
		const extra = RotationConfigSchema.safeParse({ provider: null, adminItemUid: null, signals: [{ kind: "deployHook", urlItemUid: UID, secretItemUid: UID }] });
		expect(noSecret.success).toBe(false);
		expect(extra.success).toBe(false);
		expect(RotationConfigSchema.safeParse({ provider: null, adminItemUid: null, signals: [{ kind: "webhook", urlItemUid: UID, secretItemUid: UID }] }).success).toBe(true);
	});
});

describe("CreateRunBody", () => {
	test("completa dryRun en false", () => {
		expect(CreateRunBody.parse(baseRun).dryRun).toBe(false);
	});

	test("restore exige restoreRevision y rotate no lo admite", () => {
		expect(CreateRunBody.safeParse({ ...baseRun, kind: "restore" }).success).toBe(false);
		expect(CreateRunBody.safeParse({ ...baseRun, kind: "restore", restoreRevision: 2 }).success).toBe(true);
		expect(CreateRunBody.safeParse({ ...baseRun, restoreRevision: 2 }).success).toBe(false);
	});

	test("dryRun sólo con rotate", () => {
		expect(CreateRunBody.safeParse({ ...baseRun, dryRun: true }).success).toBe(true);
		expect(CreateRunBody.safeParse({ ...baseRun, kind: "set", dryRun: true }).success).toBe(false);
	});

	test("rechaza runKeyId corto y campos extra", () => {
		expect(CreateRunBody.safeParse({ ...baseRun, runKeyId: "k".repeat(21) }).success).toBe(false);
		expect(CreateRunBody.safeParse({ ...baseRun, extra: 1 }).success).toBe(false);
	});
});

describe("ReportBody", () => {
	test("acepta apply ambiguous final y signal skipped", () => {
		expect(ReportBody.safeParse({ step: "apply", outcome: "ambiguous", final: true }).success).toBe(true);
		expect(ReportBody.safeParse({ step: "signal", index: 0, status: "skipped" }).success).toBe(true);
		expect(ReportBody.safeParse({ step: "check", outcome: "ok" }).success).toBe(true);
		expect(ReportBody.safeParse({ step: "abort" }).success).toBe(true);
	});

	test("no existe un campo para el valor", () => {
		expect(ReportBody.safeParse({ step: "apply", outcome: "applied", value: "x" }).success).toBe(false);
	});

	test("reason acotado", () => {
		expect(ReportBody.safeParse({ step: "abort", reason: "Mal Motivo!" }).success).toBe(false);
		expect(ReportBody.safeParse({ step: "abort", reason: "a".repeat(65) }).success).toBe(false);
		expect(ReportBody.safeParse({ step: "signal", index: 5, status: "ok" }).success).toBe(false);
	});
});

describe("PendingBody y PromoteBody", () => {
	const pending = { ciphertext: "abc", newVersion: 2, keyEpoch: 1, bits: 100, weak: false };

	test("acepta bits null y rechaza weak no booleano o bits negativo", () => {
		expect(PendingBody.safeParse({ ...pending, bits: null }).success).toBe(true);
		expect(PendingBody.safeParse({ ...pending, weak: "no" }).success).toBe(false);
		expect(PendingBody.safeParse({ ...pending, bits: -1 }).success).toBe(false);
	});

	test("PromoteBody es vacío y estricto", () => {
		expect(PromoteBody.safeParse({}).success).toBe(true);
		expect(PromoteBody.safeParse({ a: 1 }).success).toBe(false);
	});
});

test("OPEN_RUN_STATUSES", () => {
	expect([...OPEN_RUN_STATUSES].sort()).toEqual(["applied", "approved", "done_signals_pending", "pending_saved", "promoted", "requested"]);
});
