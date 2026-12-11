import { checkPrecondition, hasCommand, parseFlags, printSummary, runStep, sh, waitFor, type StepResult } from "./lib/checkpoint";

/**
 * Checkpoint de runners en un comando: `bun run cli:check-runners`. Dispara el workflow `cli-runners.yml` (sólo `workflow_dispatch`),
 * espera y resume OK/FALLA por runner. Con `--dry-run` sólo hace lecturas y muestra los comandos de escritura sin ejecutarlos.
 * Prueba lo que está en `origin/main`, así que exige que el HEAD local ya esté pusheado; y sigue sólo el run que disparó.
 * También verifica en el log del run que una máscara registrada por stderr (como hace el CLI, C-CR-01) tapa un canario en todos los runners.
 */

const REPO = "nazsaciank/wolfden-cli";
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

export type Job = { name: string; status?: string; conclusion: string | null; startedAt?: string | null; databaseId?: number; steps?: unknown[] };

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

export const EXIT_MACOS_NO_RUNNER = 10;
/** Tope total de la espera por un run. */
export const RUN_TIMEOUT_MS = 45 * 60_000;
/** Cuánto espera a que GitHub asigne un runner de macOS antes de cancelar y reintentar una vez. */
export const MACOS_QUEUE_LIMIT_MS = 15 * 60_000;
const POLL_INTERVAL_MS = 20_000;

export const RUNNERS = ["ubuntu-latest", "windows-latest", "macos-latest"] as const;

/** Nombre del runner a partir del nombre del job (`cli (ubuntu-latest)`). */
export function runnerOf(job: Pick<Job, "name">): string {
	return /\(([^)]+)\)/.exec(job.name)?.[1] ?? job.name;
}

/** El job llegó a ejecutar: tiene fecha de inicio real o salió de la cola. */
export function jobStarted(job: Job): boolean {
	if (job.startedAt && !job.startedAt.startsWith("0001-")) return true;
	return job.status !== undefined && job.status !== "queued" && job.status !== "waiting" && job.status !== "pending" && job.conclusion !== "cancelled";
}

export type Classification = { results: StepResult[]; exitCode: number; retryMacos: boolean };

/**
 * Gate de la publicación, cerrado por defecto. Ubuntu y windows: todo lo que no sea `success` es FALLA (incluido seguir en cola o en curso al
 * vencer la espera). macOS que llegó a ejecutar y no terminó en `success` es FALLA. Sólo un macOS que nunca ejecutó tras el reintento es AVISO;
 * antes del reintento pide reintentar. FALLA precede a AVISO. Pura: sin red ni reloj.
 */
export function classifyRunners(jobs: Job[], opts: { retried: boolean }): Classification {
	const results: StepResult[] = [];
	let retryMacos = false;
	let warned = false;
	for (const job of jobs) {
		const runner = runnerOf(job);
		const name = `runner ${runner}`;
		const state = job.conclusion ?? job.status ?? "sin terminar";
		if (job.conclusion === "success") {
			results.push({ name, status: "ok", detail: "success" });
			continue;
		}
		if (runner.startsWith("macos") && !jobStarted(job)) {
			if (!opts.retried) {
				retryMacos = true;
				results.push({ name, status: "warn", detail: "sin runner todavía: se reintenta una vez" });
			} else {
				warned = true;
				results.push({ name, status: "warn", detail: "AVISO macos-latest: GitHub no asignó runner" });
			}
			continue;
		}
		results.push({ name, status: "fail", detail: state });
	}
	const failed = results.some((result) => result.status === "fail");
	const exitCode = failed ? 1 : warned || retryMacos ? EXIT_MACOS_NO_RUNNER : 0;
	return { results, exitCode, retryMacos: retryMacos && !failed };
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

/** `--only macos-latest` limita el chequeo a macOS; cualquier otro valor es un error de uso. */
export function parseOnly(rest: string[]): "macos-latest" | null {
	const index = rest.indexOf("--only");
	if (index === -1) return null;
	if (rest[index + 1] !== "macos-latest") throw new Error("--only sólo admite macos-latest");
	return "macos-latest";
}

async function listDispatchRuns(): Promise<RunSummary[]> {
	const raw = await sh(["gh", "run", "list", "--repo", REPO, `--workflow=${WORKFLOW}`, "--event", "workflow_dispatch", "--limit", "20", "--json", "databaseId,createdAt,headSha,event"]);
	const runs = JSON.parse(raw) as unknown;
	if (!Array.isArray(runs)) throw new Error("gh run list no devolvió una lista");
	return runs as RunSummary[];
}

async function readJobs(runId: string): Promise<Job[]> {
	return parseJobs(await sh(["gh", "run", "view", runId, "--repo", REPO, "--json", "jobs"]));
}

async function dispatch(only: "macos-latest" | null, headSha: string): Promise<string> {
	const known = new Set((await listDispatchRuns()).map((run) => run.databaseId));
	const since = Date.now();
	const args = ["gh", "workflow", "run", WORKFLOW, "--repo", REPO, "--ref", "main"];
	if (only) args.push("-f", "os=macos");
	await sh(args);
	let runId = "";
	const found = await waitFor(
		async () => {
			const run = pickDispatchedRun(await listDispatchRuns(), { since, headSha, known });
			if (run) runId = String(run.databaseId);
			return run !== null;
		},
		{ timeoutMs: FIND_RUN_TIMEOUT_MS, intervalMs: 5_000 },
	);
	if (!found) throw new Error("no apareció un run nuevo de este commit");
	return runId;
}

/** Espera a que ubuntu/windows terminen y macOS termine o lleve `MACOS_QUEUE_LIMIT_MS` en cola. Devuelve los jobs a clasificar. */
async function waitForJobs(runId: string, only: "macos-latest" | null): Promise<Job[]> {
	const started = Date.now();
	let last: Job[] = [];
	const wanted = (jobs: Job[]) => jobs.filter((job) => (only ? runnerOf(job) === only : true));
	await waitFor(
		async () => {
			last = wanted(await readJobs(runId));
			const done = last.every((job) => {
				if (job.status === "completed") return true;
				return runnerOf(job).startsWith("macos") && !jobStarted(job) && Date.now() - started >= MACOS_QUEUE_LIMIT_MS;
			});
			return done && last.length > 0;
		},
		{ timeoutMs: RUN_TIMEOUT_MS, intervalMs: POLL_INTERVAL_MS },
	);
	return last;
}

async function main(): Promise<void> {
	const { dryRun, rest } = parseFlags(process.argv.slice(2));
	const results: StepResult[] = [];
	const ctx = { dryRun, results };
	let headSha = "";
	let exitCode = 0;

	try {
		const only = parseOnly(rest);
		await checkPrecondition("gh instalado", async () => {
			if (!(await hasCommand("gh"))) throw new Error("instalá GitHub CLI (gh)");
		}, ctx);
		await checkPrecondition("gh logueado", async () => {
			await sh(["gh", "auth", "status"]);
		}, ctx);
		await checkPrecondition("HEAD publicado en origin/main", async () => {
			await sh(["git", "fetch", "--quiet", "origin", "main"]);
			headSha = await sh(["git", "rev-parse", "HEAD"]);
			if (headSha !== (await sh(["git", "rev-parse", "origin/main"]))) throw new Error("HEAD no coincide con origin/main: pusheá primero (bun run github:setup)");
			return headSha.slice(0, 12);
		}, ctx);
		await checkPrecondition(`${WORKFLOW} presente en origin/main`, async () => {
			const tree = await sh(["git", "ls-tree", "--name-only", "origin/main", `.github/workflows/${WORKFLOW}`]);
			if (!tree) throw new Error("el workflow todavía no está en origin/main: pusheá primero (bun run github:setup)");
		}, ctx);

		if (dryRun) {
			const target = only ?? RUNNERS.join(", ");
			results.push({ name: `(dry-run) gh workflow run ${WORKFLOW} --repo ${REPO} --ref main${only ? " -f os=macos" : ""}`, status: "warn", detail: `runners: ${target}; no se ejecuta` });
			results.push({ name: "(dry-run) esperar jobs, reintentar macOS una vez si no hay runner, gh run view --log (canario)", status: "warn", detail: "no se ejecuta" });
			return;
		}

		let runId = "";
		await runStep("disparar el workflow", async () => {
			runId = await dispatch(only, headSha);
			return `run ${runId}`;
		}, results);
		let jobs = await waitForJobs(runId, only);
		const origin = new Map<number, string>();
		for (const job of jobs) if (typeof job.databaseId === "number") origin.set(job.databaseId, runId);

		let classification = classifyRunners(jobs, { retried: false });
		if (classification.retryMacos) {
			await runStep("macOS sin runner: cancelar y relanzar una vez", async () => {
				await sh(["gh", "run", "cancel", runId, "--repo", REPO]).catch(() => undefined);
				const retryId = await dispatch("macos-latest", headSha);
				const retryJobs = await waitForJobs(retryId, "macos-latest");
				await sh(["gh", "run", "cancel", retryId, "--repo", REPO]).catch(() => undefined);
				const retryMacos = (await readJobs(retryId)).filter((job) => runnerOf(job) === "macos-latest");
				jobs = [...jobs.filter((job) => runnerOf(job) !== "macos-latest"), ...(retryMacos.length > 0 ? retryMacos : retryJobs)];
				for (const job of retryMacos) if (typeof job.databaseId === "number") origin.set(job.databaseId, retryId);
				return `run ${retryId}`;
			}, results);
			classification = classifyRunners(jobs, { retried: true });
		}
		results.push(...classification.results);
		exitCode = classification.exitCode;

		// Máscaras: sólo en los runners que terminaron bien (el que falló ya figura como FALLA).
		const finished = jobs.filter((job) => job.conclusion === "success" && typeof job.databaseId === "number");
		if (finished.length > 0) {
			await runStep("máscaras por stderr en el log", async () => {
				const checks: StepResult[] = [];
				for (const job of finished) {
					const log = await sh(["gh", "run", "view", origin.get(job.databaseId as number) ?? runId, "--repo", REPO, "--job", String(job.databaseId), "--log"]);
					checks.push(...maskResults(log, [job.name]));
				}
				results.push(...checks);
				if (checks.some((check) => check.status === "fail")) throw new Error("el canario no quedó tapado en algún runner");
				return `${checks.length} runner(s)`;
			}, results).catch(() => {
				exitCode = 1;
			});
		}
	} catch {
		exitCode = 1;
	} finally {
		printSummary(results);
		if (results.some((result) => result.status === "fail")) exitCode = 1;
		if (!dryRun) process.exitCode = exitCode;
	}
}

if (import.meta.main) await main();
