import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { escapeJsonForTerminal, sanitizeTerminalText } from "../core/sanitize.ts";
import { getSession, type ReadCommandDeps } from "../fetch-secrets.ts";
import { EXIT } from "../messages.ts";

export const LS_USAGE = "Uso: wolfden ls [--json]";

const STATE_TEXT = new Map<unknown, string>([
	["confirmOnReveal", "pide confirmación"],
	["keyPending", "sin copia de llave"],
	["legacy", "sin migrar"],
]);

/** Lista lo que la máquina ve: grupo, título, uid y si se puede entregar. Nunca pide valores. */
export async function runLs(args: string[], deps: ReadCommandDeps): Promise<number> {
	let json = false;
	try {
		json = parseArgs({ args, options: { json: { type: "boolean", default: false } }, strict: true, allowPositionals: false }).values.json === true;
	} catch (error) {
		throw new CliError(`${(error as Error).message}\n${LS_USAGE}`, EXIT.usage);
	}
	const session = await getSession(deps);
	const { items, truncated } = await session.api.items();
	if (json) {
		// JSON.stringify escapa C0 pero no C1 (`\x9b` es un CSI de 8 bits) ni bidi/formato.
		deps.stdout.write(`${escapeJsonForTerminal(JSON.stringify(items, null, 2))}\n`);
		return EXIT.ok;
	}
	for (const item of items) {
		const state = item.deliverable ? "entregable" : (STATE_TEXT.get(item.reason) ?? "no entregable");
		deps.stdout.write(`${sanitizeTerminalText(item.groupTitle, 120)}/${sanitizeTerminalText(item.title, 120)}\t${sanitizeTerminalText(item.uid, 40)}\t${state}\n`);
	}
	if (truncated) deps.stderr.write("La lista está truncada: esta máquina ve más secrets de los que se muestran.\n");
	return EXIT.ok;
}
