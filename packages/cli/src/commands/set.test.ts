import { describe, expect, test } from "bun:test";
import { EXIT, MESSAGES } from "../messages.ts";
import type { RunPlan } from "../runs/execute.ts";
import type { CliSession } from "../session.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { rejection } from "../testing/session.ts";
import { runSet, type SetDeps } from "./set.ts";

const ITEM = "ITEMITEM0001";
const SECRET = "valor-super-secreto-123";

function setup() {
	const out = memoryWriter();
	const err = memoryWriter();
	const plans: RunPlan[] = [];
	const deps: SetDeps = {
		session: { api: {}, server: "https://vault.example.com" } as unknown as CliSession,
		stdout: out.writer,
		stderr: err.writer,
		isTTY: false,
		cwd: "/tmp",
		stdinIsTTY: false,
		readAll: async () => `${SECRET}\n`,
		execute: async (_session, plan) => {
			plans.push(plan);
			return { exit: EXIT.ok, runUid: "RUNRUNRUN001" };
		},
	};
	return { deps, plans, out, err };
}

describe("runSet", () => {
	test("set delega en el motor con una lectura diferida del valor por stdin", async () => {
		const ctx = setup();
		expect(await runSet([ITEM], ctx.deps)).toBe(EXIT.ok);
		const plan = ctx.plans[0] as RunPlan;
		expect(plan).toMatchObject({ itemUid: ITEM, kind: "set", dryRun: false, skipSignals: false, noBrowser: false });
		expect(await plan.readValue?.()).toBe(SECRET);
		expect(ctx.out.text()).not.toContain(SECRET);
	});

	test("un segundo positional se rechaza sin repetirlo", async () => {
		const ctx = setup();
		const error = await rejection(runSet([ITEM, SECRET], ctx.deps));
		expect(error.exitCode).toBe(EXIT.usage);
		expect(error.message).toContain(MESSAGES.setValueAsArgument);
		expect(error.message).not.toContain(SECRET);
		expect(ctx.plans).toHaveLength(0);
	});

	test("una opción con el valor pegado no lo repite", async () => {
		const ctx = setup();
		const error = await rejection(runSet([ITEM, `--clave=${SECRET}`], ctx.deps));
		expect(error.exitCode).toBe(EXIT.usage);
		expect(error.message).not.toContain(SECRET);
	});

	test("un uid que empieza con - pasa después de -- y antes da un error de uso sin repetirlo", async () => {
		const ok = setup();
		expect(await runSet(["--", "-TEMITEM0001"], ok.deps)).toBe(EXIT.ok);
		expect(ok.plans[0]).toMatchObject({ itemUid: "-TEMITEM0001", kind: "set" });
		const ctx = setup();
		const error = await rejection(runSet(["-TEMITEM0001"], ctx.deps));
		expect(error.exitCode).toBe(EXIT.usage);
		expect(error.message).toContain(MESSAGES.itemUidAsOption);
		expect(error.message).not.toContain("-TEMITEM0001");
		expect(ctx.plans).toHaveLength(0);
	});

	test("--skip-signals y --allow-weak no existen en set", async () => {
		for (const flag of ["--skip-signals", "--allow-weak", "--dry-run"]) {
			const ctx = setup();
			const error = await rejection(runSet([ITEM, flag], ctx.deps));
			expect(error.exitCode).toBe(EXIT.usage);
			expect(ctx.plans).toHaveLength(0);
		}
		const ctx = setup();
		expect((await rejection(runSet([], ctx.deps))).exitCode).toBe(EXIT.usage);
	});
});
