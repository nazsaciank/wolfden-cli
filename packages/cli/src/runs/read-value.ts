import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import type { Writer } from "../fetch-secrets.ts";

/** Mismo tope que la web para el valor de un secret. */
export const SET_VALUE_MAX_LENGTH = 10_000;

/** Lo mínimo de una terminal en modo raw que necesita la lectura oculta. */
export type RawTerminal = {
	setRawMode(enabled: boolean): unknown;
	setEncoding(encoding: "utf8"): unknown;
	resume(): unknown;
	pause(): unknown;
	on(event: "data", listener: (chunk: string) => void): unknown;
	off(event: "data", listener: (chunk: string) => void): unknown;
};

export type ReadValueInput = {
	isTTY: boolean;
	stderr: Writer;
	/** Lee todo stdin cuando no es una terminal. */
	readAll(): Promise<string>;
	/** Terminal para la lectura oculta; obligatoria si `isTTY`. */
	terminal?: RawTerminal;
};

const CTRL_C = "\u0003";
const CTRL_D = "\u0004";

/** Lee una línea sin eco. Restaura el modo de la terminal siempre, también si falla o se cancela. */
export async function readHiddenLine(terminal: RawTerminal, stderr: Writer, prompt: string): Promise<string> {
	stderr.write(prompt);
	let chars: string[] = [];
	let listener: ((chunk: string) => void) | null = null;
	try {
		terminal.setEncoding("utf8");
		terminal.setRawMode(true);
		terminal.resume();
		await new Promise<void>((resolve, reject) => {
			listener = (chunk: string) => {
				for (const char of chunk) {
					if (char === "\r" || char === "\n" || char === CTRL_D) return resolve();
					if (char === CTRL_C) return reject(new CliError(MESSAGES.setValueAborted, EXIT.usage));
					if (char === "\u007f" || char === "\b") chars.pop();
					else if (char >= " ") chars.push(char);
				}
			};
			terminal.on("data", listener);
		});
		return chars.join("");
	} finally {
		if (listener) terminal.off("data", listener);
		terminal.setRawMode(false);
		terminal.pause();
		chars = [];
		stderr.write("\n");
	}
}

function checkValue(value: string): string {
	if (value.length === 0) throw new CliError(MESSAGES.setValueEmpty, EXIT.usage);
	if (value.length > SET_VALUE_MAX_LENGTH) throw new CliError(MESSAGES.setValueTooLong(SET_VALUE_MAX_LENGTH), EXIT.usage);
	return value;
}

/** El valor entra sólo por stdin: con pipe se lee entero (menos un salto final); con terminal se pide oculto y dos veces. */
export async function readValueFromStdin(input: ReadValueInput): Promise<string> {
	if (!input.isTTY) {
		const raw = await input.readAll();
		return checkValue(raw.replace(/\r?\n$/, ""));
	}
	if (!input.terminal) throw new CliError(MESSAGES.setValueEmpty, EXIT.usage);
	const first = await readHiddenLine(input.terminal, input.stderr, "Valor: ");
	checkValue(first);
	const second = await readHiddenLine(input.terminal, input.stderr, "Repetí el valor: ");
	if (first !== second) throw new CliError(MESSAGES.setValueMismatch, EXIT.usage);
	return first;
}
