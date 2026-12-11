import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { CLI_VERSION } from "../packages/cli/src/version.ts";

/**
 * Compila los binarios del CLI (`bun run build:binaries`, requiere `bun run build:core` antes) y escribe `dist-bin/SHA256SUMS`.
 * Es el mismo script que usa el workflow de release: lo que se prueba en local es lo que se publica.
 */

export const DIST = "dist-bin";

export const TARGETS = [
	{ target: "bun-darwin-arm64", os: "darwin", arch: "arm64", ext: "" },
	{ target: "bun-darwin-x64", os: "darwin", arch: "x64", ext: "" },
	{ target: "bun-linux-arm64", os: "linux", arch: "arm64", ext: "" },
	{ target: "bun-linux-x64", os: "linux", arch: "x64", ext: "" },
	{ target: "bun-windows-x64", os: "windows", arch: "x64", ext: ".exe" },
] as const;

export type Target = (typeof TARGETS)[number];

export const fileName = (t: Target) => `wolfden-${t.os}-${t.arch}${t.ext}`;

/** Una línea con el formato de `sha256sum`: `<hash>  <archivo>` (dos espacios). */
export const checksumLine = (hash: string, file: string) => `${hash}  ${file}`;

/** Todo lo que un Release de `version` tiene que traer. */
export const expectedAssets = (_version: string): string[] => [...TARGETS.map(fileName), "SHA256SUMS"];

const sha256 = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

function hostTarget(): Target | undefined {
	const os = platform() === "win32" ? "windows" : platform();
	const cpu = arch() === "arm64" ? "arm64" : "x64";
	return TARGETS.find((t) => t.os === os && t.arch === cpu);
}

async function run(cmd: string[]): Promise<string> {
	const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	if (code !== 0) throw new Error(`${cmd.join(" ")} salió ${code}: ${err.trim() || out.trim()}`);
	return out.trim();
}

async function main(): Promise<void> {
	if (!/^\d+\.\d+\.\d+$/.test(CLI_VERSION)) throw new Error(`CLI_VERSION '${CLI_VERSION}' no es semver`);
	await rm(DIST, { recursive: true, force: true });
	await mkdir(DIST, { recursive: true });

	for (const t of TARGETS) {
		await run(["bun", "build", "--compile", "--minify", `--target=${t.target}`, "packages/cli/src/main.ts", "--outfile", `${DIST}/${fileName(t)}`]);
		console.log(`OK compilado ${fileName(t)}`);
	}

	const host = hostTarget();
	if (host) {
		const output = await run([`./${DIST}/${fileName(host)}`, "--version"]);
		if (!output.includes(CLI_VERSION)) throw new Error(`${fileName(host)} --version devolvió '${output}', se esperaba ${CLI_VERSION}`);
		console.log(`OK ${fileName(host)} --version: ${output}`);
	}

	const names = (await readdir(DIST)).filter((n) => n !== "SHA256SUMS").sort();
	const lines = await Promise.all(names.map(async (n) => checksumLine(await sha256(`${DIST}/${n}`), n)));
	await writeFile(`${DIST}/SHA256SUMS`, `${lines.join("\n")}\n`);
	console.log(`OK SHA256SUMS con ${names.length} archivo(s)`);
}

if (import.meta.main) await main();
