import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { createInterface } from "node:readline";
import { CLI_VERSION } from "../packages/cli/src/version.ts";
import { checkPrecondition, hasCommand, parseFlags, printSummary, runStep, sh, type StepResult } from "./lib/checkpoint";

/**
 * Release del CLI en un comando: `bun run release:cli`. Compila, genera SHA256SUMS y verifica `--version`.
 * `--dry-run` no publica nada. Sin `--dry-run` (sólo lo corre el dueño) crea el release `cli-v<versión>` con `gh` y verifica los assets.
 * El tag apunta SIEMPRE al commit compilado (`--target <sha de HEAD>`), y HEAD tiene que ser `origin/main`: binarios y fuente publicada no divergen.
 * Flags: `--dry-run`, `--yes` (sin prompt), `--host-only` (compila sólo el target nativo; sólo con `--dry-run`).
 */

const DIST = "dist";
const TARGETS = [
	{ target: "bun-darwin-arm64", os: "darwin", arch: "arm64", ext: "" },
	{ target: "bun-darwin-x64", os: "darwin", arch: "x64", ext: "" },
	{ target: "bun-linux-x64", os: "linux", arch: "x64", ext: "" },
	{ target: "bun-linux-arm64", os: "linux", arch: "arm64", ext: "" },
	{ target: "bun-windows-x64", os: "windows", arch: "x64", ext: ".exe" },
] as const;

const fileName = (t: (typeof TARGETS)[number]) => `wolfden-${t.os}-${t.arch}${t.ext}`;
const sha256 = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

function hostTarget() {
	const os = platform() === "win32" ? "windows" : platform();
	const cpu = arch() === "arm64" ? "arm64" : "x64";
	return TARGETS.find((t) => t.os === os && t.arch === cpu);
}

const confirm = async (question: string): Promise<boolean> => {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await new Promise<string>((resolve) => rl.question(`${question} [s/N] `, resolve));
	rl.close();
	return /^(s|si|sí|y|yes)$/i.test(answer.trim());
};

async function main(): Promise<void> {
	const { dryRun, yes, rest } = parseFlags(process.argv.slice(2));
	const hostOnly = rest.includes("--host-only");
	const results: StepResult[] = [];
	const ctx = { dryRun, results };
	const tag = `cli-v${CLI_VERSION}`;
	const targets = hostOnly ? TARGETS.filter((t) => t === hostTarget()) : [...TARGETS];
	let ghReady = false;
	let headSha = "";

	try {
		// Un release real con un solo binario no se puede completar después: la corrida siguiente sólo verificaría assets.
		await checkPrecondition("--host-only sólo con --dry-run", async () => {
			if (hostOnly && !dryRun) throw new Error("--host-only publicaría un release incompleto: usalo con --dry-run");
		}, { dryRun: false, results });
		await checkPrecondition("Bun instalado", async () => {
			if (!(await hasCommand("bun"))) throw new Error("instalá Bun");
		}, { dryRun: false, results });
		await checkPrecondition("CLI_VERSION es semver", async () => {
			if (!/^\d+\.\d+\.\d+$/.test(CLI_VERSION)) throw new Error(`'${CLI_VERSION}' no es semver`);
			return CLI_VERSION;
		}, { dryRun: false, results });
		if (hostOnly && targets.length === 0) {
			results.push({ name: "target del host", status: "fail", detail: "plataforma sin target soportado" });
			throw new Error("sin target");
		}
		await checkPrecondition("rama main", async () => {
			const branch = await sh(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
			if (branch !== "main") throw new Error(`estás en '${branch}': pasá a main`);
		}, ctx);
		await checkPrecondition("árbol limpio", async () => {
			if (await sh(["git", "status", "--porcelain"])) throw new Error("hay cambios sin commitear");
		}, ctx);
		await checkPrecondition("HEAD publicado en origin/main", async () => {
			await sh(["git", "fetch", "--quiet", "origin", "main"]);
			headSha = await sh(["git", "rev-parse", "HEAD"]);
			const remote = await sh(["git", "rev-parse", "origin/main"]);
			if (headSha !== remote) throw new Error("HEAD no coincide con origin/main: pusheá primero con `bun run ship`");
			return headSha.slice(0, 12);
		}, ctx);
		await checkPrecondition("gh instalado y logueado", async () => {
			if (!(await hasCommand("gh"))) throw new Error("instalá GitHub CLI (gh) y corré `gh auth login`");
			await sh(["gh", "auth", "status"]);
			ghReady = true;
		}, ctx);
		let existingRelease = false;
		if (ghReady) {
			try {
				await sh(["gh", "release", "view", tag]);
				existingRelease = true;
			} catch {
				// no existe: lo esperado
			}
		}
		// Un release ya publicado no es un error: se verifican sus assets y se sale OK sin recrear (idempotente).
		if (!existingRelease) {
			await checkPrecondition(`tag ${tag} inexistente`, async () => {
				if (await sh(["git", "tag", "-l", tag])) throw new Error(`el tag ${tag} ya existe localmente`);
				// Un tag que quedó en el remoto (release borrado) lo reusaría `gh` sin avisar, apuntando a otro commit.
				if (await sh(["git", "ls-remote", "--tags", "origin", `refs/tags/${tag}`])) throw new Error(`el tag ${tag} ya existe en origin`);
			}, ctx);
		} else {
			results.push({ name: `release ${tag}`, status: "ok", detail: "ya existe: se verifican assets" });
		}

		await runStep("limpiar dist/", async () => {
			await rm(DIST, { recursive: true, force: true });
			await mkdir(DIST, { recursive: true });
		}, results);

		for (const t of targets) {
			await runStep(`compilar ${fileName(t)}`, async () => {
				await sh(["bun", "build", "--compile", "--minify", `--target=${t.target}`, "cli/src/main.ts", "--outfile", `${DIST}/${fileName(t)}`]);
			}, results);
		}

		const host = hostTarget();
		await runStep("--version del binario del host", async () => {
			if (!host || !targets.includes(host)) return "sin binario nativo compilado: no se prueba";
			const output = await sh([`${DIST}/${fileName(host)}`, "--version"]);
			if (!output.includes(CLI_VERSION)) throw new Error(`devolvió '${output}', se esperaba ${CLI_VERSION}`);
			return output;
		}, results);

		await runStep("SHA256SUMS", async () => {
			const names = (await readdir(DIST)).filter((n) => n !== "SHA256SUMS").sort();
			const lines = await Promise.all(names.map(async (n) => `${await sha256(`${DIST}/${n}`)}  ${n}`));
			await writeFile(`${DIST}/SHA256SUMS`, `${lines.join("\n")}\n`);
			return `${names.length} archivo(s)`;
		}, results);

		if (dryRun) {
			results.push({ name: `(dry-run) gh release create ${tag} --target ${headSha.slice(0, 12) || "<HEAD>"}`, status: "warn", detail: "no se ejecuta; nada publicado" });
			return;
		}

		const expected = [...targets.map(fileName), "SHA256SUMS"];
		const verifyAssets = async () => {
			const raw = await sh(["gh", "release", "view", tag, "--json", "assets"]);
			const names = (JSON.parse(raw) as { assets: { name: string }[] }).assets.map((a) => a.name);
			const missing = expected.filter((n) => !names.includes(n));
			if (missing.length > 0) throw new Error(`faltan assets: ${missing.join(", ")}`);
			return `${expected.length} assets`;
		};

		if (existingRelease) {
			await runStep(`release ${tag} ya publicado: verificar assets`, verifyAssets, results);
			return;
		}
		if (!yes && !(await confirm(`Se va a crear el release ${tag} en GitHub con ${expected.length} archivos. ¿Seguir?`))) {
			results.push({ name: "confirmación", status: "fail", detail: "cancelado" });
			return;
		}
		await runStep(`gh release create ${tag}`, async () => {
			const sums = await readFile(`${DIST}/SHA256SUMS`, "utf8");
			const notes = `CLI wolfden ${CLI_VERSION}\n\n## SHA256\n\`\`\`\n${sums}\`\`\`\n\nPineá el hash del binario que uses en tu workflow (no uses el binario sin verificarlo):\n\n\`\`\`yaml\n- run: |\n    curl -fsSL -o wolfden https://github.com/<owner>/<repo>/releases/download/${tag}/wolfden-linux-x64\n    echo "<sha256 de wolfden-linux-x64>  wolfden" | sha256sum -c -\n    chmod +x wolfden\n\`\`\`\n`;
			await writeFile(`${DIST}/NOTES.md`, notes);
			const files = expected.map((n) => `${DIST}/${n}`);
			if (!/^[0-9a-f]{40}$/.test(headSha)) throw new Error("no se resolvió el commit de HEAD");
			await sh(["gh", "release", "create", tag, ...files, "--target", headSha, "--title", `wolfden ${CLI_VERSION}`, "--notes-file", `${DIST}/NOTES.md`]);
			await rm(`${DIST}/NOTES.md`, { force: true });
		}, results);
		await runStep("verificar assets del release", verifyAssets, results);
	} catch {
		// el resumen ya tiene el paso que falló
	} finally {
		printSummary(results);
	}
}

if (import.meta.main) await main();
