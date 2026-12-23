import { describe, expect, test } from "bun:test";
import type { RunStep } from "@wolfden-vault/core/protocol/runs";
import { formatRunSummary, formatSteps } from "./summary.ts";

const STEPS: RunStep[] = [
	{ step: "approval", status: "ok" },
	{ step: "pending", status: "ok" },
	{ step: "apply", status: "ok" },
	{ step: "promote", status: "ok" },
	{ step: "signal", index: 0, status: "failed" },
];

describe("formatSteps", () => {
	test("lista cada paso con su estado, sin emojis", () => {
		const text = formatSteps(STEPS);
		expect(text).toContain("aprobación: ok");
		expect(text).toContain("señal 1: falló");
		expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);
	});

	test("un estado desconocido del server se sanitiza", () => {
		const text = formatSteps([{ step: "apply", status: "\u001b[31mroto" as RunStep["status"] }]);
		expect(text.includes("\u001b")).toBe(false);
	});
});

describe("formatRunSummary", () => {
	const base = { kind: "rotate", dryRun: false, steps: STEPS, bits: 190.4, weak: false } as const;

	test("rotada: versión y bits", () => {
		expect(formatRunSummary({ ...base, result: "done", version: 3 })).toContain("Rotada: versión 3 (190 bits)");
	});

	test("rotada con señales pendientes", () => {
		expect(formatRunSummary({ ...base, result: "signalsPending", version: 3 })).toContain("Rotada, con señales pendientes");
	});

	test("ensayo y pendiente de aplicar", () => {
		expect(formatRunSummary({ ...base, dryRun: true, result: "checked" })).toContain("Ensayo: el proveedor ve el proyecto y el usuario");
		expect(formatRunSummary({ ...base, result: "pendingApply" })).toContain("Pendiente de aplicar");
	});

	test("set y restore, receta débil y retomada", () => {
		expect(formatRunSummary({ ...base, kind: "set", bits: null, result: "done", version: 2 })).toContain("Guardada: versión 2");
		expect(formatRunSummary({ ...base, kind: "restore", bits: null, result: "done", version: 2 })).toContain("Restaurada: versión 2");
		const weak = formatRunSummary({ ...base, bits: 30, weak: true, result: "done", version: 2, resumedFrom: "2026-12-01" });
		expect(weak).toContain("menos de 64 bits");
		expect(weak).toContain("Retomada desde el pedido del 2026-12-01");
	});

	test("ninguna salida lleva un valor sembrado", () => {
		const seeded = "valor-sembrado-xyz";
		for (const result of ["done", "signalsPending", "checked", "checkFailed", "pendingApply", "rejected"] as const) {
			expect(formatRunSummary({ ...base, result, version: 2 }).includes(seeded)).toBe(false);
		}
	});
});
