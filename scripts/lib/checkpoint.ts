import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

export type StepStatus = "ok" | "warn" | "fail";
export type StepResult = { name: string; status: StepStatus; detail?: string };

export function parseFlags(argv: string[]): { dryRun: boolean; yes: boolean; url: string | null; rest: string[] } {
	let dryRun = false;
	let yes = false;
	let url: string | null = null;
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--dry-run") dryRun = true;
		else if (arg === "--yes") yes = true;
		else if (arg === "--url") url = argv[++i] ?? null;
		else rest.push(arg);
	}
	return { dryRun, yes, url, rest };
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

export const DEPLOY_ENV_FILE = ".env.deploy.local";

/**
 * Lee `NEXT_PUBLIC_APP_URL` SÓLO de `--url` o del archivo local ignorado por git. Nunca del entorno: Bun carga `.env`/`.env.local` solo,
 * y ahí la URL de desarrollo es `http://localhost:3000`. Nunca imprime el archivo.
 */
export async function readAppUrl(flagUrl: string | null, readText: (path: string) => Promise<string> = (path) => readFile(path, "utf8")): Promise<string | null> {
	if (flagUrl) return flagUrl.replace(/\/$/, "");
	try {
		const text = await readText(DEPLOY_ENV_FILE);
		const match = text.match(/^\s*NEXT_PUBLIC_APP_URL\s*=\s*["']?([^"'\s#]+)/m);
		if (match) return match[1].replace(/\/$/, "");
	} catch {
		// sin archivo: no hay URL
	}
	return null;
}
