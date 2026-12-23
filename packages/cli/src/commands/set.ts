import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { readValueFromStdin, type RawTerminal } from "../runs/read-value.ts";
import { assertNoUidAsOption, runPlan, usageError, type RunCommandDeps } from "./execute-deps.ts";

export const SET_USAGE = "Uso: wolfden set [--no-browser] [--] <item>   (el valor entra por stdin)";

export type SetDeps = RunCommandDeps & {
	/** stdin interactivo: define si el valor se pide oculto. */
	stdinIsTTY?: boolean;
	readAll?: () => Promise<string>;
	terminal?: RawTerminal;
};

const SET_OPTIONS = { "no-browser": { type: "boolean", default: false } } as const;

function parseSetArgs(args: string[]) {
	assertNoUidAsOption(args, SET_OPTIONS, SET_USAGE);
	try {
		return parseArgs({ args, options: SET_OPTIONS, strict: true, allowPositionals: true });
	} catch (error) {
		// el texto de parseArgs puede traer lo que se tipeó (por ejemplo `--clave=valor`): no se repite
		void error;
		throw usageError("Argumentos inválidos.", SET_USAGE);
	}
}

async function readProcessStdin(): Promise<string> {
	const chunks: string[] = [];
	process.stdin.setEncoding("utf8");
	for await (const chunk of process.stdin) chunks.push(String(chunk));
	return chunks.join("");
}

export async function runSet(args: string[], deps: SetDeps): Promise<number> {
	const parsed = parseSetArgs(args);
	const [raw, ...extra] = parsed.positionals;
	if (!raw) throw new CliError(SET_USAGE, EXIT.usage);
	// el segundo positional puede ser el secret: se rechaza sin repetirlo
	if (extra.length > 0) throw new CliError(`${MESSAGES.setValueAsArgument}\n${SET_USAGE}`, EXIT.usage);
	const stdinIsTTY = deps.stdinIsTTY ?? process.stdin.isTTY === true;
	const readValue = () =>
		readValueFromStdin({
			isTTY: stdinIsTTY,
			stderr: deps.stderr,
			readAll: deps.readAll ?? readProcessStdin,
			...(stdinIsTTY ? { terminal: deps.terminal ?? (process.stdin as unknown as RawTerminal) } : {}),
		});
	return runPlan(raw, { kind: "set", dryRun: false, skipSignals: false, noBrowser: parsed.values["no-browser"] === true, readValue }, deps);
}
