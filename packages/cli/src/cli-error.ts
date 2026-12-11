import { EXIT } from "./messages.ts";

/** Error del CLI con su código de salida; `main.ts` es el único que lo traduce a `process.exitCode`. */
export class CliError extends Error {
	readonly exitCode: number;

	constructor(message: string, exitCode: number = EXIT.error) {
		super(message);
		this.name = "CliError";
		this.exitCode = exitCode;
	}
}
