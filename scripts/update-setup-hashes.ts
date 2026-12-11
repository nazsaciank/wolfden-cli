import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Agrega a `setup/versions.json` los hashes de una versión: `bun run scripts/update-setup-hashes.ts <x.y.z> dist-bin/SHA256SUMS`.
 * Idempotente: una versión ya presente con los mismos hashes no cambia nada; con hashes distintos falla sin escribir.
 */

export type VersionsFile = Record<string, Record<string, string>>;

export function parseChecksums(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		const match = /^([0-9a-f]{64}) [ *](\S.*)$/.exec(line);
		if (!match) throw new Error(`línea inválida en SHA256SUMS: '${line}'`);
		out[match[2]!] = match[1]!;
	}
	if (Object.keys(out).length === 0) throw new Error("SHA256SUMS está vacío");
	return out;
}

const sorted = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })));

/** Devuelve el JSON nuevo (string) o `null` si no hay nada que cambiar. */
export function mergeVersion(currentText: string, version: string, checksums: Record<string, string>): string | null {
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`'${version}' no es una versión x.y.z`);
	const current = JSON.parse(currentText) as VersionsFile;
	const next = sorted(checksums);
	const existing = current[version];
	if (existing) {
		if (JSON.stringify(sorted(existing)) === JSON.stringify(next)) return null;
		throw new Error(`la versión ${version} ya está en versions.json con hashes distintos: no se pisa`);
	}
	return `${JSON.stringify(sorted({ ...current, [version]: next }), null, "\t")}\n`;
}

async function main(): Promise<void> {
	const [version, sumsPath] = process.argv.slice(2);
	if (!version || !sumsPath) {
		console.error("uso: update-setup-hashes.ts <x.y.z> <SHA256SUMS>");
		process.exit(2);
	}
	const target = join(import.meta.dir, "..", "setup", "versions.json");
	const merged = mergeVersion(await readFile(target, "utf8"), version, parseChecksums(await readFile(sumsPath, "utf8")));
	if (merged === null) {
		console.log(`OK ${version} ya estaba en versions.json, sin cambios`);
		return;
	}
	await writeFile(target, merged);
	console.log(`OK hashes de ${version} agregados a setup/versions.json`);
}

if (import.meta.main) await main();
