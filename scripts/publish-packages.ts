import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseChecksums } from "./update-setup-hashes.ts";

/**
 * Tarballs de npm en dos tiempos, para que el job que tiene el token de publicación no instale ni compile nada:
 * - `bun run scripts/publish-packages.ts --pack <dir>`: en el job de build, sin credenciales. `npm pack` de core y cli en `<dir>` más un
 *   `SHA256SUMS` de los dos tarballs.
 * - `bun run scripts/publish-packages.ts --from <dir> [--dry-run]`: en el job de publish. Verifica cada tarball contra `SHA256SUMS` y publica
 *   core y después cli con `npm publish <tarball> --provenance`. Reintentable: un paquete cuya versión ya está en npm se saltea, porque npm no
 *   deja republicar y un fallo de cli después de publicar core se resuelve relanzando el job, sin subir la versión. Con `--dry-run` corre
 *   `npm publish --dry-run`: no escribe nada en npm.
 */

export interface PackageRef {
	name: string;
	version: string;
	dir: string;
}

export interface PublishStep extends PackageRef {
	action: "publish" | "skip";
}

export const PACKAGE_DIRS = ["packages/core", "packages/cli"] as const;
export const SUMS_FILE = "SHA256SUMS";

/** El orden de `packages` se respeta: core primero. `exists` dice qué `name@version` ya está en npm. */
export function planPublish(packages: PackageRef[], exists: (ref: PackageRef) => boolean): PublishStep[] {
	return packages.map((pkg) => ({ ...pkg, action: exists(pkg) ? "skip" : "publish" }));
}

/** Nombre que `npm pack` le da al tarball: `@scope/name` 1.2.3 -> `scope-name-1.2.3.tgz`. */
export function tarballName(name: string, version: string): string {
	return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/** Argumentos de `npm publish` para un tarball ya armado. La provenance sólo existe dentro de Actions: el dry-run no la pide. */
export function publishArgs(tarball: string, dryRun: boolean): string[] {
	return dryRun ? ["npm", "publish", tarball, "--dry-run", "--access", "public"] : ["npm", "publish", tarball, "--access", "public", "--provenance"];
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Tira si el tarball no figura en `SHA256SUMS` o su hash no coincide: lo que se publica es exactamente lo que armó el job de build. */
export function verifyTarball(file: string, bytes: Uint8Array, sums: Record<string, string>): void {
	const expected = sums[file];
	if (!expected) throw new Error(`${file} no está en ${SUMS_FILE}`);
	if (sha256Hex(bytes) !== expected) throw new Error(`sha256 de ${file} no coincide con ${SUMS_FILE}`);
}

/** `--pack <dir>` o `--from <dir>`; cualquier otra combinación es un error de uso. */
export function parseMode(argv: string[]): { mode: "pack" | "from"; dir: string; dryRun: boolean } {
	const dryRun = argv.includes("--dry-run");
	const packAt = argv.indexOf("--pack");
	const fromAt = argv.indexOf("--from");
	if ((packAt === -1) === (fromAt === -1)) throw new Error("uso: publish-packages.ts --pack <dir> | --from <dir> [--dry-run]");
	const at = packAt === -1 ? fromAt : packAt;
	const dir = argv[at + 1];
	if (!dir || dir.startsWith("--")) throw new Error("falta el directorio de los tarballs");
	if (packAt !== -1 && dryRun) throw new Error("--pack no escribe en npm: no lleva --dry-run");
	return { mode: packAt === -1 ? "from" : "pack", dir, dryRun };
}

async function readPackage(root: string, dir: string): Promise<PackageRef> {
	const json = JSON.parse(await readFile(join(root, dir, "package.json"), "utf8")) as { name: string; version: string };
	return { name: json.name, version: json.version, dir: join(root, dir) };
}

async function exec(cmd: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
	const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { code, out: out.trim(), err: err.trim() };
}

/** `true` si la versión existe; `false` sólo ante un E404 real. Cualquier otro error de red o de registro aborta. */
async function existsInNpm(ref: PackageRef): Promise<boolean> {
	const res = await exec(["npm", "view", `${ref.name}@${ref.version}`, "version"], ref.dir);
	if (res.code === 0) return res.out === ref.version;
	if (/E404|404 Not Found/.test(res.err)) return false;
	throw new Error(`npm view ${ref.name}@${ref.version} falló: ${res.err.split("\n")[0] ?? "sin detalle"}`);
}

async function pack(packages: PackageRef[], destination: string): Promise<void> {
	await mkdir(destination, { recursive: true });
	const lines: string[] = [];
	for (const pkg of packages) {
		const res = await exec(["npm", "pack", "--pack-destination", destination], pkg.dir);
		const file = tarballName(pkg.name, pkg.version);
		const produced = res.out.split("\n").at(-1);
		if (res.code !== 0) throw new Error(`npm pack de ${pkg.name} falló: ${res.err.split("\n")[0] ?? "sin detalle"}`);
		if (produced !== file) throw new Error(`npm pack de ${pkg.name} devolvió '${produced}', se esperaba ${file}`);
		lines.push(`${sha256Hex(await readFile(join(destination, file)))}  ${file}`);
		console.log(`OK    ${file}`);
	}
	await writeFile(join(destination, SUMS_FILE), `${lines.join("\n")}\n`);
}

async function publishFrom(packages: PackageRef[], source: string, dryRun: boolean): Promise<void> {
	const found = new Map<string, boolean>();
	for (const pkg of packages) found.set(`${pkg.name}@${pkg.version}`, await existsInNpm(pkg));
	const steps = planPublish(packages, (p) => found.get(`${p.name}@${p.version}`) === true);
	const sums = parseChecksums(await readFile(join(source, SUMS_FILE), "utf8"));

	const results: { label: string; ok: boolean; detail: string }[] = [];
	for (const step of steps) {
		const label = `${step.name}@${step.version}`;
		if (step.action === "skip") {
			console.log(`ya publicado: ${label}, se saltea`);
			results.push({ label, ok: true, detail: "ya publicado" });
			continue;
		}
		const file = tarballName(step.name, step.version);
		const tarball = join(source, file);
		try {
			verifyTarball(file, await readFile(tarball), sums);
			const pub = await exec(publishArgs(tarball, dryRun), source);
			results.push({ label, ok: pub.code === 0, detail: pub.code === 0 ? (dryRun ? "dry-run OK" : "publicado") : (pub.err.split("\n")[0] ?? "falló") });
		} catch (error) {
			results.push({ label, ok: false, detail: error instanceof Error ? error.message : String(error) });
		}
		// Si core falla, cli no se publica: dependería de una versión que no está.
		if (!results.at(-1)!.ok) break;
	}

	console.log("");
	for (const r of results) console.log(`${r.ok ? "OK   " : "FALLA"} ${r.label}: ${r.detail}`);
	if (results.some((r) => !r.ok) || results.length < steps.length) process.exit(1);
}

async function main(): Promise<void> {
	let parsed: ReturnType<typeof parseMode>;
	try {
		parsed = parseMode(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
	const root = join(import.meta.dir, "..");
	const packages = await Promise.all(PACKAGE_DIRS.map((dir) => readPackage(root, dir)));
	const dir = resolve(parsed.dir);
	if (parsed.mode === "pack") await pack(packages, dir);
	else await publishFrom(packages, dir, parsed.dryRun);
}

if (import.meta.main) await main();
