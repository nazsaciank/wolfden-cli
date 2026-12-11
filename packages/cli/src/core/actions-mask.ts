import type { Writer } from "../fetch-secrets.ts";

/** Escape del dato de un comando de workflow, igual que `@actions/core`: el runner deshace `%25`, `%0D` y `%0A` antes de registrar la máscara. */
export function escapeCommandData(value: string): string {
	return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/**
 * en GitHub Actions registra cada línea de cada valor como máscara del runner.
 * Siempre por stderr: el stdout del CLI es la salida del comando (o el valor de `read`/`env`) y el usuario lo puede redirigir a un archivo o artefacto.
 * Se parte también en un CR suelto, como el lector de líneas del runner.
 */
export function emitRunnerMasks(values: string[], stderr: Writer): void {
	for (const value of values) {
		for (const line of value.split(/\r\n|\r|\n/)) {
			if (line.length > 0) stderr.write(`::add-mask::${escapeCommandData(line)}\n`);
		}
	}
}
