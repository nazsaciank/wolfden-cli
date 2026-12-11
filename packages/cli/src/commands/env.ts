import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { emitRunnerMasks } from "../core/actions-mask.ts";
import { formatDotenv } from "../core/env-file.ts";
import { hasUnsafeTerminalChars, sanitizeTerminalText } from "../core/sanitize.ts";
import { readCliEnv } from "../env.ts";
import { buildEnvValues, fetchSecrets, formatFailures, getSession, loadEnvFile, type ReadCommandDeps } from "../fetch-secrets.ts";
import { EXIT, MESSAGES } from "../messages.ts";

export const ENV_USAGE = "Uso: wolfden env [--file <ruta>] [--reveal]";

function parseEnvArgs(args: string[]) {
	try {
		return parseArgs({ args, options: { file: { type: "string" }, reveal: { type: "boolean", default: false } }, strict: true, allowPositionals: false }).values;
	} catch (error) {
		throw new CliError(`${(error as Error).message}\n${ENV_USAGE}`, EXIT.usage);
	}
}

/** resuelve `.env.wolfden` y escribe un dotenv con los valores; se niega a hacerlo en una terminal sin `--reveal`. */
export async function runEnv(args: string[], deps: ReadCommandDeps): Promise<number> {
	const values = parseEnvArgs(args);
	if (deps.isTTY && values.reveal !== true) {
		deps.stderr.write(`${MESSAGES.ttyWithoutReveal}\n`);
		return EXIT.usage;
	}
	const { entries, refs } = await loadEnvFile(values.file, deps);
	const results = refs.length > 0 ? await fetchSecrets(await getSession(deps), refs) : [];
	const failures = formatFailures(results);
	if (failures.length > 0) {
		deps.stderr.write(`${failures.join("\n")}\n`);
		return EXIT.reference;
	}
	const finalValues = buildEnvValues(entries, results);
	// En una terminal un valor con controles o bidi no se puede limpiar sin corromperlo: no se imprime.
	if (deps.isTTY && Object.values(finalValues).some(hasUnsafeTerminalChars)) {
		deps.stderr.write(`${MESSAGES.ttyUnsafeValue}\n`);
		return EXIT.usage;
	}
	const { text, rejected } = formatDotenv(finalValues);
	if (rejected.length > 0) {
		deps.stderr.write(`${rejected.map((key) => `${sanitizeTerminalText(key, 80)} → ${MESSAGES.notRepresentable}`).join("\n")}\n`);
		return EXIT.reference;
	}
	// en Actions cada valor entregado se registra como máscara del runner antes de escribirlo.
	if (deps.githubActions ?? readCliEnv().githubActions) emitRunnerMasks(results.flatMap((result) => (result.ok ? [result.value] : [])), deps.stderr);
	deps.stdout.write(text);
	return EXIT.ok;
}
