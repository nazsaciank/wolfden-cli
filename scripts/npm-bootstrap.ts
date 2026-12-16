import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPrecondition, hasCommand, parseFlags, printSummary, recordUnexpectedError, runStep, sh, type StepResult } from "./lib/checkpoint";

/**
 * Primera publicación en npm en un comando: `bun run npm:bootstrap`. Un paquete con scope no admite trusted publishing hasta que existe, así que
 * publica un placeholder `0.0.1` (dist-tag `bootstrap`, sin código) sólo si el paquete no existe y deja configurado el trusted publisher de
 * `release.yml` con el environment `release`. El OTP lo pide npm en su propio prompt: este script nunca lo recibe ni lo pasa.
 * `--dry-run` sólo lee. `--deprecate-placeholders` marca los 0.0.1 como reservados, después del primer release real.
 */

/**
 * Única versión de npm del repo: la usan este script, `release.yml` y `ci.yml` (un test lo verifica). >= 11.15 por `npm trust` y >= 11.5.1
 * por trusted publishing. Se queda en npm 11 porque soporta Node 20.17+ y 22.9+; npm 12 exige Node 22.22.2+ en la máquina del dueño.
 */
export const NPM_VERSION = "11.21.3";
export const NPM_MIN_VERSION = "11.15.0";
export const REPOSITORY = "nazsaciank/wolfden-cli";
export const WORKFLOW_FILE = "release.yml";
export const TRUST_ENVIRONMENT = "release";
export const SCOPE_ORG = "wolfden-vault";
/** La configuración de trust pendiente vence a los 2 días. */
export const TRUST_TTL_MS = 2 * 24 * 60 * 60 * 1000;

export const PACKAGES = [
	{ name: "@wolfden-vault/core", directory: "packages/core" },
	{ name: "@wolfden-vault/cli", directory: "packages/cli" },
] as const;

const NPM = ["npx", "--yes", `npm@${NPM_VERSION}`];

export function placeholderManifest(name: string): Record<string, unknown> {
	const pkg = PACKAGES.find((candidate) => candidate.name === name);
	if (!pkg) throw new Error(`paquete desconocido: ${name}`);
	return {
		name,
		version: "0.0.1",
		description: "Reservado. Usá >= 1.1.0",
		license: "Apache-2.0",
		repository: { type: "git", url: `git+https://github.com/${REPOSITORY}.git`, directory: pkg.directory },
	};
}

const parseVersion = (version: string): number[] => version.trim().replace(/^v/, "").split("-")[0].split(".").map((part) => Number.parseInt(part, 10) || 0);

export function semverGte(actual: string, minimum: string): boolean {
	const a = parseVersion(actual);
	const b = parseVersion(minimum);
	for (let i = 0; i < 3; i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return true;
}

/** ¿Ya hay una configuración de GitHub para este repo, workflow y environment? Acepta la salida JSON o la de texto de `npm trust list`. */
export function parseTrustList(output: string): boolean {
	const text = output.trim();
	if (!text) return false;
	const entries: string[] = [];
	try {
		const parsed = JSON.parse(text) as unknown;
		for (const entry of Array.isArray(parsed) ? parsed : [parsed]) entries.push(JSON.stringify(entry));
	} catch {
		entries.push(...text.split(/\n\s*\n/));
	}
	return entries.some((entry) => entry.includes(REPOSITORY) && entry.includes(WORKFLOW_FILE) && new RegExp(`${TRUST_ENVIRONMENT}\\b`).test(entry.replaceAll(WORKFLOW_FILE, "")));
}

export function trustArgs(name: string): string[] {
	return ["trust", "github", name, "--file", WORKFLOW_FILE, "--repo", REPOSITORY, "--env", TRUST_ENVIRONMENT, "--allow-publish"];
}

/** Corre npm con la terminal heredada: así npm pide su OTP o su login por su cuenta. */
function inherit(args: string[], cwd?: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(NPM[0], [...NPM.slice(1), ...args], { stdio: "inherit", cwd });
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`npm ${args[0]} salió con código ${code}`))));
	});
}

const npm = (args: string[]) => sh([...NPM, ...args]);

async function packageExists(name: string): Promise<boolean> {
	try {
		await npm(["view", name, "versions", "--json"]);
		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (/E404|404/.test(message)) return false;
		throw error;
	}
}

async function main(): Promise<void> {
	const { dryRun, rest } = parseFlags(process.argv.slice(2));
	const deprecate = rest.includes("--deprecate-placeholders");
	const results: StepResult[] = [];
	const ctx = { dryRun, results };

	try {
		await checkPrecondition("npx instalado", async () => {
			if (!(await hasCommand("npx"))) throw new Error("instalá Node.js (trae npx)");
		}, ctx);
		await checkPrecondition(`npm >= ${NPM_MIN_VERSION}`, async () => {
			if (!semverGte(NPM_VERSION, NPM_MIN_VERSION)) throw new Error(`NPM_VERSION ${NPM_VERSION} es menor a ${NPM_MIN_VERSION}`);
			const actual = await npm(["--version"]);
			if (actual !== NPM_VERSION) throw new Error(`npx devolvió npm ${actual}, se esperaba ${NPM_VERSION}`);
			return `npm ${actual}`;
		}, ctx);
		let loggedIn = false;
		try {
			const user = await npm(["whoami"]);
			loggedIn = true;
			results.push({ name: "sesión de npm", status: "ok", detail: user });
		} catch {
			if (dryRun) results.push({ name: "sesión de npm", status: "warn", detail: "sin sesión: la corrida real corre `npm login`" });
			else {
				await runStep("npm login", () => inherit(["login"]), results);
				loggedIn = true;
			}
		}
		if (loggedIn) {
			await checkPrecondition(`organización ${SCOPE_ORG}`, async () => {
				try {
					await npm(["org", "ls", SCOPE_ORG, "--json"]);
				} catch {
					throw new Error(`Creá la organización \`${SCOPE_ORG}\` en https://www.npmjs.com/org/create y activá 2FA`);
				}
			}, ctx);
		}

		for (const pkg of PACKAGES) {
			if (deprecate) {
				if (dryRun) results.push({ name: `(dry-run) npm deprecate ${pkg.name}@0.0.1`, status: "warn", detail: "no se ejecuta" });
				else await runStep(`deprecar ${pkg.name}@0.0.1`, () => inherit(["deprecate", `${pkg.name}@0.0.1`, "Reservado: usá >= 1.1.0"]), results);
				continue;
			}
			let exists = false;
			try {
				exists = await packageExists(pkg.name);
			} catch (error) {
				results.push({ name: `existe ${pkg.name}`, status: "fail", detail: error instanceof Error ? error.message : String(error) });
				throw error;
			}
			if (exists) results.push({ name: `placeholder ${pkg.name}`, status: "ok", detail: "ya existe: se saltea" });
			else if (dryRun) results.push({ name: `(dry-run) publicar placeholder ${pkg.name}@0.0.1 --tag bootstrap`, status: "warn", detail: "no se ejecuta" });
			else {
				await runStep(`placeholder ${pkg.name}@0.0.1`, async () => {
					const dir = await mkdtemp(join(tmpdir(), "wolfden-placeholder-"));
					try {
						await writeFile(join(dir, "package.json"), `${JSON.stringify(placeholderManifest(pkg.name), null, "\t")}\n`);
						await writeFile(join(dir, "README.md"), `# ${pkg.name}\n\nReservado. Usá >= 1.1.0\n`);
						await inherit(["publish", "--access", "public", "--tag", "bootstrap"], dir);
					} finally {
						await rm(dir, { recursive: true, force: true });
					}
				}, results);
			}

			if (deprecate) continue;
			// Con el paquete recién publicado o ya existente, el trust se puede listar; en dry-run sin el paquete no hay nada que listar.
			let trusted = false;
			if (exists || !dryRun) trusted = parseTrustList(await npm(["trust", "list", pkg.name, "--json"]).catch(() => ""));
			if (trusted) results.push({ name: `trusted publisher ${pkg.name}`, status: "ok", detail: "ya configurado" });
			else if (dryRun) results.push({ name: `(dry-run) npm ${trustArgs(pkg.name).join(" ")}`, status: "warn", detail: "no se ejecuta" });
			else {
				const deadline = new Date(Date.now() + TRUST_TTL_MS).toISOString();
				await runStep(`trusted publisher ${pkg.name}`, async () => {
					await inherit(trustArgs(pkg.name));
					return `la configuración vence el ${deadline}: publicá la versión antes`;
				}, results);
			}
		}
	} catch (error) {
		recordUnexpectedError(results, error);
	} finally {
		printSummary(results);
	}
}

if (import.meta.main) await main();
