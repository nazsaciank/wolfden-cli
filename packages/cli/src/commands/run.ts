import { fstatSync } from "node:fs";
import { CliError } from "../cli-error.ts";
import { emitRunnerMasks } from "../core/actions-mask.ts";
import { createMasker } from "../core/mask.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { CREDENTIAL_ENV_VARS, currentEnvironment, readCliEnv, splitCredentialEnvironment } from "../env.ts";
import { buildEnvValues, fetchSecrets, formatFailures, getSession, loadEnvFile, type ReadCommandDeps } from "../fetch-secrets.ts";
import { EXIT, MESSAGES } from "../messages.ts";

export const RUN_USAGE = "Uso: wolfden run [--file <ruta>] [--no-mask] -- <comando> [args...]";

export type SpawnOptions = { env: Record<string, string>; stdin: "inherit"; stdout: "pipe" | "inherit"; stderr: "pipe" | "inherit" };
export type RunSpawn = (cmd: string[], options: SpawnOptions) => BunSubprocess;
export type RunSignal = "SIGINT" | "SIGQUIT" | "SIGTERM" | "SIGHUP";
export type SignalSubscribe = (signal: RunSignal, handler: () => void) => () => void;

export type RunDeps = ReadCommandDeps & {
	spawn?: RunSpawn;
	environment?: Record<string, string>;
	onSignal?: SignalSubscribe;
	/** Hay una terminal de control: Ctrl-C y Ctrl-\ ya le llegan al hijo por el grupo de procesos. */
	interactive?: boolean;
	/** stderr está redirigido a un archivo regular: ahí el runner no aplica `::add-mask::` y los secrets quedarían a la vista. */
	stderrIsFile?: () => boolean;
};

const defaultStderrIsFile = () => {
	try {
		return fstatSync(2).isFile();
	} catch {
		return false;
	}
};

const defaultSpawn: RunSpawn = (cmd, options) => Bun.spawn(cmd, options);

const defaultOnSignal: SignalSubscribe = (signal, handler) => {
	try {
		process.on(signal, handler);
	} catch {
		// señal sin soporte en esta plataforma (SIGQUIT en Windows)
		return () => {};
	}
	return () => {
		process.off(signal, handler);
	};
};

const isInteractive = () => process.stdin.isTTY === true || process.stdout.isTTY === true || process.stderr.isTTY === true;

/** La terminal manda SIGINT/SIGQUIT a todo el grupo de primer plano, y el hijo comparte el grupo del CLI: reenviarlos duplicaría la señal. */
const GROUP_SIGNALS: readonly RunSignal[] = ["SIGINT", "SIGQUIT"];
const FORWARDED_SIGNALS: readonly RunSignal[] = ["SIGINT", "SIGQUIT", "SIGTERM", "SIGHUP"];

function parseRunArgs(args: string[]): { file?: string; noMask: boolean; command: string[] } {
	const separator = args.indexOf("--");
	if (separator === -1) throw new CliError(`Falta el comando a ejecutar después de --.\n${RUN_USAGE}`, EXIT.usage);
	const command = args.slice(separator + 1);
	if (command.length === 0) throw new CliError(`Falta el comando a ejecutar después de --.\n${RUN_USAGE}`, EXIT.usage);
	let file: string | undefined;
	let noMask = false;
	const own = args.slice(0, separator);
	for (let i = 0; i < own.length; i++) {
		const arg = own[i];
		if (arg === "--no-mask") noMask = true;
		else if (arg === "--file") {
			file = own[++i];
			if (!file) throw new CliError(`--file necesita una ruta.\n${RUN_USAGE}`, EXIT.usage);
		} else if (arg.startsWith("--file=")) file = arg.slice("--file=".length);
		else throw new CliError(`Opción desconocida: ${sanitizeTerminalText(arg, 60)}\n${RUN_USAGE}`, EXIT.usage);
	}
	return { file, noMask, command };
}

type DrainableWriter = ReadCommandDeps["stdout"] & { once?: (event: "drain", listener: () => void) => unknown };

/** Escribe y, si el stream pide parar (`write` devuelve `false`), espera `drain`: con un pipe lento no se acumula todo en memoria. */
export async function writeChunk(target: DrainableWriter, chunk: Uint8Array): Promise<void> {
	if (target.write(chunk) !== false || typeof target.once !== "function") return;
	await new Promise<void>((resolve) => target.once?.("drain", resolve));
}

/** Tiempo sin datos nuevos tras el cual se emite lo retenido que no llegó a completar un secret. */
export const MASK_IDLE_MS = 100;

/** Copia cada chunk de `stream` por un masker hacia `target`; con el stream en silencio emite lo retenido y al terminar vacía el resto. */
export async function pump(stream: ReadableStream<Uint8Array> | null | undefined, secrets: string[], target: DrainableWriter, idleMs: number = MASK_IDLE_MS): Promise<void> {
	if (!stream) return;
	const masker = createMasker(secrets);
	const reader = stream.getReader();
	type ReadResult = Awaited<ReturnType<typeof reader.read>>;
	let pending: Promise<ReadResult> | null = null;
	for (;;) {
		const current: Promise<ReadResult> = (pending ??= reader.read());
		let result: ReadResult | "idle";
		if (masker.hasRetained()) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const idle = new Promise<"idle">((resolve) => {
				timer = setTimeout(() => resolve("idle"), idleMs);
				(timer as { unref?: () => void }).unref?.();
			});
			result = await Promise.race([current, idle]);
			clearTimeout(timer);
		} else result = await current;
		if (result === "idle") {
			const rest = masker.flush();
			if (rest.length > 0) await writeChunk(target, rest);
			continue;
		}
		pending = null;
		if (result.done) break;
		if (result.value) {
			const out = masker.transform(result.value);
			if (out.length > 0) await writeChunk(target, out);
		}
	}
	const rest = masker.flush();
	if (rest.length > 0) await writeChunk(target, rest);
}

/** resuelve y descifra TODO antes de lanzar; una sola referencia fallida corta con código 4 sin ejecutar nada. */
export async function runRun(args: string[], deps: RunDeps): Promise<number> {
	const { file, noMask, command } = parseRunArgs(args);
	const { entries, refs } = await loadEnvFile(file, deps);
	// La credencial del CLI nunca viaja al hijo: ni heredada ni pedida desde el archivo.
	const forbidden = entries.find((entry) => CREDENTIAL_ENV_VARS.includes(entry.key));
	if (forbidden) throw new CliError(MESSAGES.credentialInChildEnv(forbidden.key), EXIT.usage);
	const inherited = splitCredentialEnvironment(deps.environment ?? currentEnvironment());
	const results = refs.length > 0 ? await fetchSecrets(await getSession(deps), refs) : [];
	const failures = formatFailures(results);
	if (failures.length > 0) {
		deps.stderr.write(`${failures.join("\n")}\n${MESSAGES.ownError(MESSAGES.referencesFailed(failures.length))}\n`);
		return EXIT.reference;
	}

	let values: Record<string, string> | null = buildEnvValues(entries, results);
	// El entorno de un proceso corta en el primer NUL: el hijo recibiría un valor truncado sin error.
	const withNul = Object.keys(values).filter((key) => values?.[key].includes("\0"));
	if (withNul.length > 0) {
		values = null;
		deps.stderr.write(`${withNul.map((key) => `${sanitizeTerminalText(key, 80)} → ${MESSAGES.nulInValue}`).join("\n")}\n${MESSAGES.ownError(MESSAGES.nulInValue)}\n`);
		return EXIT.reference;
	}
	const revealed = results.flatMap((result) => (result.ok ? [result.value] : []));
	// Defensa extra: lo que se sacó del entorno también se enmascara si el hijo lo imprime.
	const secrets = [...revealed, ...inherited.credentials];

	// en Actions cada valor entregado se registra como máscara del runner antes de lanzar, por stderr y nunca mezclado con la salida del hijo.
	// La credencial heredada no: GitHub ya enmascara `secrets.WOLFDEN_KEY` y escribirla en claro dejaría la mitad de llave en un stderr redirigido.
	if (deps.githubActions ?? readCliEnv().githubActions) {
		if ((deps.stderrIsFile ?? defaultStderrIsFile)()) deps.stderr.write(`${MESSAGES.stderrToFile}\n`);
		else emitRunnerMasks(revealed, deps.stderr);
	}
	if (noMask) deps.stderr.write(`${MESSAGES.noMaskWarning}\n`);

	const stream = noMask ? "inherit" : "pipe";
	let child: BunSubprocess;
	try {
		child = (deps.spawn ?? defaultSpawn)(command, { env: { ...inherited.safe, ...values }, stdin: "inherit", stdout: stream, stderr: stream });
	} catch {
		values = null;
		deps.stderr.write(`${MESSAGES.ownError(`no se pudo ejecutar ${sanitizeTerminalText(command[0], 120)}`)}\nRevisá que el comando exista y sea ejecutable.\n`);
		return EXIT.error;
	}
	values = null;

	const subscribe = deps.onSignal ?? defaultOnSignal;
	const interactive = deps.interactive ?? isInteractive();
	const forward = (signal: RunSignal) => () => {
		try {
			child.kill(signal);
		} catch {
			// el hijo ya terminó
		}
	};
	// Con terminal, SIGINT/SIGQUIT sólo se escuchan para que el CLI no muera antes que el hijo: el hijo ya los recibe una vez.
	// SIGTERM y SIGHUP llegan al pid del CLI (un `kill`, el cierre de la sesión) y se reenvían siempre.
	const unsubscribers = FORWARDED_SIGNALS.map((signal) => subscribe(signal, interactive && GROUP_SIGNALS.includes(signal) ? () => {} : forward(signal)));
	try {
		const [code] = await Promise.all([child.exited, pump(child.stdout, secrets, deps.stdout), pump(child.stderr, secrets, deps.stderr)]);
		return code;
	} finally {
		for (const unsubscribe of unsubscribers) unsubscribe();
	}
}
