import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { emitRunnerMasks } from "../core/actions-mask.ts";
import { parseReference } from "../core/reference.ts";
import { hasUnsafeTerminalChars, sanitizeTerminalText } from "../core/sanitize.ts";
import { readCliEnv } from "../env.ts";
import { fetchSecrets, formatFailures, getSession, type ReadCommandDeps } from "../fetch-secrets.ts";
import { EXIT, MESSAGES } from "../messages.ts";

export const READ_USAGE = "Uso: wolfden read <wolfden://Grupo/Título[#username]> [--reveal]";

function parseReadArgs(args: string[]) {
	try {
		return parseArgs({ args, options: { reveal: { type: "boolean", default: false } }, strict: true, allowPositionals: true });
	} catch (error) {
		throw new CliError(`${(error as Error).message}\n${READ_USAGE}`, EXIT.usage);
	}
}

/** imprime un valor sólo si la salida no es una terminal interactiva o se pidió `--reveal`. */
export async function runRead(args: string[], deps: ReadCommandDeps): Promise<number> {
	const parsed = parseReadArgs(args);
	const [raw, ...extra] = parsed.positionals;
	if (!raw || extra.length > 0) throw new CliError(READ_USAGE, EXIT.usage);
	const ref = parseReference(raw);
	if (!ref) throw new CliError(`La referencia ${sanitizeTerminalText(raw, 200)} no es válida.\n${READ_USAGE}`, EXIT.usage);
	if (deps.isTTY && parsed.values.reveal !== true) {
		deps.stderr.write(`${MESSAGES.ttyWithoutReveal}\n`);
		return EXIT.usage;
	}

	const session = await getSession(deps);
	const [result] = await fetchSecrets(session, [ref]);
	if (!result.ok) {
		deps.stderr.write(`${formatFailures([result]).join("\n")}\n`);
		return EXIT.reference;
	}
	// `TOKEN=$(wolfden read ...)` no es un secret de GitHub; sin máscara, un `set -x` o un `curl -v` lo dejan en el log.
	if (deps.githubActions ?? readCliEnv().githubActions) emitRunnerMasks([result.value], deps.stderr);
	if (!deps.isTTY) {
		deps.stdout.write(result.value);
		return EXIT.ok;
	}
	// `#username` es metadata en claro que controla el server: se limpia. Un secret no se puede limpiar sin corromperlo: con controles o bidi se rechaza.
	if (ref.field === "username") {
		deps.stdout.write(`${sanitizeTerminalText(result.value, 200)}\n`);
		return EXIT.ok;
	}
	if (hasUnsafeTerminalChars(result.value)) {
		deps.stderr.write(`${MESSAGES.ttyUnsafeValue}\n`);
		return EXIT.usage;
	}
	deps.stdout.write(`${result.value}\n`);
	return EXIT.ok;
}
