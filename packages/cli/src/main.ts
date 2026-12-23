#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { CliError } from "./cli-error.ts";
import { runEnv } from "./commands/env.ts";
import { runLogin } from "./commands/login.ts";
import { runLs } from "./commands/ls.ts";
import { runRead } from "./commands/read.ts";
import { runRun } from "./commands/run.ts";
import { runRotate } from "./commands/rotate.ts";
import { runRuns } from "./commands/runs.ts";
import { runSet } from "./commands/set.ts";
import { runLogout } from "./commands/logout.ts";
import { runWhoami } from "./commands/whoami.ts";
import { sanitizeTerminalText } from "./core/sanitize.ts";
import { readCliEnv } from "./env.ts";
import { EXIT, MESSAGES } from "./messages.ts";
import { describeApiError } from "./session.ts";
import { ApiError } from "./api-client.ts";
import { CLI_VERSION } from "./version.ts";

export const HELP = `wolfden ${CLI_VERSION}

Comandos:
  login [--github]   Vincula esta máquina (o un repo de GitHub) con tu vault
  logout             Borra la credencial de este equipo
  whoami             Muestra la máquina, el dueño y las huellas
  ls [--json]        Lista los secrets que esta máquina ve
  read <ref> [--reveal]   Imprime un secret (en terminal pide --reveal)
  env [--file f] [--reveal]   Escribe un dotenv con los valores de .env.wolfden
  run [--file f] [--no-mask] -- cmd   Ejecuta cmd con los secrets en su entorno (enmascarados)
                     Sale con el código del comando; los errores propios del CLI llevan el prefijo "wolfden:"
  rotate <item> [--dry-run] [--restore n] [--skip-signals] [--allow-weak]   Rota la password en el proveedor con tu aprobación
                     --allow-weak acepta una receta débil (sólo en rotate, con confirmación explícita)
  set <item>         Guarda un valor nuevo leído de stdin, con tu aprobación
  runs [item] [--json]   Muestra las corridas y sus pasos
  version            Muestra la versión
  help               Muestra esta ayuda`;

/** Dependencias reales de los comandos de lectura; los tests de cada comando inyectan las suyas. */
function readDeps() {
	return { stdout: process.stdout, stderr: process.stderr, isTTY: process.stdout.isTTY === true, cwd: process.cwd() };
}

/** Despacha un comando y devuelve el código de salida; sólo `import.meta.main` lo fija en `process.exitCode`. */
export async function main(argv: string[]): Promise<number> {
	try {
		// Lo que va después de `--` es el comando de `run`: nunca se interpreta acá (un `--version` del hijo no es nuestro).
		const separator = argv.indexOf("--");
		const own = separator === -1 ? argv : argv.slice(0, separator);
		const { values, positionals } = parseArgs({ args: own, options: { version: { type: "boolean" }, help: { type: "boolean" } }, allowPositionals: true, strict: false });
		const [command] = positionals;
		if (values.version === true) {
			console.log(CLI_VERSION);
			return EXIT.ok;
		}
		if (!command || command === "help" || values.help === true) {
			console.log(HELP);
			return command || values.help === true ? EXIT.ok : EXIT.usage;
		}
		const restArgs = argv.slice(argv.indexOf(command) + 1);
		switch (command) {
			case "version":
				console.log(CLI_VERSION);
				return EXIT.ok;
			case "login":
				await runLogin(restArgs);
				return EXIT.ok;
			case "logout":
				await runLogout(restArgs);
				return EXIT.ok;
			case "whoami":
				await runWhoami(restArgs);
				return EXIT.ok;
			case "ls":
				return await runLs(restArgs, readDeps());
			case "read":
				return await runRead(restArgs, readDeps());
			case "env":
				return await runEnv(restArgs, readDeps());
			case "run":
				return await runRun(restArgs, readDeps());
			case "rotate":
				return await runRotate(restArgs, readDeps());
			case "set":
				return await runSet(restArgs, readDeps());
			case "runs":
				return await runRuns(restArgs, readDeps());
			default:
				console.error(`${MESSAGES.ownError(`comando desconocido: ${sanitizeTerminalText(command, 40)}`)}\n\n${HELP}`);
				return EXIT.usage;
		}
	} catch (error) {
		const failure = error instanceof ApiError ? describeApiError(error) : error;
		if (failure instanceof CliError) {
			console.error(MESSAGES.ownError(failure.message));
			return failure.exitCode;
		}
		console.error("Error inesperado.");
		if (readCliEnv().debug && error instanceof Error) console.error(error.stack);
		return EXIT.error;
	}
}

// Nunca `process.exit`: descarta lo que quedó en el buffer de un stdout que es un pipe (`wolfden run -- pg_dump | gzip`).
// Con `exitCode` el proceso termina solo cuando el event loop vació los streams.
if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2));
}
