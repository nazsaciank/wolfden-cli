import { hostname } from "node:os";
import { parseArgs } from "node:util";
import { LINK_CODE_TTL_MS, LINK_POLL_INTERVAL_MS, MACHINE_NAME_MAX } from "@wolfden-vault/core/protocol/constants";
import { formatCredential, formatKeyHalf, parseCredential } from "@wolfden-vault/core/protocol/credential";
import type { LinkMaterial } from "../core/machine-keys.ts";
import type { LinkConfirmResult, LinkInitResult, LinkStartBody, LinkStartResult, LinkStatusGranted } from "@wolfden-vault/core/protocol/api";
import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { fingerprint, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { ApiError, createApiClient, type ApiClient, type Fetcher } from "../api-client.ts";
import { CliError } from "../cli-error.ts";
import { createLinkMaterial } from "../core/machine-keys.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { readCliEnv, type CliEnv } from "../env.ts";
import { REPO_PATTERN, hasGh, parseGitRemote, readOriginRemote, resolveRepoIds, setRepoSecret, systemSpawn, type SpawnFn } from "../github.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { LAST_LOGIN_KEY, describeApiError, normalizeServer, serverHost, systemKeychain, type Keychain } from "../session.ts";
import { CLI_VERSION } from "../version.ts";
import { startCallbackServer, type CallbackServer } from "../login/callback-server.ts";
import { shouldUseBrowser } from "../login/environment.ts";
import { buildLinkUrl, buildPrintedLinkUrl, generateState } from "../login/link-url.ts";
import { openBrowser } from "../login/open-browser.ts";
import { confirmSaved, type Clock } from "../login/confirm-saved.ts";

export const CI_SECRET_NAME = "WOLFDEN_KEY";
/** Errores de red seguidos que el sondeo tolera antes de cortar: uno suelto no desperdicia el código. */
export const LINK_POLL_NETWORK_RETRIES = 3;

export type LoginDeps = {
	env?: CliEnv;
	fetcher?: Fetcher;
	keychain?: Keychain;
	spawn?: SpawnFn;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	out?: (line: string) => void;
	machineName?: () => string;
	createMaterial?: (machineUid: string) => Promise<LinkMaterial>;
	openBrowser?: (url: string) => Promise<{ ok: boolean }>;
	startCallbackServer?: (input: { server: string; state: string; machineUid: string }) => CallbackServer;
	platform?: NodeJS.Platform;
	/** Cuánto se espera el aviso del navegador una vez autorizado el vínculo. */
	callbackGraceMs?: number;
};

export const CALLBACK_GRACE_MS = 10_000;

export const LOGIN_USAGE = "Uso: wolfden login [--server <url>] [--name <nombre>] [--no-browser] [--github [--repo owner/repo] [--repo-id <n> --owner-id <n>]]";

const parseLoginArgs = (args: string[]) => {
	try {
		return parseArgs({
			args,
			options: {
				github: { type: "boolean", default: false },
				repo: { type: "string" },
				"repo-id": { type: "string" },
				"owner-id": { type: "string" },
				name: { type: "string" },
				server: { type: "string" },
				"no-browser": { type: "boolean", default: false },
			},
			strict: true,
			allowPositionals: false,
		}).values;
	} catch (error) {
		throw new CliError(`${(error as Error).message}\n${LOGIN_USAGE}`, EXIT.usage);
	}
};

async function resolveServer(flag: string | undefined, env: CliEnv, keychain: Keychain): Promise<string> {
	if (flag) return normalizeServer(flag);
	if (env.server) return normalizeServer(env.server);
	const last = await keychain.load(LAST_LOGIN_KEY);
	const previous = last.ok && last.value ? parseCredential(last.value) : null;
	if (previous) return normalizeServer(previous.server);
	throw new CliError(`No sé a qué servidor vincularme.\nPasá --server https://tu-vault o definí WOLFDEN_SERVER.\n${LOGIN_USAGE}`, EXIT.usage);
}

function linkBody(
	material: LinkMaterial,
	input: { name: string; linkToken: string; github?: { repository: string; repositoryId: string; repositoryOwnerId: string } },
): LinkStartBody {
	return {
		linkToken: input.linkToken,
		publicKey: material.publicKey,
		authHash: material.authHash,
		privateKeyEnc: material.privateKeyEnc,
		name: input.name,
		kind: input.github ? "github" : "laptop",
		...(input.github ? { github: input.github } : {}),
		cliVersion: CLI_VERSION,
	};
}

/** `--name` se valida acá con un mensaje accionable; el nombre por defecto (repo u hostname) se recorta al máximo del server. */
function resolveMachineName(flag: string | undefined, fallback: () => string): string {
	if (flag !== undefined) {
		const name = flag.trim();
		if (name.length === 0 || name.length > MACHINE_NAME_MAX) {
			throw new CliError(`--name tiene que tener entre 1 y ${MACHINE_NAME_MAX} caracteres.\nElegí un nombre más corto.\n${LOGIN_USAGE}`, EXIT.usage);
		}
		return name;
	}
	return fallback().trim().slice(0, MACHINE_NAME_MAX).trim() || "wolfden";
}

function formatDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(0, 10);
}

export async function runLogin(args: string[], deps: LoginDeps = {}): Promise<void> {
	const values = parseLoginArgs(args);
	const env = deps.env ?? readCliEnv();
	const keychain = deps.keychain ?? systemKeychain;
	const spawn = deps.spawn ?? systemSpawn;
	const out = deps.out ?? ((line: string) => console.log(line));
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const now = deps.now ?? Date.now;
	const newMaterial = deps.createMaterial ?? createLinkMaterial;
	const platform = deps.platform ?? process.platform;

	const github = values.github === true;
	const repoIdFlag = values["repo-id"];
	const ownerIdFlag = values["owner-id"];
	if (!github && (values.repo || repoIdFlag || ownerIdFlag)) throw new CliError(`--repo, --repo-id y --owner-id sólo se usan con --github.\n${LOGIN_USAGE}`, EXIT.usage);
	if (Boolean(repoIdFlag) !== Boolean(ownerIdFlag)) throw new CliError(`--repo-id y --owner-id van juntos.\n${LOGIN_USAGE}`, EXIT.usage);

	const server = await resolveServer(values.server, env, keychain);

	let repo: string | null = null;
	let githubInfo: { repository: string; repositoryId: string; repositoryOwnerId: string } | undefined;
	if (github) {
		repo = values.repo ?? (await readOriginRemote(spawn).then((remote) => (remote ? parseGitRemote(remote) : null)));
		if (!repo || !REPO_PATTERN.test(repo)) throw new CliError(`No pude detectar el repo de GitHub.\nPasá --repo owner/repo.\n${LOGIN_USAGE}`, EXIT.usage);
		const ids = await resolveRepoIds(repo, { spawn, fetcher: deps.fetcher, ids: { repositoryId: repoIdFlag, repositoryOwnerId: ownerIdFlag } });
		githubInfo = { repository: repo, ...ids };
	}
	const name = resolveMachineName(values.name, () => (repo ? `github:${repo}` : (deps.machineName ?? hostname)()));

	// Una credencial previa para este servidor se manda sólo en `link/start`: la web ofrece reemplazarla.
	let replaceBearer: string | undefined;
	if (!github) {
		const existing = await keychain.load(serverHost(server));
		const previous = existing.ok && existing.value ? parseCredential(existing.value) : null;
		if (previous) {
			replaceBearer = previous.access;
			out("Ya hay una credencial guardada para este servidor: la web te va a ofrecer reemplazarla.");
		}
	}

	const anonymous = createApiClient({ server, fetcher: deps.fetcher });
	let material: LinkMaterial | undefined;
	let callbackServer: CallbackServer | null = null;
	try {
		let init: LinkInitResult;
		let started: LinkStartResult;
		try {
			init = await anonymous.linkInit();
			material = await newMaterial(init.machineUid);
			try {
				started = await anonymous.linkStart(linkBody(material, { name, github: githubInfo, linkToken: init.linkToken }), replaceBearer);
			} catch (error) {
				// Colisión de hash o token reusado: se pide un init nuevo y se reintenta una vez.
				if (!(error instanceof ApiError) || error.status !== 409) throw error;
				material.keySecret.fill(0);
				init = await anonymous.linkInit();
				material = await newMaterial(init.machineUid);
				started = await anonymous.linkStart(linkBody(material, { name, github: githubInfo, linkToken: init.linkToken }), replaceBearer);
			}
		} catch (error) {
			throw describeApiError(error);
		}

		const code = sanitizeTerminalText(started.code, 32);
		const useBrowser = init.browserLogin === true && shouldUseBrowser({ env, platform, noBrowser: values["no-browser"] === true });
		if (useBrowser) {
			const state = generateState();
			callbackServer = (deps.startCallbackServer ?? startCallbackServer)({ server, state, machineUid: material.machineUid });
			const opened = await (deps.openBrowser ?? ((url: string) => openBrowser(url, { spawn, platform, env })))(
				buildLinkUrl(server, started.code, material.publicKeyId, callbackServer.port, state),
			).catch(() => ({ ok: false }));
			out(opened.ok ? "Abrí el navegador para autorizar el vínculo." : "No se pudo abrir el navegador.");
			out(`Si no se abrió, usá este link o el código en /vault/security: ${buildPrintedLinkUrl(server, started.code, material.publicKeyId)}`);
		}
		out(`Código de vinculación: ${code}`);
		out(`Huella de la clave de esta máquina: ${await fingerprint(fromBase64Url(material.publicKey))}`);
		out("Compará esta huella en la web antes de aprobar.");
		out("Esperando aprobación en la web...");

		const poller = createApiClient({ server, bearer: material.access, fetcher: deps.fetcher });
		// El tope propio acota un `expiresAt` lejano del server: nunca se sondea más que la vida de un código.
		const parsedExpiry = Date.parse(started.expiresAt);
		const ownLimit = now() + LINK_CODE_TTL_MS;
		const deadline = Number.isNaN(parsedExpiry) ? ownLimit : Math.min(parsedExpiry, ownLimit);

		let networkFailures = 0;
		for (;;) {
			let result;
			try {
				result = await poller.linkStatus();
				networkFailures = 0;
			} catch (error) {
				const transient = error instanceof ApiError && error.code === "NETWORK_ERROR" && ++networkFailures <= LINK_POLL_NETWORK_RETRIES;
				if (!transient || now() >= deadline) throw describeApiError(error);
				await sleep(LINK_POLL_INTERVAL_MS);
				continue;
			}
			if (result.status === "denied") {
				if (result.reason === "keyMismatch") throw new CliError("La clave no coincidió en la web: no se vinculó nada.\nVolvé a correr `wolfden login`.", EXIT.error);
				throw new CliError("La vinculación fue rechazada en la web.", EXIT.error);
			}
			if (result.status === "expired") throw new CliError("El código venció.\nVolvé a correr `wolfden login`.", EXIT.error);
			if (result.status === "approved" || result.status === "authorized") {
				await finish(result, material, {
					server,
					github: githubInfo,
					keychain,
					spawn,
					out,
					api: poller,
					callbackServer,
					graceMs: deps.callbackGraceMs ?? CALLBACK_GRACE_MS,
					clock: { now, sleep },
					fetcher: deps.fetcher,
				});
				return;
			}
			if (now() >= deadline) throw new CliError("El código venció.\nVolvé a correr `wolfden login`.", EXIT.error);
			await sleep(LINK_POLL_INTERVAL_MS);
		}
	} finally {
		callbackServer?.stop();
		material?.keySecret.fill(0);
	}
}

type FinishContext = {
	server: string;
	github?: { repository: string };
	keychain: Keychain;
	spawn: SpawnFn;
	out: (line: string) => void;
	api: ApiClient;
	callbackServer: CallbackServer | null;
	graceMs: number;
	clock: Clock;
	fetcher?: Fetcher;
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

async function loadSlot(keychain: Keychain, slot: string): Promise<string | null> {
	const loaded = await keychain.load(slot).catch(() => null);
	return loaded?.ok ? loaded.value : null;
}

async function restoreSlot(keychain: Keychain, slot: string, value: string | null): Promise<void> {
	await (value ? keychain.save(slot, value) : keychain.remove(slot)).catch(() => undefined);
}

const unresolvedNotice = (location: string) =>
	`La credencial nueva quedó en ${location}: revisá /vault/security > Máquinas.\nSi la máquina no aparece activa, volvé a correr \`wolfden login\` y revocá desde ahí la anterior si sigue activa.`;

/** Avisa que volvió la credencial anterior. Si la máquina nueva llegó a activarse pudo revocar la anterior, así que se comprueba con `/me`. */
async function reportRestored(previous: NonNullable<ReturnType<typeof parseCredential>>, verify: boolean, context: FinishContext): Promise<void> {
	if (!verify) {
		context.out("Se restauró la credencial anterior de este servidor.");
		return;
	}
	try {
		await createApiClient({ server: normalizeServer(previous.server), bearer: previous.access, fetcher: context.fetcher }).me();
		context.out("Se restauró la credencial anterior de este servidor.");
	} catch (error) {
		if (error instanceof ApiError && (error.code === "MACHINE_REVOKED" || error.code === "MACHINE_AUTH_INVALID" || error.code === "MACHINE_EXPIRED")) {
			context.out("La credencial anterior ya no sirve: el servidor la rechaza.");
			return;
		}
		context.out("Se restauró la credencial anterior, pero no se pudo comprobar si sigue vigente.\nProbala con `wolfden whoami`.");
	}
}

async function finish(result: LinkStatusGranted, material: LinkMaterial, context: FinishContext): Promise<void> {
	const { out, api } = context;
	const authorized = result.status === "authorized";
	const abort = async () => {
		if (authorized) await api.linkConfirm({ outcome: "aborted" }).catch(() => undefined);
	};
	if (result.machine.uid !== material.machineUid) {
		await abort();
		throw new CliError("El servidor aprobó otra máquina.\nNo se guardó nada: volvé a correr `wolfden login`.", EXIT.error);
	}
	let ownerFingerprint: string;
	try {
		const ownerRaw = fromBase64Url(result.owner.publicKey);
		if ((await publicKeyId(ownerRaw)) !== result.owner.publicKeyId) throw new Error("mismatch");
		ownerFingerprint = await fingerprint(ownerRaw);
	} catch {
		await abort();
		throw new CliError("La clave del dueño que entregó el servidor no es coherente.\nNo se guardó nada.", EXIT.error);
	}

	let verified = false;
	if (authorized && context.callbackServer) {
		const callback = await context.callbackServer.waitFor(context.graceMs);
		if (callback) {
			if (callback.ownerKeyId !== result.owner.publicKeyId) {
				await api.linkConfirm({ outcome: "aborted" }).catch(() => undefined);
				throw new CliError("La clave no coincide: no se vinculó, volvé a correr wolfden login", EXIT.credential);
			}
			verified = true;
		}
	}
	if (!verified) {
		out(`Huella de la clave de tu cuenta: ${ownerFingerprint}`);
		out("Compará esta huella con la de /vault/security. Si no coincide, revocá la máquina.");
	}

	const keyHalf = await formatKeyHalf({ machineUid: material.machineUid, ownerKeyId: result.owner.publicKeyId, secret: material.keySecret });
	material.keySecret.fill(0);

	let location: string;
	let undo: () => Promise<void> = async () => {};
	let undoNotice = "";
	let previous: ReturnType<typeof parseCredential> = null;
	try {
		if (context.github) {
			// La mitad de acceso se descarta: el job de CI entra siempre por OIDC.
			const repo = context.github.repository;
			if ((await hasGh(context.spawn)) && (await setRepoSecret(repo, CI_SECRET_NAME, keyHalf, { spawn: context.spawn }))) {
				location = `el secret ${CI_SECRET_NAME} de ${repo}`;
			} else {
				out(`Cargá este valor como secret ${CI_SECRET_NAME} en https://github.com/${repo}/settings/secrets/actions`);
				out("No se vuelve a mostrar.");
				out(`${CI_SECRET_NAME}=${keyHalf}`);
				location = `el valor ${CI_SECRET_NAME} impreso arriba`;
			}
			undoNotice = `El secret ${CI_SECRET_NAME} de ${repo} no sirve: la máquina no quedó vinculada.\nVolvé a correr \`wolfden login --github\`.`;
		} else {
			const credential = formatCredential({
				v: 1,
				server: context.server,
				machineUid: material.machineUid,
				ownerUid: result.owner.uid,
				access: material.access,
				key: keyHalf,
			});
			const host = serverHost(context.server);
			// Lo que había antes se recuerda para devolverlo si el server contesta que la máquina nueva no quedó activa.
			const previousHost = await loadSlot(context.keychain, host);
			const previousLast = await loadSlot(context.keychain, LAST_LOGIN_KEY);
			const saved = await context.keychain.save(host, credential);
			if (saved.ok) {
				location = "el llavero del sistema";
				previous = previousHost ? parseCredential(previousHost) : null;
				undo = async () => {
					await restoreSlot(context.keychain, host, previousHost);
					await restoreSlot(context.keychain, LAST_LOGIN_KEY, previousLast);
				};
				// Sin el puntero `@last` la credencial igual está guardada para su host: sólo hace falta decir cuál usar.
				const pointer = await context.keychain.save(LAST_LOGIN_KEY, credential);
				if (!pointer.ok) out(`No se pudo recordar este servidor como el último usado.\nDefiní WOLFDEN_SERVER=${context.server} para usarla.`);
			} else {
				out(MESSAGES.keychainUnavailable);
				out("No se vuelve a mostrar.");
				out(`WOLFDEN_CREDENTIAL=${credential}`);
				location = "WOLFDEN_CREDENTIAL, impresa arriba";
				undoNotice = "La credencial impresa arriba no sirve: la máquina no quedó vinculada.\nVolvé a correr `wolfden login`.";
			}
		}
	} catch (error) {
		await abort();
		throw error;
	}

	let confirmed: Extract<LinkConfirmResult, { outcome: "saved" }> | null = null;
	if (authorized) {
		// Hasta una respuesta definitiva no se borra la credencial nueva ni se devuelve la anterior: la activación pudo revocar la anterior.
		const confirmation = await confirmSaved(api, context.clock);
		if (confirmation.kind === "undo") {
			await undo();
			if (undoNotice) out(undoNotice);
			if (previous) await reportRestored(previous, confirmation.verifyPrevious, context);
			throw new CliError("El servidor no aceptó el vínculo.\nLa máquina nueva no quedó vinculada: volvé a correr `wolfden login`.", EXIT.error);
		}
		if (confirmation.kind === "outdated") {
			out(unresolvedNotice(location));
			throw describeApiError(confirmation.error);
		}
		if (confirmation.kind === "unresolved") throw new CliError(`No se pudo confirmar el vínculo con el servidor.\n${unresolvedNotice(location)}`, EXIT.error);
		confirmed = confirmation.result;
	}

	const machine = confirmed?.machine ?? result.machine;
	const counts = confirmed ? ` ${plural(confirmed.itemCount, "item", "items")} en ${plural(confirmed.groupCount, "grupo", "grupos")}.` : "";
	out(
		`Máquina vinculada: ${sanitizeTerminalText(machine.name, 80)}.${counts} Vence el ${sanitizeTerminalText(formatDate(machine.expiresAt), 40)}. Credencial guardada en ${location}.`,
	);
}
