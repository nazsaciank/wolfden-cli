import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { RotationConfig } from "@wolfden-vault/core/protocol/runs";
import { createFakeRunWorld, FAKE_RUN_UID, type FakeRunOptions } from "../fake-run-server.test-utils.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import type { ProviderOutcome } from "../providers/adapter.ts";
import { supabaseAdapter } from "../providers/supabase.ts";
import { createFakeWebhookFetcher } from "../signals/fake-webhook.test-utils.ts";
import { baseEnv, rejection, TEST_SERVER } from "../testing/session.ts";
import { buildApprovalUrl, executeRun, type ExecuteDeps, type RunPlan } from "./execute.ts";

const ITEM = "ITEMITEM0001";
const ADMIN_UID = "ADMINADMIN01";
const ADMIN_VALUE = "admin-secret-value-123";
const HOOK_URL = "https://hook.example.com/deploy";
const WEBHOOK_SECRET = "firma-del-receptor";

const FULL: RotationConfig = {
	provider: { id: "supabase", params: { projectRef: "abcdefghijklmnopqrst" } },
	adminItemUid: ADMIN_UID,
	signals: [
		{ kind: "deployHook", urlItemUid: "URLURLURL001" },
		{ kind: "webhook", urlItemUid: "URLURLURL002", secretItemUid: "SECSECSEC001" },
	],
};
const NO_SIGNALS: RotationConfig = { ...FULL, signals: [] };
const NO_PROVIDER: RotationConfig = { provider: null, adminItemUid: null, signals: [] };

const SIGNAL_VALUES = [{ url: HOOK_URL }, { url: "https://hook.example.com/webhook", secret: WEBHOOK_SECRET }];

type ProviderSpy = { apply: ProviderOutcome[]; check: ProviderOutcome[] };

const restores: (() => void)[] = [];
afterEach(() => {
	while (restores.length) restores.pop()?.();
});

async function setup(options: Partial<FakeRunOptions> = {}, provider: Partial<ProviderSpy> = {}, signalStatuses: (number | "network")[] = [200]) {
	const world = await createFakeRunWorld({ config: FULL, adminValue: ADMIN_VALUE, signalValues: SIGNAL_VALUES, ...options });
	const applyOutcomes = [...(provider.apply ?? [{ outcome: "applied", reason: "ok" } as ProviderOutcome])];
	const checkOutcomes = [...(provider.check ?? [{ outcome: "applied", reason: "ok" } as ProviderOutcome])];
	const applied: { password: string; admin: string }[] = [];
	const applySpy = spyOn(supabaseAdapter, "apply").mockImplementation(async (input) => {
		world.calls.push({ method: "PROVIDER", path: "apply", body: null });
		applied.push({ password: input.password, admin: input.admin.secret });
		return applyOutcomes.shift() ?? { outcome: "applied", reason: "ok" };
	});
	const checkSpy = spyOn(supabaseAdapter, "check").mockImplementation(async () => {
		world.calls.push({ method: "PROVIDER", path: "check", body: null });
		return checkOutcomes.shift() ?? { outcome: "applied", reason: "ok" };
	});
	restores.push(
		() => applySpy.mockRestore(),
		() => checkSpy.mockRestore(),
	);

	const webhook = createFakeWebhookFetcher({ secret: WEBHOOK_SECRET, responses: signalStatuses });
	const out: string[] = [];
	const err: string[] = [];
	const opened: string[] = [];
	const deps: ExecuteDeps = {
		stdout: { write: (chunk) => out.push(String(chunk)) },
		stderr: { write: (chunk) => err.push(String(chunk)) },
		env: baseEnv(),
		platform: "darwin",
		spawn: async () => ({ code: 0, stdout: "", stderr: "" }),
		openBrowser: async (url) => {
			opened.push(url);
			return { ok: true };
		},
		providerFetcher: async () => {
			throw new Error("el proveedor se simula con el adaptador");
		},
		signalFetcher: webhook.fetcher,
		resolver: async () => ["93.184.216.34"],
		sleep: async () => undefined,
	};
	const plan: RunPlan = { itemUid: ITEM, kind: "rotate", dryRun: false, skipSignals: false, noBrowser: false };
	return { world, deps, plan, out, err, opened, applied, applySpy, checkSpy, webhook };
}

function expectNoLeak(ctx: { world: { calls: unknown[] }; out: string[]; err: string[] }, secrets: string[]) {
	const haystack = [ctx.out.join(""), ctx.err.join(""), JSON.stringify(ctx.world.calls)].join("\n");
	for (const secret of secrets) expect(haystack.includes(secret)).toBe(false);
}

const REPORT_SIGNALS = (calls: { method: string; path: string; body: unknown }[]) =>
	calls.filter((call) => call.path.endsWith("/report") && (call.body as { step: string }).step === "signal");

describe("executeRun", () => {
	test("rotación completa: pendiente antes del proveedor, promoción y señales", async () => {
		const ctx = await setup();
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome).toEqual({ exit: EXIT.ok, runUid: FAKE_RUN_UID });

		const paths = ctx.world.paths();
		const index = (needle: string) => paths.findIndex((entry) => entry.includes(needle));
		expect(paths[0]).toBe("POST /runs");
		expect(index("GET /runs/")).toBeGreaterThan(0);
		expect(index("/pending")).toBeGreaterThan(index("GET /runs/"));
		expect(index("PROVIDER apply")).toBeGreaterThan(index("/pending"));
		expect(index("/promote")).toBeGreaterThan(index("PROVIDER apply"));
		const reports = ctx.world.calls.filter((call) => call.path.endsWith("/report")).map((call) => call.body as Record<string, unknown>);
		expect(reports.slice(0, 2)).toEqual([
			{ step: "apply", outcome: "started" },
			{ step: "apply", outcome: "applied" },
		]);
		expect(REPORT_SIGNALS(ctx.world.calls).map((call) => (call.body as { status: string }).status)).toEqual(["ok", "ok"]);
		expect(ctx.webhook.received.filter((signal) => signal.event !== null).every((signal) => signal.signatureValid)).toBe(true);
		expect(ctx.webhook.received.filter((signal) => signal.event !== null)).toHaveLength(1);

		const saved = await ctx.world.savedPending();
		expect(saved).not.toBeNull();
		expect(ctx.applied).toEqual([{ password: saved as string, admin: ADMIN_VALUE }]);
		expect(ctx.out.join("")).toContain("Rotada: versión 2");
		expectNoLeak(ctx, [saved as string, ADMIN_VALUE, HOOK_URL, WEBHOOK_SECRET]);
	});

	test("si el guardado de la pendiente falla (409) el proveedor nunca recibe un pedido", async () => {
		const ctx = await setup({ conflictOn: ["pending"] });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.runConflictWeb);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		expect(ctx.world.paths().some((entry) => entry.includes("/promote"))).toBe(false);
	});

	test("proveedor que rechaza: se reporta, no se promueve y sale con error", async () => {
		const ctx = await setup({}, { apply: [{ outcome: "rejected", reason: "http_403" }] });
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome.exit).toBe(EXIT.error);
		const reports = ctx.world.calls.filter((call) => call.path.endsWith("/report")).map((call) => call.body);
		expect(reports).toContainEqual({ step: "apply", outcome: "rejected", reason: "http_403" });
		expect(ctx.world.paths().some((entry) => entry.includes("/promote"))).toBe(false);
	});

	test("ambiguo agotado y límite de tasa agotado: final y salida pendiente, sin promover", async () => {
		for (const outcome of ["ambiguous", "rateLimited"] as const) {
			const ctx = await setup({}, { apply: [{ outcome, reason: "timeout" }] });
			const result = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
			expect(result.exit).toBe(EXIT.pending);
			const reports = ctx.world.calls.filter((call) => call.path.endsWith("/report")).map((call) => call.body);
			expect(reports).toContainEqual({ step: "apply", outcome: "ambiguous", final: true, reason: "timeout" });
			expect(ctx.world.paths().some((entry) => entry.includes("/promote"))).toBe(false);
			expect(ctx.out.join("")).toContain("Pendiente de aplicar");
		}
	});

	test("una señal fallida no hace fallar la rotación", async () => {
		const ctx = await setup({}, {}, [200, 500]);
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome.exit).toBe(EXIT.signalsPending);
		expect(ctx.world.paths().some((entry) => entry.includes("/promote"))).toBe(true);
		const statuses = REPORT_SIGNALS(ctx.world.calls).map((call) => (call.body as { status: string }).status);
		expect(statuses).toEqual(["ok", "failed"]);
		expect(ctx.out.join("")).toContain("Rotada, con señales pendientes");
		expectNoLeak(ctx, [HOOK_URL, WEBHOOK_SECRET]);
	});

	test("skipSignals reporta cada señal salteada sin tocar la red", async () => {
		const ctx = await setup();
		const outcome = await executeRun(ctx.world.session, { ...ctx.plan, skipSignals: true }, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.webhook.received).toHaveLength(0);
		expect(REPORT_SIGNALS(ctx.world.calls).map((call) => (call.body as { status: string }).status)).toEqual(["skipped", "skipped"]);
	});

	test("retomar con pendiente guardada: reaplica esa y no genera otra", async () => {
		const ctx = await setup({ config: NO_SIGNALS, seed: { pendingValue: "valor-previo-guardado" } });
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.applied[0]?.password).toBe("valor-previo-guardado");
		expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(ctx.err.join("")).toContain("Hay una rotación a medias del 2026-12-01T10:00:00.000Z, la retomo.");
		expectNoLeak(ctx, ["valor-previo-guardado", ADMIN_VALUE]);
	});

	test("retomar aplicada y sin señales: sólo promueve, sin pedir material", async () => {
		const ctx = await setup({ config: NO_SIGNALS, seed: { pendingValue: "ya-aplicado", applied: true } });
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.world.paths()).toEqual(["POST /runs", `POST /runs/${FAKE_RUN_UID}/promote`]);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	test("retomar promovida con señales pendientes: sólo las señales, sin credencial de admin", async () => {
		const ctx = await setup({ seed: { pendingValue: "ya-promovido", promoted: true, signalStatuses: ["ok", "pending"] } });
		const outcome = await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		expect(ctx.world.paths().some((entry) => entry.includes("/promote"))).toBe(false);
		expect(REPORT_SIGNALS(ctx.world.calls)).toHaveLength(1);
		expect(ctx.webhook.received).toHaveLength(1);
		expect(ctx.webhook.received[0]?.event?.revision).toBe(7);
	});

	test("restaurar aplica la pendiente del server y nunca genera un valor", async () => {
		const ctx = await setup({ config: NO_SIGNALS, seed: { kind: "restore", pendingValue: "valor-de-la-version-vieja" } });
		const outcome = await executeRun(ctx.world.session, { ...ctx.plan, kind: "restore", restoreRevision: 2 }, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.applied[0]?.password).toBe("valor-de-la-version-vieja");
		expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(ctx.out.join("")).toContain("Restaurada");
	});

	test("restaurar sin pendiente es un error de estado", async () => {
		const ctx = await setup({ config: NO_SIGNALS });
		const error = await rejection(executeRun(ctx.world.session, { ...ctx.plan, kind: "restore", restoreRevision: 2 }, ctx.deps));
		expect(error.message).toBe(MESSAGES.runNoPending);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	test("set sin proveedor: lee el valor una vez, guarda la pendiente y promueve sin reporte de aplicación", async () => {
		const ctx = await setup({ config: NO_PROVIDER, seed: undefined });
		let reads = 0;
		const outcome = await executeRun(
			ctx.world.session,
			{
				...ctx.plan,
				kind: "set",
				readValue: async () => {
					reads += 1;
					return "valor-manual-xyz";
				},
			},
			ctx.deps,
		);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(reads).toBe(1);
		expect(await ctx.world.savedPending()).toBe("valor-manual-xyz");
		const paths = ctx.world.paths();
		expect(paths.some((entry) => entry.includes("/pending"))).toBe(true);
		expect(paths.some((entry) => entry.includes("/promote"))).toBe(true);
		expect(ctx.world.calls.some((call) => call.path.endsWith("/report"))).toBe(false);
		expect(ctx.out.join("")).toContain("Guardada: versión 2");
		expectNoLeak(ctx, ["valor-manual-xyz"]);
	});

	test("ensayo: sólo `check`, nunca pendiente, aplicación ni promoción", async () => {
		const ctx = await setup();
		const outcome = await executeRun(ctx.world.session, { ...ctx.plan, dryRun: true }, ctx.deps);
		expect(outcome.exit).toBe(EXIT.ok);
		expect(ctx.checkSpy).toHaveBeenCalledTimes(1);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		const paths = ctx.world.paths();
		expect(paths.some((entry) => entry.includes("/pending") || entry.includes("/promote"))).toBe(false);
		const reports = ctx.world.calls.filter((call) => call.path.endsWith("/report")).map((call) => call.body);
		expect(reports).toEqual([{ step: "check", outcome: "ok", reason: "ok" }]);
		expect(ctx.out.join("")).toContain("Ensayo: el proveedor ve el proyecto y el usuario");
		expectNoLeak(ctx, [ADMIN_VALUE, HOOK_URL]);
	});

	test("aprobador distinto del pin: error de credencial y ni pendiente ni proveedor", async () => {
		const ctx = await setup();
		ctx.world.session.identity = { ...ctx.world.session.identity, ownerKeyId: "Z".repeat(22) };
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.approverMismatch);
		expect(error.exitCode).toBe(EXIT.credential);
		expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	test("pedido rechazado o vencido mientras se espera", async () => {
		const declined = await setup({ approval: "declined" });
		expect((await rejection(executeRun(declined.world.session, declined.plan, declined.deps))).message).toBe(MESSAGES.runDeclined);
		const expired = await setup({ approval: "expired" });
		expect((await rejection(executeRun(expired.world.session, expired.plan, expired.deps))).message).toBe(MESSAGES.runExpired);
	});

	test("el link de aprobación sale de la credencial, nunca del approvalUrl del server", async () => {
		const evil = "https://evil.example/run#x";
		const ctx = await setup({ approvalUrl: evil });
		await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(ctx.opened).toHaveLength(1);
		expect(ctx.opened[0]?.startsWith(`${TEST_SERVER}/run#${FAKE_RUN_UID}.`)).toBe(true);
		const everything = [ctx.out.join(""), ctx.err.join(""), ctx.opened.join(""), JSON.stringify(ctx.world.calls)].join("\n");
		expect(everything.includes("evil.example")).toBe(false);

		const remote = await setup({ approvalUrl: evil });
		await executeRun(remote.world.session, { ...remote.plan, noBrowser: true }, remote.deps);
		expect(remote.opened).toHaveLength(0);
		expect(remote.err.join("")).toContain(`${TEST_SERVER}/run#${FAKE_RUN_UID}.`);
		expect(remote.err.join("").includes("evil.example")).toBe(false);
	});

	test("un 409 al reportar es definitivo: mensaje a la web y el proveedor no se llama", async () => {
		const ctx = await setup({ conflictOn: ["report"] });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.runConflictWeb);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	test("un 409 al promover corta sin reintentar y sin señales", async () => {
		const ctx = await setup({ conflictOn: ["promote"] });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.runConflictWeb);
		expect(ctx.world.paths().filter((entry) => entry.includes("/promote"))).toHaveLength(1);
		expect(ctx.webhook.received).toHaveLength(0);
	});

	test("copia del item de máquina: falla cerrado antes de la pendiente y del proveedor", async () => {
		const ctx = await setup({ itemVia: "machine" });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.approverMismatch);
		expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	test("receta inválida del server: falla cerrado sin guardar nada", async () => {
		const ctx = await setup({ recipe: { type: "nope" } as never, approved: { recipe: null } });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.approverMismatch);
		expect(error.exitCode).toBe(EXIT.credential);
		expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
	});

	describe("material distinto de lo aprobado", () => {
		const tampers: [string, NonNullable<FakeRunOptions["tamperMaterial"]>][] = [
			["parámetro del proveedor", (m) => ({ ...m, config: { ...m.config, provider: { id: "supabase", params: { projectRef: "zyxwvutsrqponmlkjihg" } } } })],
			["uid de una señal", (m) => ({ ...m, config: { ...m.config, signals: [{ kind: "deployHook", urlItemUid: "URLURLURL099" }, ...m.config.signals.slice(1)] } })],
			["receta", (m) => ({ ...m, recipe: { type: "pin", length: 6 } })],
			["versión base", (m) => ({ ...m, baseVersion: m.baseVersion + 1 })],
		];
		for (const [name, tamper] of tampers) {
			test(`${name}: sale con la credencial sin tocar el proveedor ni guardar pendiente`, async () => {
				const ctx = await setup({ tamperMaterial: tamper });
				const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
				expect(error.message).toBe(MESSAGES.approverMismatch);
				expect(error.exitCode).toBe(EXIT.credential);
				expect(ctx.world.paths().some((entry) => entry.includes("/pending") || entry.includes("/report"))).toBe(false);
				expect(ctx.applySpy).toHaveBeenCalledTimes(0);
				expect(ctx.checkSpy).toHaveBeenCalledTimes(0);
				expect(ctx.webhook.received.length).toBe(0);
			});
		}

		const versionCases: [string, NonNullable<FakeRunOptions["seed"]> | undefined, NonNullable<FakeRunOptions["tamperMaterial"]>][] = [
			["sin pendiente: versión del item distinta de la base", undefined, (m) => ({ ...m, entries: m.entries.map((e) => (e.role === "item" ? { ...e, secretVersion: e.secretVersion + 1 } : e)) })],
			["pendiente sin promover: newVersion distinta de base + 1", { pendingValue: "previo" }, (m) => ({ ...m, pending: m.pending && { ...m.pending, newVersion: m.pending.newVersion + 1 } })],
			["pendiente sin promover: versión del item distinta de la base", { pendingValue: "previo" }, (m) => ({ ...m, entries: m.entries.map((e) => (e.role === "item" ? { ...e, secretVersion: e.secretVersion + 1 } : e)) })],
			["promovida: newVersion distinta de base + 1", { pendingValue: "previo", promoted: true, signalStatuses: ["ok", "pending"] }, (m) => ({ ...m, pending: m.pending && { ...m.pending, newVersion: m.pending.newVersion + 1 } })],
			["promovida: item todavía en la base", { pendingValue: "previo", promoted: true, signalStatuses: ["ok", "pending"] }, (m) => ({ ...m, entries: m.entries.map((e) => (e.role === "item" ? { ...e, secretVersion: e.secretVersion - 1 } : e)) })],
		];
		for (const [name, seed, tamper] of versionCases) {
			test(`versión base: ${name}`, async () => {
				const ctx = await setup({ ...(seed ? { seed } : {}), tamperMaterial: tamper, secretVersion: 2 });
				const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
				expect(error.message).toBe(MESSAGES.materialInconsistent);
				expect(ctx.world.paths().some((entry) => entry.includes("/pending") || entry.includes("/report"))).toBe(false);
				expect(ctx.applySpy).toHaveBeenCalledTimes(0);
				expect(ctx.webhook.received.length).toBe(0);
			});
		}

		test("tipo aprobado distinto del pedido por la terminal", async () => {
			const ctx = await setup({ approved: { kind: "set" } });
			const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
			expect(error.exitCode).toBe(EXIT.credential);
			expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		});

		test("copias de la corrida sin digest (1.2.x)", async () => {
			const ctx = await setup({ legacyRunCopies: true });
			const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
			expect(error.exitCode).toBe(EXIT.credential);
			expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		});

		test("el item abierto con otra versión que la base aprobada no cifra ninguna pendiente", async () => {
			const ctx = await setup({ approved: { baseVersion: 2 }, tamperMaterial: (m) => ({ ...m, baseVersion: 2 }), secretVersion: 1 });
			// la versión del item (1) no coincide con la base aprobada (2)
			const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
			expect(error.message).toBe(MESSAGES.materialInconsistent);
			expect(ctx.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
			expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		});
	});

	test("el link de aprobación lleva el item", async () => {
		const ctx = await setup();
		await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		expect(ctx.opened[0]?.endsWith(`.${ITEM}`)).toBe(true);
		expect(buildApprovalUrl("https://v.example", "RUNRUNRUN001", "k".repeat(22), "ITEMITEM0001")).toBe(`https://v.example/run#RUNRUNRUN001.${"k".repeat(22)}.ITEMITEM0001`);
		for (const bad of ["ITEM.ITEM001", "ITEM/ITEM001", "ITEMITEM", "ITEMITEM00011"]) {
			expect(() => buildApprovalUrl("https://v.example", "RUNRUNRUN001", "k".repeat(22), bad)).toThrow();
		}
	});

	test("receta débil con proveedor: se corta salvo que se acepte explícitamente", async () => {
		const weak = { type: "pin", length: 6 } as const;
		const blocked = await setup({ recipe: weak });
		const error = await rejection(executeRun(blocked.world.session, blocked.plan, blocked.deps));
		expect(error.message).toBe(MESSAGES.recipeWeak);
		expect(blocked.world.paths().some((entry) => entry.includes("/pending"))).toBe(false);
		expect(blocked.applySpy).toHaveBeenCalledTimes(0);

		const allowed = await setup({ recipe: weak });
		const outcome = await executeRun(allowed.world.session, { ...allowed.plan, allowWeakRecipe: true }, allowed.deps);
		expect(outcome.exit).toBe(EXIT.ok);
	});

	test("antes de aplicar se informa el destino sin URLs ni parámetros", async () => {
		const ctx = await setup();
		await executeRun(ctx.world.session, ctx.plan, ctx.deps);
		const text = ctx.err.join("");
		expect(text).toContain("Destino: supabase, 2 señales.");
		expect(text.includes("abcdefghijklmnopqrst")).toBe(false);
	});

	test("pendiente de otra versión (ciphertext viejo del historial): se rechaza antes de llamar al proveedor", async () => {
		const ctx = await setup({ config: NO_SIGNALS, secretVersion: 3, seed: { pendingValue: "valor-viejo-del-historial", pendingNewVersion: 2 } });
		const error = await rejection(executeRun(ctx.world.session, ctx.plan, ctx.deps));
		expect(error.message).toBe(MESSAGES.materialInconsistent);
		expect(ctx.applySpy).toHaveBeenCalledTimes(0);
		expect(ctx.world.paths().some((entry) => entry.includes("/report"))).toBe(false);
	});
});
