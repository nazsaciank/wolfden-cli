import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline/promises";

export type StepStatus = "ok" | "warn" | "fail";
export type StepResult = { name: string; status: StepStatus; detail?: string };

export function parseFlags(argv: string[]): { dryRun: boolean; yes: boolean; rest: string[] } {
	let dryRun = false;
	let yes = false;
	const rest: string[] = [];
	for (const arg of argv) {
		if (arg === "--dry-run") dryRun = true;
		else if (arg === "--yes") yes = true;
		else rest.push(arg);
	}
	return { dryRun, yes, rest };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Precondición: en corrida real un fallo es FALLA y frena; con `--dry-run` es AVISO y sigue. */
export async function checkPrecondition(name: string, fn: () => Promise<string | void>, ctx: { dryRun: boolean; results: StepResult[] }): Promise<void> {
	try {
		const detail = await fn();
		ctx.results.push({ name, status: "ok", detail: detail || undefined });
	} catch (error) {
		ctx.results.push({ name, status: ctx.dryRun ? "warn" : "fail", detail: message(error) });
		if (!ctx.dryRun) throw error;
	}
}

/** Paso de acción: nunca es AVISO. Registra OK o FALLA y re-tira para frenar en el primer error. */
export async function runStep(name: string, fn: () => Promise<string | void>, results: StepResult[]): Promise<void> {
	try {
		const detail = await fn();
		results.push({ name, status: "ok", detail: detail || undefined });
	} catch (error) {
		results.push({ name, status: "fail", detail: message(error) });
		throw error;
	}
}

/**
 * Para el `catch` final de un script: si el error no dejó una FALLA en el resumen, la registra. Sin esto un error tragado termina en OK y con
 * salida 0.
 */
export function recordUnexpectedError(results: StepResult[], error: unknown): void {
	if (!results.some((result) => result.status === "fail")) results.push({ name: "error inesperado", status: "fail", detail: message(error) });
}

const LABEL: Record<StepStatus, string> = { ok: "OK    ", warn: "AVISO ", fail: "FALLA " };

export function summaryExitCode(results: StepResult[]): number {
	return results.some((result) => result.status === "fail") ? 1 : 0;
}

export function printSummary(results: StepResult[]): void {
	console.log("\nResumen");
	for (const result of results) console.log(`  ${LABEL[result.status]} ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
	const failed = results.filter((result) => result.status === "fail").length;
	const warned = results.filter((result) => result.status === "warn").length;
	console.log(failed > 0 ? `\nFALLA (${failed} paso${failed === 1 ? "" : "s"})` : warned > 0 ? `\nOK con ${warned} aviso${warned === 1 ? "" : "s"}` : "\nOK");
	if (failed > 0) process.exitCode = 1;
}

export async function waitFor(
	check: () => Promise<boolean>,
	opts: { timeoutMs: number; intervalMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<boolean> {
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const deadline = now() + opts.timeoutMs;
	while (true) {
		if (await check().catch(() => false)) return true;
		if (now() >= deadline) return false;
		await sleep(opts.intervalMs);
	}
}

/** Corre un comando y devuelve stdout; tira con el stderr si sale != 0. Sin shell: los argumentos no se interpolan. */
export function sh(cmd: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(cmd[0], cmd.slice(1), { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) {
				const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
				reject(new Error(missing ? `${cmd[0]} no está instalado` : (stderr || stdout).trim().split("\n")[0] || `${cmd[0]} falló`));
				return;
			}
			resolve(stdout.trim());
		});
	});
}

export async function hasCommand(cmd: string): Promise<boolean> {
	const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
	const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
	for (const dir of dirs) {
		for (const ext of exts) {
			try {
				await access(join(dir, cmd + ext), constants.X_OK);
				return true;
			} catch {
				// siguiente candidato
			}
		}
	}
	return false;
}

/** Respuesta afirmativa a una confirmación: `s`, `si`, `sí`, `y` o `yes`, sin importar mayúsculas. Cualquier otra cosa (incluido Enter) es no. */
export function isYes(answer: string): boolean {
	return /^(s|si|sí|y|yes)$/i.test(answer.trim());
}

/** Pregunta en la terminal. Sin terminal interactiva devuelve false: nunca confirma solo. */
export async function confirm(question: string): Promise<boolean> {
	if (!process.stdin.isTTY) {
		console.log(`${question} (sin terminal interactiva: se toma como no)`);
		return false;
	}
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return isYes(await rl.question(`${question} [s/N] `));
	} finally {
		rl.close();
	}
}
