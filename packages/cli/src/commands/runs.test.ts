import { describe, expect, test } from "bun:test";
import type { RunSummary } from "@wolfden-vault/core/protocol/runs";
import { EXIT } from "../messages.ts";
import type { CliSession } from "../session.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { rejection } from "../testing/session.ts";
import { runRuns } from "./runs.ts";

const RUN: RunSummary = {
	runUid: "RUNRUNRUN001",
	itemUid: "ITEMITEM0001",
	kind: "rotate",
	dryRun: false,
	status: "done",
	requestedAt: "2026-12-23T10:00:00.000Z",
	closedAt: null,
	steps: [
		{ step: "approval", status: "ok" },
		{ step: "apply", status: "failed" },
	] as RunSummary["steps"],
	result: { revision: 4 },
};

function setup(runs: RunSummary[]) {
	const out = memoryWriter();
	const queries: (string | undefined)[] = [];
	const session = {
		server: "https://vault.example.com",
		api: {
			runsList: async (uid?: string) => {
				queries.push(uid);
				return { runs };
			},
		},
	} as unknown as CliSession;
	return { out, queries, deps: { session, stdout: out.writer, stderr: memoryWriter().writer, isTTY: false, cwd: "/tmp" } };
}

describe("runRuns", () => {
	test("lista las corridas con su estado y sus pasos", async () => {
		const ctx = setup([RUN]);
		expect(await runRuns([], ctx.deps)).toBe(EXIT.ok);
		const text = ctx.out.text();
		expect(text).toContain("RUNRUNRUN001");
		expect(text).toContain("versión 4");
		expect(text).toContain("aprobación: ok");
		expect(text).toContain("aplicar en el proveedor: falló");
		expect(ctx.queries).toEqual([undefined]);
	});

	test("un item filtra por su uid", async () => {
		const ctx = setup([RUN]);
		await runRuns(["ITEMITEM0001"], ctx.deps);
		expect(ctx.queries).toEqual(["ITEMITEM0001"]);
	});

	test("--json emite sólo los campos del resumen", async () => {
		const ctx = setup([{ ...RUN, extra: "x" } as RunSummary]);
		await runRuns(["--json"], ctx.deps);
		const parsed = JSON.parse(ctx.out.text()) as Record<string, unknown>[];
		expect(parsed).toEqual([RUN as unknown as Record<string, unknown>]);
	});

	test("texto del server con secuencias de terminal sale limpio", async () => {
		const ctx = setup([{ ...RUN, status: "do\u001b[2Jne" as RunSummary["status"] }]);
		await runRuns([], ctx.deps);
		expect(ctx.out.text()).not.toContain("\u001b");
	});

	test("dos items es error de uso", async () => {
		const ctx = setup([]);
		expect((await rejection(runRuns(["ITEMITEM0001", "ITEMITEM0002"], ctx.deps))).exitCode).toBe(EXIT.usage);
	});

	test("una revisión con secuencias de terminal no se imprime en la salida humana", async () => {
		const ctx = setup([{ ...RUN, result: { revision: "4\u001b[2J\u009b" as unknown as number } }]);
		await runRuns([], ctx.deps);
		expect(ctx.out.text()).not.toContain("\u001b");
		expect(ctx.out.text()).not.toContain("\u009b");
		expect(ctx.out.text()).not.toContain("versión");
	});

	test("U+009B y U+202E en campos del server salen limpios en la salida humana y escapados en --json", async () => {
		const dirty = { ...RUN, itemUid: "IT\u009bEM\u202eX", runUid: "RU\u009bN\u202e1" };
		const human = setup([dirty]);
		await runRuns([], human.deps);
		for (const char of ["\u009b", "\u202e"]) expect(human.out.text()).not.toContain(char);
		const json = setup([dirty]);
		await runRuns(["--json"], json.deps);
		for (const char of ["\u009b", "\u202e"]) expect(json.out.text()).not.toContain(char);
		expect(json.out.text()).toContain("\\u009b");
		expect(json.out.text()).toContain("\\u202e");
	});
});
