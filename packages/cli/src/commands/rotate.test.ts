import { describe, expect, test } from "bun:test";
import { EXIT, MESSAGES } from "../messages.ts";
import type { RunPlan } from "../runs/execute.ts";
import type { CliSession } from "../session.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { rejection } from "../testing/session.ts";
import type { RunCommandDeps } from "./execute-deps.ts";
import { runRotate } from "./rotate.ts";

const ITEM = "ITEMITEM0001";

function setup(exit: number = EXIT.ok) {
	const out = memoryWriter();
	const err = memoryWriter();
	const plans: RunPlan[] = [];
	let sessions = 0;
	const deps: RunCommandDeps = {
		session: { api: {}, server: "https://vault.example.com" } as unknown as CliSession,
		openSession: async () => {
			sessions += 1;
			throw new Error("no debe abrirse");
		},
		stdout: out.writer,
		stderr: err.writer,
		isTTY: false,
		cwd: "/tmp",
		execute: async (_session, plan) => {
			plans.push(plan);
			return { exit, runUid: "RUNRUNRUN001" };
		},
	};
	return { deps, plans, out, err, sessions: () => sessions };
}

describe("runRotate", () => {
	test("rotate arma una corrida de rotación y devuelve su salida", async () => {
		const ctx = setup(EXIT.pending);
		expect(await runRotate([ITEM], ctx.deps)).toBe(EXIT.pending);
		expect(ctx.plans).toEqual([{ itemUid: ITEM, kind: "rotate", dryRun: false, skipSignals: false, allowWeakRecipe: false, noBrowser: false }]);
	});

	test("--dry-run, --skip-signals y --no-browser pasan al motor", async () => {
		const ctx = setup();
		await runRotate([ITEM, "--dry-run", "--skip-signals", "--no-browser"], ctx.deps);
		expect(ctx.plans[0]).toMatchObject({ kind: "rotate", dryRun: true, skipSignals: true, noBrowser: true });
	});

	test("--restore n es una corrida restore", async () => {
		const ctx = setup();
		await runRotate([ITEM, "--restore", "3"], ctx.deps);
		expect(ctx.plans[0]).toMatchObject({ kind: "restore", restoreRevision: 3, dryRun: false });
	});

	test("--restore inválido o con --dry-run es error de uso sin abrir sesión ni ejecutar", async () => {
		for (const args of [
			[ITEM, "--restore", "0"],
			[ITEM, "--restore", "x"],
			[ITEM, "--restore", "-1"],
			[ITEM, "--restore", "1.5"],
			[ITEM, "--restore", "3", "--dry-run"],
		]) {
			const ctx = setup();
			const error = await rejection(runRotate(args, ctx.deps));
			expect(error.exitCode).toBe(EXIT.usage);
			expect(ctx.plans).toHaveLength(0);
			expect(ctx.sessions()).toBe(0);
		}
	});

	test("más de un item, ningún item o una opción desconocida es error de uso", async () => {
		for (const args of [[ITEM, "OTRO00000002"], [], [ITEM, "--value", "x"]]) {
			const ctx = setup();
			const error = await rejection(runRotate(args, ctx.deps));
			expect(error.exitCode).toBe(EXIT.usage);
			expect(ctx.plans).toHaveLength(0);
		}
	});

	test("un uid que empieza con - pasa después de --", async () => {
		const ctx = setup();
		await runRotate(["--restore", "2", "--", "-TEMITEM0001"], ctx.deps);
		expect(ctx.plans[0]).toMatchObject({ itemUid: "-TEMITEM0001", kind: "restore", restoreRevision: 2 });
	});

	test("un uid que empieza con - antes de -- da un error de uso que explica cómo pasarlo", async () => {
		for (const args of [["-TEMITEM0001"], ["--dry-run", "-TEMITEM0001"]]) {
			const ctx = setup();
			const error = await rejection(runRotate(args, ctx.deps));
			expect(error.exitCode).toBe(EXIT.usage);
			expect(error.message).toContain(MESSAGES.itemUidAsOption);
			expect(error.message).not.toContain("-TEMITEM0001");
			expect(ctx.plans).toHaveLength(0);
			expect(ctx.sessions()).toBe(0);
		}
	});

	test("--allow-weak llega al motor como allowWeakRecipe; sin la bandera queda apagado", async () => {
		const on = setup();
		await runRotate([ITEM, "--allow-weak"], on.deps);
		expect(on.plans[0]?.allowWeakRecipe).toBe(true);
		const off = setup();
		await runRotate([ITEM], off.deps);
		expect(off.plans[0]?.allowWeakRecipe).toBe(false);
	});

	test("la negativa por receta débil menciona --allow-weak", () => {
		expect(MESSAGES.recipeWeak).toContain("--allow-weak");
	});
});
