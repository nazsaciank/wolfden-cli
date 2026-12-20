import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION } from "../packages/cli/src/version.ts";
import { printSummary, runStep, sh, summaryExitCode, type StepResult } from "./lib/checkpoint";

/**
 * Smoke de empaquetado: `bun run smoke:pack`. Prueba los dos tarballs tal como los va a ver el registry (sin el symlink del workspace, que oculta errores de
 * `files`/`exports`/`dist`): contenido, subpaths importables, `bunx wolfden --version`, binario compilado y ausencia de `hash-wasm` en el CLI.
 */

const ROOT = process.cwd();
const EXPECTED_VERSION = CLI_VERSION;
/** Como `sh` pero en otro directorio: `bun install` y `bunx` resuelven contra el proyecto de la carpeta actual */
function shIn(cwd: string, cmd: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(cmd[0], cmd.slice(1), { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
			if (error) reject(new Error((stderr || stdout).trim().split("\n")[0] || `${cmd[0]} falló`));
			else resolve(stdout);
		});
	});
}

/** El prefijo se arma aparte: `check:public` lee el texto `<scope>/cli/` como una ruta del repo privado */
const CLI = "@wolfden-vault" + "/cli";
const CORE_SUBPATHS = ["seal"];

async function read(path: string): Promise<string> {
	return readFile(path, "utf8");
}

async function listTarball(tarball: string): Promise<string[]> {
	return (await sh(["tar", "-tzf", tarball])).split("\n").filter(Boolean);
}

async function main(): Promise<number> {
	const results: StepResult[] = [];
	const work = await mkdtemp(join(tmpdir(), "wolfden-smoke-"));
	const packs = join(work, "packs");
	const project = join(work, "project");
	let coreTarball = "";
	let cliTarball = "";
	let coreFiles: string[] = [];

	try {
		await mkdir(packs);
		await mkdir(project);

		await runStep("build de core y cli", async () => {
			await sh(["bun", "run", "build"]);
		}, results);

		await runStep("empaquetar core y cli", async () => {
			await sh(["bun", "pm", "pack", "--cwd", join(ROOT, "packages/core"), "--destination", packs]);
			await sh(["bun", "pm", "pack", "--cwd", join(ROOT, "packages/cli"), "--destination", packs]);
			const names = await readdir(packs);
			coreTarball = join(packs, names.find((n) => n.startsWith("wolfden-vault-core-")) ?? "");
			cliTarball = join(packs, names.find((n) => n.startsWith("wolfden-vault-cli-")) ?? "");
			if (!coreTarball.endsWith(".tgz") || !cliTarball.endsWith(".tgz")) throw new Error(`faltan tarballs: ${names.join(", ")}`);
			return names.join(", ");
		}, results);

		for (const [label, getPath] of [
			["core", () => coreTarball],
			["cli", () => cliTarball],
		] as const) {
			await runStep(`tarball ${label}: package/LICENSE y package/README.md`, async () => {
				const entries = await listTarball(getPath());
				if (label === "core") coreFiles = entries;
				for (const required of ["package/LICENSE", "package/README.md", "package/package.json"]) if (!entries.includes(required)) throw new Error(`falta ${required}`);
				const leaked = entries.filter((e) => /\.test\.|test-utils|\/src\//.test(e));
				if (leaked.length > 0) throw new Error(`el tarball incluye archivos de prueba o fuente: ${leaked.slice(0, 3).join(", ")}`);
			}, results);
		}

		await runStep("instalar ambos tarballs en un proyecto limpio", async () => {
			const manifest = {
				name: "smoke",
				private: true,
				type: "module",
				dependencies: { "@wolfden-vault/core": `file:${coreTarball}`, "@wolfden-vault/cli": `file:${cliTarball}`, zod: "4.4.3", "hash-wasm": "4.12.0" },
				overrides: { "@wolfden-vault/core": `file:${coreTarball}` },
			};
			await writeFile(join(project, "package.json"), JSON.stringify(manifest, null, 2));
			await shIn(project, ["bun", "install"]);
		}, results);

		await runStep("subpaths publicados de core y cli se pueden importar", async () => {
			const crypto = coreFiles.filter((e) => /^package\/dist\/crypto\/[^/]+\.js$/.test(e)).map((e) => `@wolfden-vault/core/crypto/${e.split("/").pop()!.replace(/\.js$/, "")}`);
			const protocol = coreFiles.filter((e) => /^package\/dist\/protocol\/[^/]+\.js$/.test(e)).map((e) => `@wolfden-vault/core/protocol/${e.split("/").pop()!.replace(/\.js$/, "")}`);
			const specifiers = [
				...crypto,
				...protocol,
				...CORE_SUBPATHS.map((s) => `@wolfden-vault/core/${s}`),
				`${CLI}/commands/login`,
				`${CLI}/session`,
				`${CLI}/fetch-secrets`,
				`${CLI}/core/machine-keys`,
				`${CLI}/testing`,
			];
			if (crypto.length === 0 || protocol.length === 0) throw new Error("no se encontraron subpaths de crypto o protocol en el tarball");
			const script = `const specs = ${JSON.stringify(specifiers)};\nfor (const s of specs) { await import(s); }\nconsole.log(specs.length);`;
			await writeFile(join(project, "check-imports.mjs"), script);
			const count = (await shIn(project, ["bun", "check-imports.mjs"])).trim();
			return `${count} subpaths`;
		}, results);

		await runStep(`bunx wolfden --version = ${EXPECTED_VERSION}`, async () => {
			const out = (await shIn(project, ["bunx", "wolfden", "--version"])).trim();
			if (!out.includes(EXPECTED_VERSION)) throw new Error(`imprimió "${out}"`);
		}, results);

		await runStep("binario compilado del host: --version", async () => {
			const out = join(work, process.platform === "win32" ? "wolfden-bin.exe" : "wolfden-bin");
			await sh(["bun", "build", "--compile", "--minify", join(ROOT, "packages/cli/src/main.ts"), "--outfile", out]);
			const version = (await sh([out, "--version"])).trim();
			if (!version.includes(EXPECTED_VERSION)) throw new Error(`imprimió "${version}"`);
			const bytes = await readFile(out);
			if (bytes.includes(Buffer.from("hash-wasm"))) throw new Error("el binario contiene hash-wasm");
		}, results);

		await runStep("ni dist ni el bundle del CLI contienen hash-wasm", async () => {
			const files = (await readdir(join(ROOT, "packages/cli/dist"), { recursive: true })).filter((f) => f.endsWith(".js") || f.endsWith(".d.ts"));
			for (const file of files) if ((await read(join(ROOT, "packages/cli/dist", file))).includes("hash-wasm")) throw new Error(`${file} menciona hash-wasm`);
			const bundle = join(work, "bundle.js");
			await sh(["bun", "build", "--target", "bun", join(ROOT, "packages/cli/src/main.ts"), "--outfile", bundle]);
			if ((await read(bundle)).includes("hash-wasm")) throw new Error("el bundle contiene hash-wasm");
		}, results);
	} finally {
		await rm(work, { recursive: true, force: true });
	}

	printSummary(results);
	return summaryExitCode(results);
}

process.exitCode = await main();
