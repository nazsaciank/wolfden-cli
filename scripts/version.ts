import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Versión única de core, cli y binarios: `bun run version:set <x.y.z>` la escribe en los tres lugares (y en la dependencia exacta de cli
 * sobre core) y `bun run version:check v<x.y.z>` falla si algo no coincide. No reformatea: edita sólo el valor.
 */

export const SEMVER = /^\d+\.\d+\.\d+$/;

const FILES = {
	core: "packages/core/package.json",
	cli: "packages/cli/package.json",
	constant: "packages/cli/src/version.ts",
} as const;

const PKG_VERSION = /^(\t"version": ")([^"]+)(",?)$/m;
const CORE_DEP = /^(\t\t"@wolfden-vault\/core": ")([^"]+)(",?)$/m;
const CONSTANT = /^(export const CLI_VERSION = ")([^"]+)(";)$/m;

export interface VersionReading {
	file: string;
	found: string | null;
}

export function readVersions(sources: Record<keyof typeof FILES, string>): VersionReading[] {
	const pick = (text: string, re: RegExp) => re.exec(text)?.[2] ?? null;
	return [
		{ file: `${FILES.core} (version)`, found: pick(sources.core, PKG_VERSION) },
		{ file: `${FILES.cli} (version)`, found: pick(sources.cli, PKG_VERSION) },
		{ file: `${FILES.cli} (dependencia @wolfden-vault/core)`, found: pick(sources.cli, CORE_DEP) },
		{ file: `${FILES.constant} (CLI_VERSION)`, found: pick(sources.constant, CONSTANT) },
	];
}

/** Devuelve la lista de archivos que no coinciden con `expected` (vacía si todo está bien). */
export function findMismatches(sources: Record<keyof typeof FILES, string>, expected: string): string[] {
	return readVersions(sources)
		.filter((r) => r.found !== expected)
		.map((r) => `${r.file}: ${r.found ?? "no se encontró"} (se esperaba ${expected})`);
}

export function applyVersion(sources: Record<keyof typeof FILES, string>, version: string): Record<keyof typeof FILES, string> {
	if (!SEMVER.test(version)) throw new Error(`'${version}' no es una versión x.y.z`);
	const swap = (text: string, re: RegExp, label: string) => {
		if (!re.test(text)) throw new Error(`no se encontró ${label}`);
		return text.replace(re, (_m, a: string, _b: string, c: string) => `${a}${version}${c}`);
	};
	return {
		core: swap(sources.core, PKG_VERSION, FILES.core),
		cli: swap(swap(sources.cli, PKG_VERSION, FILES.cli), CORE_DEP, `dependencia de core en ${FILES.cli}`),
		constant: swap(sources.constant, CONSTANT, FILES.constant),
	};
}

async function load(root: string): Promise<Record<keyof typeof FILES, string>> {
	return {
		core: await readFile(join(root, FILES.core), "utf8"),
		cli: await readFile(join(root, FILES.cli), "utf8"),
		constant: await readFile(join(root, FILES.constant), "utf8"),
	};
}

export async function setVersion(root: string, version: string): Promise<void> {
	const next = applyVersion(await load(root), version);
	for (const key of Object.keys(FILES) as (keyof typeof FILES)[]) await writeFile(join(root, FILES[key]), next[key]);
}

export async function checkVersion(root: string, tag: string): Promise<string[]> {
	const version = tag.replace(/^v/, "");
	if (!SEMVER.test(version)) return [`'${tag}' no es un tag v<x.y.z>`];
	return findMismatches(await load(root), version);
}

async function main(): Promise<void> {
	const [command, value] = process.argv.slice(2);
	const root = join(import.meta.dir, "..");
	if (command === "set" && value) {
		await setVersion(root, value);
		console.log(`versión ${value} escrita en core, cli y CLI_VERSION`);
		return;
	}
	if (command === "check" && value) {
		const problems = await checkVersion(root, value);
		if (problems.length > 0) {
			for (const p of problems) console.error(`FALLA ${p}`);
			process.exit(1);
		}
		console.log(`OK versiones coinciden con ${value}`);
		return;
	}
	console.error("uso: version.ts set <x.y.z> | check <vx.y.z>");
	process.exit(2);
}

if (import.meta.main) await main();
