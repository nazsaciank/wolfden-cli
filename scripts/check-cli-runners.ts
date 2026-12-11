import { checkPrecondition, hasCommand, parseFlags, printSummary, runStep, sh, waitFor, type StepResult } from "./lib/checkpoint";

/**
 * Checkpoint de runners en un comando: `bun run cli:check-runners`. Dispara el workflow `cli-runners.yml` (sólo `workflow_dispatch`),
 * espera y resume OK/FALLA por runner. Con `--dry-run` sólo hace lecturas y muestra los comandos de escritura sin ejecutarlos.
 * Prueba lo que está en `origin/main`, así que exige que el HEAD local ya esté pusheado; y sigue sólo el run que disparó.
 * También verifica en el log del run que una máscara registrada por stderr (como hace el CLI, C-CR-01) tapa un canario en todos los runners.
 */

const WORKFLOW = "cli-runners.yml";
/** Margen para el reloj de GitHub contra el local al filtrar por `createdAt`. */
const CLOCK_SKEW_MS = 60_000;
const FIND_RUN_TIMEOUT_MS = 2 * 60_000;

export type RunSummary = { databaseId: number; createdAt: string; headSha: string; event: string };

/**
 * El run que disparó ESTA corrida: evento `workflow_dispatch`, del commit local, creado después del dispatch y que no existía antes.
 * Si hay más de uno, el más nuevo. Sin candidato devuelve null: nunca cae a "el último run" (podría ser uno viejo y verde).
 */
export function pickDispatchedRun(runs: RunSummary[], input: { since: number; headSha: string; known: ReadonlySet<number> }): RunSummary | null {
	const candidates = runs.filter((run) => {
		const created = Date.parse(run.createdAt);
		return run.event === "workflow_dispatch" && run.headSha === input.headSha && !input.known.has(run.databaseId) && Number.isFinite(created) && created >= input.since - CLOCK_SKEW_MS;
	});
	candidates.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
	return candidates[0] ?? null;
}

type Job = { name: string; conclusion: string | null; databaseId?: number; steps?: unknown[] };

/** Jobs del JSON de `gh run view --json jobs`. Un JSON roto o sin jobs tira: nunca termina en un OK vacío. */
export function parseJobs(raw: string): Job[] {
	let jobs: unknown;
	try {
		jobs = (JSON.parse(raw) as { jobs?: unknown }).jobs;
	} catch {
		throw new Error("gh run view devolvió un JSON inválido");
	}
	if (!Array.isArray(jobs)) throw new Error("gh run view no devolvió la lista de jobs");
	if (jobs.length === 0) throw new Error("el run no tiene jobs");
	return jobs as Job[];
}

/** Resultado por runner a partir del JSON de `gh run view --json jobs`. */
export function jobResults(raw: string): StepResult[] {
	return parseJobs(raw).map((job) => ({ name: `runner ${job.name}`, status: job.conclusion === "success" ? "ok" : "fail", detail: jobDetail(job) }));
}

/** Un job cancelado sin ningún step nunca consiguió runner: es falta de capacidad de GitHub (pasa con macOS), no un problema del CLI. */
function jobDetail(job: Job): string {
	if (job.conclusion === "cancelled" && (job.steps?.length ?? 0) === 0) return "GitHub no le asignó runner (capacidad): volvé a correr más tarde";
	return job.conclusion ?? "sin terminar";
}

/** Canario de `cli-runners.yml`: el workflow lo arma en runtime para que no salga en claro en el encabezado del step. */
export const MASK_CANARY = "wfd-mask-canary-7f3c91";
/** Prefijos con los que el workflow imprime el canario: en el mismo step que registra la máscara y en uno posterior. */
export const MASK_MARKERS = ["canary-same-step", "canary-later-step"] as const;

/**
 * Por runner, a partir de `gh run view --log` (líneas `job<TAB>step<TAB>texto`): OK si el canario nunca sale en claro y cada marcador aparece
 * como `marcador: ***`. El canario en claro significa que el runner no toma `::add-mask::` desde stderr y el CLI tiene que cambiar.
 */
export function maskResults(log: string, jobNames: string[], canary: string = MASK_CANARY): StepResult[] {
	const lines = log.split(/\r?\n/);
	return jobNames.map((job): StepResult => {
		const own = lines.filter((line) => line.startsWith(`${job}\t`));
		const name = `máscara por stderr ${job}`;
		if (own.length === 0) return { name, status: "fail", detail: "el log no tiene líneas de este runner" };
		if (own.some((line) => line.includes(canary))) {
			return { name, status: "fail", detail: "el canario sale en claro: el runner no toma ::add-mask:: desde stderr (revisar C-CR-01)" };
		}
		const missing = MASK_MARKERS.filter((marker) => !own.some((line) => line.includes(`${marker}: ***`)));
		if (missing.length > 0) return { name, status: "fail", detail: `no aparece *** en ${missing.join(", ")} (¿corrió el step del canario?)` };
		return { name, status: "ok", detail: "canario tapado en el mismo step y en uno posterior" };
	});
}

async function listDispatchRuns(): Promise<RunSummary[]> {
	const raw = await sh(["gh", "run", "list", `--workflow=${WORKFLOW}`, "--event", "workflow_dispatch", "--limit", "20", "--json", "databaseId,createdAt,headSha,event"]);
	const runs = JSON.parse(raw) as unknown;
	if (!Array.isArray(runs)) throw new Error("gh run list no devolvió una lista");
	return runs as RunSummary[];
}

async function main(): Promise<void> {
	const { dryRun } = parseFlags(process.argv.slice(2));
	const results: StepResult[] = [];
	const ctx = { dryRun, results };
	let headSha = "";

	try {
		await checkPrecondition("gh instalado", async () => {
			if (!(await hasCommand("gh"))) throw new Error("instalá GitHub CLI (gh)");
		}, ctx);
		await checkPrecondition("gh logueado", async () => {
			await sh(["gh", "auth", "status"]);
		}, ctx);
		await checkPrecondition("HEAD publicado en origin/main", async () => {
			await sh(["git", "fetch", "--quiet", "origin", "main"]);
			headSha = await sh(["git", "rev-parse", "HEAD"]);
			if (headSha !== (await sh(["git", "rev-parse", "origin/main"]))) throw new Error("HEAD no coincide con origin/main: pusheá primero (bun run ship)");
			return headSha.slice(0, 12);
		}, ctx);
		await checkPrecondition(`${WORKFLOW} presente en origin/main`, async () => {
			const tree = await sh(["git", "ls-tree", "--name-only", "origin/main", `.github/workflows/${WORKFLOW}`]);
			if (!tree) throw new Error("el workflow todavía no está en origin/main: pusheá primero (bun run ship)");
		}, ctx);

		if (dryRun) {
			results.push({ name: `(dry-run) gh workflow run ${WORKFLOW} --ref main`, status: "warn", detail: "no se ejecuta" });
			results.push({ name: "(dry-run) buscar el run nuevo + gh run watch + gh run view --json jobs + gh run view --log (canario)", status: "warn", detail: "no se ejecuta" });
			return;
		}

		let known = new Set<number>();
		await runStep("runs previos del workflow", async () => {
			known = new Set((await listDispatchRuns()).map((run) => run.databaseId));
			return `${known.size} run(s)`;
		}, results);
		const since = Date.now();
		await runStep(`gh workflow run ${WORKFLOW}`, async () => void (await sh(["gh", "workflow", "run", WORKFLOW, "--ref", "main"])), results);

		let runId = "";
		await runStep(
			"buscar el run creado",
			async () => {
				let lastError = "";
				const found = await waitFor(
					async () => {
						try {
							const run = pickDispatchedRun(await listDispatchRuns(), { since, headSha, known });
							if (run) runId = String(run.databaseId);
							return run !== null;
						} catch (error) {
							lastError = error instanceof Error ? error.message : String(error);
							return false;
						}
					},
					{ timeoutMs: FIND_RUN_TIMEOUT_MS, intervalMs: 5_000 },
				);
				if (!found) throw new Error(`no apareció un run nuevo de este commit${lastError ? ` (${lastError})` : ""}`);
				return `run ${runId}`;
			},
			results,
		);
		// `gh run watch` sale != 0 si el run falla; el detalle por runner sale de `gh run view`, que sí tiene que funcionar.
		await sh(["gh", "run", "watch", runId, "--exit-status"]).catch(() => undefined);
		// Sólo los runners que terminaron bien tienen log que revisar: el que falló ya figura como FALLA en "resultado por runner".
		let finished: Job[] = [];
		await runStep(
			"resultado por runner",
			async () => {
				const raw = await sh(["gh", "run", "view", runId, "--json", "jobs"]);
				finished = parseJobs(raw).filter((job) => job.conclusion === "success" && typeof job.databaseId === "number");
				const jobs = jobResults(raw);
				results.push(...jobs);
				return `${jobs.length} runner(s)`;
			},
			results,
		);
		await runStep(
			"máscaras por stderr en el log",
			async () => {
				if (finished.length === 0) throw new Error("ningún runner terminó bien: no hay log para revisar");
				// Log por job: el `--log` del run entero falla si algún job nunca arrancó ("log not found").
				const checks: StepResult[] = [];
				for (const job of finished) checks.push(...maskResults(await sh(["gh", "run", "view", runId, "--job", String(job.databaseId), "--log"]), [job.name]));
				results.push(...checks);
				return `${checks.length} runner(s)`;
			},
			results,
		);
	} catch {
		// el resumen ya tiene el paso que falló
	} finally {
		printSummary(results);
	}
}

if (import.meta.main) await main();
