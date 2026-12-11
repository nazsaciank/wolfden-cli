import { spawn } from "node:child_process";
import { EXIT_MACOS_NO_RUNNER } from "./check-cli-runners.ts";
import { parseFlags } from "./lib/checkpoint.ts";

/**
 * Checkpoint 1 en un comando: `bun run first-release`. Encadena las etapas en orden con la terminal heredada (los prompts son del dueño) y frena
 * en la primera FALLA. `--dry-run` se propaga a todas. La única excepción es macOS sin runner en `cli:check-runners` (código 10), que es AVISO.
 */

export type StageVerdict = "OK" | "AVISO" | "FALLA";

export const MACOS_NOTICE = "macOS sin runner: correr cd ../wolfden-cli && bun run cli:check-runners --only macos-latest en el UAT";

export const STAGES = [
	{ name: "check:public", args: ["run", "check:public", "--history"] },
	{ name: "github:setup", args: ["run", "github:setup"] },
	{ name: "cli:check-runners", args: ["run", "cli:check-runners"] },
	{ name: "npm:bootstrap", args: ["run", "npm:bootstrap"] },
	{ name: "release", args: ["run", "release"] },
	{ name: "npm:bootstrap --deprecate-placeholders", args: ["run", "npm:bootstrap", "--deprecate-placeholders"] },
] as const;

export function classifyStageExit(stage: string, code: number | null): StageVerdict {
	if (code === 0) return "OK";
	if (code === EXIT_MACOS_NO_RUNNER && stage === "cli:check-runners") return "AVISO";
	return "FALLA";
}

function runStage(args: readonly string[]): Promise<number | null> {
	return new Promise((resolve) => {
		const child = spawn("bun", [...args], { stdio: "inherit" });
		child.on("error", () => resolve(null));
		child.on("close", (code) => resolve(code));
	});
}

async function main(): Promise<void> {
	const { dryRun } = parseFlags(process.argv.slice(2));
	console.log("Antes de empezar, esto no se automatiza:");
	console.log("  1. Organización `wolfden-vault` creada en npmjs.com");
	console.log("  2. 2FA activo en tu cuenta de npm");
	console.log("  3. `gh auth status` con permisos de administración del repo (si falta: gh auth refresh -s admin:org,repo,workflow)");
	console.log("Durante la corrida: aprobar el environment `release` y mergear el PR de hashes (te lo pregunta el script).");
	console.log("Si se corta, volvé a correr `bun run first-release`: cada etapa es idempotente y retoma donde quedó.\n");

	const rows: { name: string; verdict: StageVerdict | "NO CORRIÓ"; detail?: string }[] = [];
	let stopped = false;
	for (const stage of STAGES) {
		if (stopped) {
			rows.push({ name: stage.name, verdict: "NO CORRIÓ" });
			continue;
		}
		const args = dryRun ? [...stage.args, "--dry-run"] : [...stage.args];
		console.log(`\n=== ${stage.name}${dryRun ? " (dry-run)" : ""} ===`);
		const code = await runStage(args);
		const verdict = classifyStageExit(stage.name, code);
		rows.push({ name: stage.name, verdict, detail: verdict === "OK" ? undefined : verdict === "AVISO" ? MACOS_NOTICE : `código ${code ?? "señal"}` });
		if (verdict === "FALLA") stopped = true;
	}

	console.log("\nResumen de first-release");
	for (const row of rows) console.log(`  ${row.verdict.padEnd(10)} ${row.name}${row.detail ? ` — ${row.detail}` : ""}`);
	const failed = rows.some((row) => row.verdict === "FALLA");
	const warned = rows.some((row) => row.verdict === "AVISO");
	console.log(failed ? "\nFALLA" : warned ? "\nOK con avisos" : "\nOK");
	if (failed) process.exitCode = 1;
}

if (import.meta.main) await main();
