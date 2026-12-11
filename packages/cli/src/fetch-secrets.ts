import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { REVEAL_BATCH_MAX } from "@wolfden-vault/core/protocol/constants";
import type { RevealedItem } from "@wolfden-vault/core/protocol/api";
import { CliError } from "./cli-error.ts";
import { parseEnvFile, type EnvEntry } from "./core/env-file.ts";
import { openRevealedItem } from "./core/open-copy.ts";
import { parseReference, resolveReferences, type Reference } from "./core/reference.ts";
import { sanitizeTerminalText } from "./core/sanitize.ts";
import { EXIT } from "./messages.ts";
import { openSession as defaultOpenSession, type CliSession } from "./session.ts";

export type Writer = { write(chunk: string | Uint8Array): unknown };

/** Dependencias comunes de los comandos de lectura: todo inyectable para probar sin red, terminal ni disco. */
export type ReadCommandDeps = {
	session?: CliSession;
	openSession?: () => Promise<CliSession>;
	stdout: Writer;
	stderr: Writer;
	isTTY: boolean;
	cwd: string;
	readFile?: (path: string) => Promise<string | null>;
	/** En GitHub Actions los valores entregados se registran como máscaras del runner (por stderr). Sin valor, se lee `GITHUB_ACTIONS`. */
	githubActions?: boolean;
};

export type FailureReason = "notFound" | "ambiguous" | "confirmOnReveal" | "keyPending" | "legacy" | "decrypt" | "unavailable" | "noUsername";

export type SecretResult = { ref: string; ok: true; value: string } | { ref: string; ok: false; reason: FailureReason; candidates?: string[] };

const REASON_TEXT: Record<FailureReason, string> = {
	notFound: "no existe entre los secrets que esta máquina ve",
	ambiguous: "coincide con más de un secret",
	confirmOnReveal: "pide confirmación al revelarse",
	keyPending: "todavía no tiene copia de llave para esta máquina",
	legacy: "no fue migrado al cifrado de extremo a extremo",
	decrypt: "no se pudo descifrar: la clave del dueño cambió, volvé a vincular la máquina",
	unavailable: "no se puede entregar a esta máquina",
	noUsername: "existe pero no tiene usuario",
};

// `Map` y no un objeto: un código del server como `constructor` o `__proto__` no puede caer en algo heredado de `Object.prototype`.
const FAILURE_CODE_REASON = new Map<string, FailureReason>([
	["ITEM_CONFIRM_REQUIRED", "confirmOnReveal"],
	["ITEM_KEY_PENDING", "keyPending"],
	["MIGRATION_REQUIRED", "legacy"],
	["VAULT_ITEM_NOT_FOUND", "notFound"],
]);

const ITEM_REASONS: ReadonlySet<unknown> = new Set<FailureReason>(["confirmOnReveal", "keyPending", "legacy"]);

/** Motivo de un código o de un `reason` que manda el server: uno desconocido es "no entregable", nunca `undefined`. */
const reasonFromCode = (code: unknown): FailureReason => (typeof code === "string" ? FAILURE_CODE_REASON.get(code) : undefined) ?? "unavailable";
const reasonFromItem = (reason: unknown): FailureReason => (ITEM_REASONS.has(reason) ? (reason as FailureReason) : "unavailable");

/** Una línea `ref → motivo` por fallo; todo lo que viene del server o del archivo pasa por `sanitizeTerminalText`. */
export function formatFailures(results: SecretResult[]): string[] {
	const lines: string[] = [];
	for (const result of results) {
		if (result.ok) continue;
		const candidates =
			result.candidates && result.candidates.length > 0 && result.reason === "ambiguous"
				? ` (usá uno de estos uids: ${result.candidates.map((uid) => sanitizeTerminalText(uid, 40)).join(", ")})`
				: "";
		lines.push(`${sanitizeTerminalText(result.ref, 200)} → ${REASON_TEXT[result.reason]}${candidates}`);
	}
	return lines;
}

/**
 * Con la lista truncada, `Grupo/Título` puede coincidir también con un item que no vino (ambiguo = error) y un `#username` no se puede leer
 * de un item ausente: se corta todo con código 4. Un uid es único: si no vino en la lista se pide directo y el server decide si lo entrega.
 */
function assertResolvableWithTruncatedList(refs: Reference[], items: { uid: string }[]): Set<string> {
	const listed = new Set(items.map((item) => item.uid));
	const blocked: string[] = [];
	const direct = new Set<string>();
	for (const ref of refs) {
		if (ref.kind === "path") blocked.push(ref.raw);
		else if (!listed.has(ref.uid)) {
			if (ref.field === "username") blocked.push(ref.raw);
			else direct.add(ref.uid);
		}
	}
	if (blocked.length > 0) {
		throw new CliError(
			`La lista de secrets que ve esta máquina está truncada: estas referencias podrían ser ambiguas o no estar en la lista.\n${blocked
				.map((raw) => `  ${sanitizeTerminalText(raw, 200)}`)
				.join("\n")}\nUsá referencias por uid (wolfden://<uid>); \`wolfden ls\` muestra los uids.`,
			EXIT.reference,
		);
	}
	return direct;
}

/**
 * Resuelve las referencias contra `GET /items` (una sola llamada), entrega por lotes de 25 sólo lo entregable y descifra cada item con el uid que SE PIDIÓ.
 * No lanza por una referencia (devuelve un resultado por referencia, alineado por índice), salvo con la lista truncada, donde falla cerrado.
 */
export async function fetchSecrets(session: CliSession, refs: Reference[]): Promise<SecretResult[]> {
	if (refs.length === 0) return [];
	const { items, truncated } = await session.api.items();
	const direct = truncated ? assertResolvableWithTruncatedList(refs, items) : new Set<string>();
	const resolutions = resolveReferences(refs, items);

	const toReveal: string[] = [];
	for (const resolution of resolutions) {
		if (resolution.ok && resolution.field === "secret" && !toReveal.includes(resolution.item.uid)) toReveal.push(resolution.item.uid);
	}
	for (const uid of direct) if (!toReveal.includes(uid)) toReveal.push(uid);

	const outcomes = new Map<string, { ok: true; value: string } | { ok: false; reason: FailureReason }>();
	for (let offset = 0; offset < toReveal.length; offset += REVEAL_BATCH_MAX) {
		const batch = toReveal.slice(offset, offset + REVEAL_BATCH_MAX);
		const { items: delivered } = await session.api.reveal(batch);
		// Se asocia cada respuesta al uid pedido: una respuesta con un uid que no pedimos se ignora.
		const byUid = new Map<string, (typeof delivered)[number]>();
		for (const entry of delivered) {
			if (typeof entry?.itemUid === "string" && batch.includes(entry.itemUid) && !byUid.has(entry.itemUid)) byUid.set(entry.itemUid, entry);
		}
		for (const uid of batch) {
			const entry = byUid.get(uid);
			if (!entry) {
				outcomes.set(uid, { ok: false, reason: "notFound" });
			} else if (!entry.ok) {
				outcomes.set(uid, { ok: false, reason: reasonFromCode(entry.code) });
			} else {
				try {
					outcomes.set(uid, { ok: true, value: await openRevealedItem(session.identity, uid, entry as RevealedItem) });
				} catch {
					outcomes.set(uid, { ok: false, reason: "decrypt" });
				}
			}
		}
	}

	return refs.map((ref, index): SecretResult => {
		const resolution = resolutions[index];
		if (ref.kind === "uid" && direct.has(ref.uid)) {
			const outcome = outcomes.get(ref.uid);
			if (!outcome) return { ref: ref.raw, ok: false, reason: "notFound" };
			return outcome.ok ? { ref: ref.raw, ok: true, value: outcome.value } : { ref: ref.raw, ok: false, reason: outcome.reason };
		}
		if (!resolution.ok) {
			const reason: FailureReason = resolution.reason === "notDeliverable" ? reasonFromItem(resolution.detail) : resolution.reason;
			return { ref: ref.raw, ok: false, reason, candidates: resolution.candidates };
		}
		if (resolution.field === "username") return { ref: ref.raw, ok: true, value: resolution.item.username ?? "" };
		const outcome = outcomes.get(resolution.item.uid);
		if (!outcome) return { ref: ref.raw, ok: false, reason: "notFound" };
		return outcome.ok ? { ref: ref.raw, ok: true, value: outcome.value } : { ref: ref.raw, ok: false, reason: outcome.reason };
	});
}

export const ENV_FILE_DEFAULT = ".env.wolfden";

async function defaultReadFile(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
}

/** lee `.env.wolfden` del directorio actual o de `--file`; inexistente o con líneas inválidas es error de uso (código 2). */
export async function loadEnvFile(file: string | undefined, deps: Pick<ReadCommandDeps, "cwd" | "readFile">): Promise<{ entries: EnvEntry[]; refs: Reference[] }> {
	const path = resolve(deps.cwd, file ?? ENV_FILE_DEFAULT);
	const text = await (deps.readFile ?? defaultReadFile)(path);
	if (text === null) {
		throw new CliError(
			`No se encontró ${sanitizeTerminalText(file ?? ENV_FILE_DEFAULT, 200)}.\nCreá un ${ENV_FILE_DEFAULT} con líneas CLAVE=wolfden://Grupo/Título o indicá otro con --file.`,
			EXIT.usage,
		);
	}
	const parsed = parseEnvFile(text);
	const problems = parsed.errors.map((error) => `línea ${error.line}: ${sanitizeTerminalText(error.message, 200)}`);
	const refs: Reference[] = [];
	for (const entry of parsed.entries) {
		if (!entry.reference) continue;
		const ref = parseReference(entry.reference);
		if (!ref) problems.push(`línea ${entry.line}: la referencia de ${sanitizeTerminalText(entry.key, 80)} no es válida (se espera wolfden://Grupo/Título o wolfden://<uid>)`);
		else refs.push(ref);
	}
	if (problems.length > 0) throw new CliError(`El archivo de referencias tiene errores.\n${problems.join("\n")}`, EXIT.usage);
	return { entries: parsed.entries, refs };
}

/** Valores finales por clave de un archivo ya resuelto: las referencias por su valor, el resto tal cual. */
export function buildEnvValues(entries: EnvEntry[], results: SecretResult[]): Record<string, string> {
	const values: Record<string, string> = {};
	let cursor = 0;
	for (const entry of entries) {
		if (!entry.reference) {
			values[entry.key] = entry.value;
			continue;
		}
		const result = results[cursor++];
		values[entry.key] = result?.ok ? result.value : "";
	}
	return values;
}

export async function getSession(deps: ReadCommandDeps): Promise<CliSession> {
	return deps.session ?? (deps.openSession ?? defaultOpenSession)();
}
