import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, arch, platform } from "node:os";
import { join } from "node:path";

/**
 * `bun run lint:workflows`: corre actionlint (versión y sha256 fijos) sobre `.github/workflows/*.yml`. El binario se baja de su Release de
 * GitHub, se verifica contra el hash escrito acá y se guarda en un cache fuera del repo.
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

async function ensureActionlint(): Promise<string> {
	const key = hostKey();
	const expected = ACTIONLINT_SHA256[key];
	if (!expected) throw new Error(`actionlint sin binario verificado para ${key}`);
	const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "wolfden-cli", `actionlint-${ACTIONLINT_VERSION}`);
	const bin = join(dir, "actionlint");
	try {
		await readFile(bin);
		return bin;
	} catch {
		// no está en el cache: se baja
	}
	await mkdir(dir, { recursive: true });
	const asset = `actionlint_${ACTIONLINT_VERSION}_${key}.tar.gz`;
	const res = await fetch(`https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/${asset}`);
	if (!res.ok) throw new Error(`no se pudo bajar ${asset}: ${res.status}`);
	const bytes = Buffer.from(await res.arrayBuffer());
	const actual = createHash("sha256").update(bytes).digest("hex");
	if (actual !== expected) throw new Error(`sha256 de ${asset} no coincide: esperado ${expected}, obtenido ${actual}`);
	const archive = join(dir, asset);
	await writeFile(archive, bytes);
	const untar = await run(["tar", "-xzf", archive, "-C", dir, "actionlint"]);
	await rm(archive, { force: true });
	if (untar.code !== 0) throw new Error(`no se pudo extraer actionlint: ${untar.out}`);
	await chmod(bin, 0o755);
	return bin;
}

async function main(): Promise<void> {
	const root = join(import.meta.dir, "..");
	const files = (await readdir(join(root, ".github", "workflows"))).filter((n) => n.endsWith(".yml")).map((n) => join(".github", "workflows", n));
	const bin = await ensureActionlint();
	const res = await run([bin, "-color=false", ...files], root);
	if (res.out) console.log(res.out);
	if (res.code !== 0) process.exit(1);
	console.log(`OK actionlint ${ACTIONLINT_VERSION} sobre ${files.length} workflow(s)`);
}

if (import.meta.main) await main();
