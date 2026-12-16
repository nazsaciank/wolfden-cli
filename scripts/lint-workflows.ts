import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, arch, platform, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `bun run lint:workflows`: corre actionlint (versión y sha256 fijos) sobre `.github/workflows/*.yml`. El tarball se baja de su Release de
 * GitHub y se guarda en un cache fuera del repo; en cada corrida se vuelve a verificar contra el hash escrito acá y se extrae a un directorio
 * temporal, así nunca se ejecuta un binario del cache que nadie verificó.
 */

export const ACTIONLINT_VERSION = "1.7.12";

export const ACTIONLINT_SHA256: Record<string, string> = {
	"darwin_amd64": "5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644",
	"darwin_arm64": "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
	"linux_amd64": "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
	"linux_arm64": "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
};

const hostKey = () => `${platform()}_${arch() === "arm64" ? "arm64" : "amd64"}`;

async function run(cmd: string[], cwd?: string): Promise<{ code: number; out: string }> {
	const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	return { code, out: `${out}${err}`.trim() };
}

/** Tira si los bytes no son exactamente el tarball fijado. */
export function verifyArchive(bytes: Uint8Array, expected: string, asset: string): void {
	const actual = createHash("sha256").update(bytes).digest("hex");
	if (actual !== expected) throw new Error(`sha256 de ${asset} no coincide: esperado ${expected}, obtenido ${actual}`);
}

/** Tarball verificado: del cache si está, o bajado de GitHub. Un cache que no coincide con el hash es FALLA, no se reemplaza en silencio. */
async function verifiedArchive(key: string, expected: string): Promise<{ asset: string; bytes: Buffer }> {
	const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "wolfden-cli", `actionlint-${ACTIONLINT_VERSION}`);
	const asset = `actionlint_${ACTIONLINT_VERSION}_${key}.tar.gz`;
	const cached = join(dir, asset);
	const fromCache = await readFile(cached).catch(() => null);
	if (fromCache) {
		try {
			verifyArchive(fromCache, expected, asset);
		} catch (error) {
			throw new Error(`${error instanceof Error ? error.message : String(error)} en el cache: borrá ${cached} y volvé a correr`);
		}
		return { asset, bytes: fromCache };
	}
	const res = await fetch(`https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/${asset}`);
	if (!res.ok) throw new Error(`no se pudo bajar ${asset}: ${res.status}`);
	const bytes = Buffer.from(await res.arrayBuffer());
	verifyArchive(bytes, expected, asset);
	await mkdir(dir, { recursive: true });
	await writeFile(cached, bytes);
	// El binario extraído que guardaban las versiones anteriores de este script ya no se usa.
	await rm(join(dir, "actionlint"), { force: true });
	return { asset, bytes };
}

/** Extrae el binario de los bytes ya verificados (no del archivo del cache, que podría cambiar entre la verificación y el uso). */
async function extractActionlint(): Promise<{ bin: string; cleanup: () => Promise<void> }> {
	const key = hostKey();
	const expected = ACTIONLINT_SHA256[key];
	if (!expected) throw new Error(`actionlint sin binario verificado para ${key}`);
	const { asset, bytes } = await verifiedArchive(key, expected);
	const dir = await mkdtemp(join(tmpdir(), "wolfden-actionlint-"));
	const cleanup = () => rm(dir, { recursive: true, force: true });
	try {
		const archive = join(dir, asset);
		await writeFile(archive, bytes);
		const untar = await run(["tar", "-xzf", archive, "-C", dir, "actionlint"]);
		if (untar.code !== 0) throw new Error(`no se pudo extraer actionlint: ${untar.out}`);
		const bin = join(dir, "actionlint");
		await chmod(bin, 0o755);
		return { bin, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

async function main(): Promise<void> {
	const root = join(import.meta.dir, "..");
	const files = (await readdir(join(root, ".github", "workflows"))).filter((n) => n.endsWith(".yml")).map((n) => join(".github", "workflows", n));
	const { bin, cleanup } = await extractActionlint();
	let res: { code: number; out: string };
	try {
		res = await run([bin, "-color=false", ...files], root);
	} finally {
		await cleanup();
	}
	if (res.out) console.log(res.out);
	if (res.code !== 0) process.exit(1);
	console.log(`OK actionlint ${ACTIONLINT_VERSION} sobre ${files.length} workflow(s)`);
}

if (import.meta.main) await main();
