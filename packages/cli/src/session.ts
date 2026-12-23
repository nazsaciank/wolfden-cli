import { parseCredential, parseKeyHalf } from "@wolfden-vault/core/protocol/credential";
import type { MeResult } from "@wolfden-vault/core/protocol/api";
import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { ApiError, createApiClient, type ApiClient, type Fetcher } from "./api-client.ts";
import { CliError } from "./cli-error.ts";
import { sanitizeTerminalText } from "./core/sanitize.ts";
import { openMachinePrivateKey, type MachineIdentity } from "./core/machine-keys.ts";
import { readCliEnv, type CliEnv } from "./env.ts";
import { deleteCredential, loadCredential, saveCredential, type KeychainResult } from "./keychain.ts";
import { EXIT, MESSAGES } from "./messages.ts";

/** Clave del llavero que apunta a la última credencial guardada, para cuando no hay `WOLFDEN_SERVER`. */
export const LAST_LOGIN_KEY = "@last";

export type Keychain = {
	load(host: string): Promise<KeychainResult<string | null>>;
	save(host: string, value: string): Promise<KeychainResult<void>>;
	remove(host: string): Promise<KeychainResult<boolean>>;
};

export const systemKeychain: Keychain = { load: loadCredential, save: saveCredential, remove: deleteCredential };

export type CliSession = { api: ApiClient; identity: MachineIdentity; me: MeResult; server: string };

export type SessionDeps = { env?: CliEnv; fetcher?: Fetcher; keychain?: Keychain; oidcFetcher?: Fetcher };

const OIDC_PERMISSION_MESSAGE = "Este job no puede pedir el token de GitHub Actions.\nAgregá `permissions: id-token: write` al workflow (o al job) y volvé a correrlo.";

/**
 * Devuelve el origen normalizado del server (esquema + host + puerto, en minúsculas, sin path): es también la `audience` OIDC.
 * Sólo https, salvo `http://localhost` para desarrollo.
 */
export function normalizeServer(server: string): string {
	let url: URL;
	try {
		url = new URL(server);
	} catch {
		throw new CliError(`El servidor "${server}" no es una URL válida.\nUsá algo como https://vault.example.com`, EXIT.usage);
	}
	const isLocal = url.protocol === "http:" && url.hostname === "localhost";
	if (url.protocol !== "https:" && !isLocal) {
		throw new CliError(`El servidor ${url.origin} no usa https.\nSólo se admite https (o http://localhost para desarrollo).`, EXIT.usage);
	}
	return url.origin;
}

export function serverHost(server: string): string {
	return new URL(server).host;
}

/** Traduce un `ApiError` al mensaje y código de salida del CLI (los que no son de credencial salen con 1). */
export function describeApiError(error: unknown): CliError {
	if (error instanceof CliError) return error;
	if (!(error instanceof ApiError)) return new CliError(error instanceof Error ? error.message : "Error inesperado.", EXIT.error);
	switch (error.code) {
		case "CLI_OUTDATED":
			return new CliError(MESSAGES.cliOutdated(sanitizeTerminalText(error.minVersion ?? "?", 32)), EXIT.outdated);
		case "MACHINE_EXPIRED":
			return new CliError(MESSAGES.credentialExpired, EXIT.credential);
		case "MACHINE_REVOKED":
			return new CliError(MESSAGES.credentialRevoked, EXIT.credential);
		case "MACHINE_AUTH_INVALID":
			return new CliError(MESSAGES.credentialInvalid, EXIT.credential);
		case "MACHINE_PENDING":
			return new CliError("Esta máquina todavía no fue aprobada en la web.\nAprobala desde Seguridad > Máquinas.", EXIT.credential);
		case "OIDC_CLAIMS_MISMATCH":
			return new CliError(
				"GitHub no puede leer secrets desde este workflow.\nSólo los eventos push, workflow_dispatch y schedule pueden hacerlo, y desde el repo y las ramas aprobadas.",
				EXIT.credential,
			);
		case "OIDC_INVALID":
			return new CliError("El token de GitHub Actions no fue aceptado.\nRevisá que WOLFDEN_SERVER sea el servidor correcto y reintentá.", EXIT.credential);
		case "RUN_ALREADY_OPEN":
			return new CliError(MESSAGES.runAlreadyOpen, EXIT.error);
		case "RUN_EXPIRED":
			return new CliError(MESSAGES.runExpired, EXIT.error);
		case "RUN_STATE_CONFLICT":
			return new CliError(MESSAGES.runStateConflict, EXIT.error);
		case "ITEM_ROTATION_IN_PROGRESS":
			return new CliError(MESSAGES.itemRotationInProgress, EXIT.error);
		case "ROTATION_CONFIG_INVALID":
			return new CliError(MESSAGES.rotationConfigInvalid, EXIT.error);
		case "ITEM_VERSION_NOT_FOUND":
			return new CliError(MESSAGES.versionNotFound, EXIT.error);
		case "NETWORK_ERROR":
			return new CliError(`${error.message}\nRevisá tu conexión y WOLFDEN_SERVER.`, EXIT.error);
		case "REDIRECT_REFUSED":
			return new CliError("El servidor respondió con una redirección y el CLI no las sigue.\nUsá la URL https final del vault en --server o WOLFDEN_SERVER.", EXIT.error);
		default:
			return new CliError(
				`El servidor respondió con un error (${sanitizeTerminalText(error.code, 64)}).${error.retryAfterMs ? `\nReintentá en ${Math.ceil(error.retryAfterMs / 1000)} s.` : ""}`,
				EXIT.error,
			);
	}
}

async function ownerKeyMatchesPin(publicKey: string, pinnedKeyId: string): Promise<boolean> {
	try {
		return (await publicKeyId(fromBase64Url(publicKey))) === pinnedKeyId;
	} catch {
		return false;
	}
}

async function openIdentity(api: ApiClient, keyHalf: string): Promise<{ me: MeResult; identity: MachineIdentity }> {
	const me = await api.me();
	let identity: MachineIdentity;
	try {
		identity = await openMachinePrivateKey({ keyHalf, publicKey: me.machine.publicKey, publicKeyId: me.machine.publicKeyId, privateKeyEnc: me.privateKeyEnc });
	} catch {
		throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	}
	// El pin sale de la mitad de llave: si la clave de la cuenta cambió, hay que volver a vincular.
	// La pública también tiene que ser la del pin: si no, el server podría mandar el id correcto con otra clave y `whoami` mostraría su huella.
	if (me.owner.publicKeyId !== identity.ownerKeyId || !(await ownerKeyMatchesPin(me.owner.publicKey, identity.ownerKeyId))) {
		throw new CliError("La clave de tu cuenta cambió.\nVolvé a vincular esta máquina con `wolfden login`.", EXIT.credential);
	}
	return { me, identity };
}

/** en CI el job cambia su JWT de Actions por un token corto; nunca toca el llavero ni imprime la mitad de llave. */
async function openCiSession(env: CliEnv, key: string, deps: SessionDeps): Promise<CliSession> {
	if (!env.server) throw new CliError("Falta WOLFDEN_SERVER.\nDefinilo con la URL https del vault en el workflow.", EXIT.usage);
	const server = normalizeServer(env.server);
	const parsed = await parseKeyHalf(key);
	if (!parsed) throw new CliError("WOLFDEN_KEY no es válida.\nVolvé a correr `wolfden login --github` y actualizá el secret.", EXIT.credential);
	parsed.secret.fill(0);
	if (!env.oidcRequestUrl || !env.oidcRequestToken) throw new CliError(OIDC_PERMISSION_MESSAGE, EXIT.credential);

	const oidcUrl = new URL(env.oidcRequestUrl);
	oidcUrl.searchParams.set("audience", server);
	const oidcFetcher: Fetcher = deps.oidcFetcher ?? deps.fetcher ?? ((url, init) => fetch(url, init));
	let jwt: string | null = null;
	try {
		const response = await oidcFetcher(oidcUrl.toString(), {
			headers: { Authorization: `Bearer ${env.oidcRequestToken}`, Accept: "application/json" },
			redirect: "manual",
			signal: AbortSignal.timeout(15_000),
		});
		const body = (await response.json()) as { value?: unknown };
		jwt = response.ok && typeof body.value === "string" ? body.value : null;
	} catch {
		jwt = null;
	}
	if (!jwt) throw new CliError(OIDC_PERMISSION_MESSAGE, EXIT.credential);

	try {
		const anonymous = createApiClient({ server, fetcher: deps.fetcher });
		const { token } = await anonymous.exchangeOidc({ machineUid: parsed.machineUid, jwt });
		const api = createApiClient({ server, bearer: token, fetcher: deps.fetcher });
		const { me, identity } = await openIdentity(api, key);
		return { api, identity, me, server };
	} catch (error) {
		throw describeApiError(error);
	}
}

/** Laptop: credencial del llavero (host de `WOLFDEN_SERVER` o último login) o, sin llavero, `WOLFDEN_CREDENTIAL`. */
async function readStoredCredential(env: CliEnv, keychain: Keychain): Promise<string | null> {
	const slot = env.server ? serverHost(normalizeServer(env.server)) : LAST_LOGIN_KEY;
	const stored = await keychain.load(slot);
	if (stored.ok && stored.value) return stored.value;
	return env.credential;
}

export async function openSession(deps: SessionDeps = {}): Promise<CliSession> {
	const env = deps.env ?? readCliEnv();
	if (env.githubActions && env.key) return openCiSession(env, env.key, deps);

	const raw = await readStoredCredential(env, deps.keychain ?? systemKeychain);
	if (!raw) throw new CliError("No hay credencial para esta máquina.\nCorré `wolfden login`.", EXIT.credential);
	const credential = parseCredential(raw);
	if (!credential) throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	const server = normalizeServer(credential.server);

	try {
		const api = createApiClient({ server, bearer: credential.access, fetcher: deps.fetcher });
		const { me, identity } = await openIdentity(api, credential.key);
		return { api, identity, me, server };
	} catch (error) {
		throw describeApiError(error);
	}
}
