import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Publica core y después cli en npm (`bun run scripts/publish-packages.ts [--dry-run]`). Reintentable: un paquete cuya versión ya está en npm se
 * saltea, porque npm no deja republicar y un fallo de cli después de publicar core se resuelve relanzando el job, sin subir la versión.
 * Con `--dry-run` hace `npm pack` y `npm publish --dry-run`: no escribe nada en npm.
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

/** El orden de `packages` se respeta: core primero. `exists` dice qué `name@version` ya está en npm. */
export function planPublish(packages: PackageRef[], exists: (ref: PackageRef) => boolean): PublishStep[] {
	return packages.map((pkg) => ({ ...pkg, action: exists(pkg) ? "skip" : "publish" }));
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

async function main(): Promise<void> {
	const dryRun = process.argv.includes("--dry-run");
	const root = join(import.meta.dir, "..");
	const packages = await Promise.all(PACKAGE_DIRS.map((dir) => readPackage(root, dir)));
	const found = new Map<string, boolean>();
	for (const pkg of packages) found.set(`${pkg.name}@${pkg.version}`, await existsInNpm(pkg));
	const steps = planPublish(packages, (p) => found.get(`${p.name}@${p.version}`) === true);

	const results: { label: string; ok: boolean; detail: string }[] = [];
	const scratch = await mkdtemp(join(tmpdir(), "wolfden-pack-"));
	try {
		for (const step of steps) {
			const label = `${step.name}@${step.version}`;
			if (step.action === "skip") {
				console.log(`ya publicado: ${label}, se saltea`);
				results.push({ label, ok: true, detail: "ya publicado" });
				continue;
			}
			if (dryRun) {
				const pack = await exec(["npm", "pack", "--pack-destination", scratch], step.dir);
				const pub = pack.code === 0 ? await exec(["npm", "publish", "--dry-run", "--access", "public"], step.dir) : pack;
				results.push({ label, ok: pub.code === 0, detail: pub.code === 0 ? "dry-run OK" : pub.err.split("\n")[0] ?? "falló" });
			} else {
				const pub = await exec(["npm", "publish", "--access", "public"], step.dir);
				results.push({ label, ok: pub.code === 0, detail: pub.code === 0 ? "publicado" : pub.err.split("\n")[0] ?? "falló" });
			}
			// Si core falla, cli no se publica: dependería de una versión que no está.
			if (!results.at(-1)!.ok) break;
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}

	console.log("");
	for (const r of results) console.log(`${r.ok ? "OK   " : "FALLA"} ${r.label}: ${r.detail}`);
	if (results.some((r) => !r.ok) || results.length < steps.length) process.exit(1);
}

if (import.meta.main) await main();
