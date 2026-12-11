import { hostname } from "node:os";
import { parseArgs } from "node:util";
import { LINK_CODE_TTL_MS, LINK_POLL_INTERVAL_MS, MACHINE_NAME_MAX } from "@wolfden-vault/core/protocol/constants";
import { formatCredential, formatKeyHalf, parseCredential } from "@wolfden-vault/core/protocol/credential";
import type { LinkMaterial } from "../core/machine-keys.ts";
import type { LinkStartBody, LinkStartResult } from "@wolfden-vault/core/protocol/api";
import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { fingerprint, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { ApiError, createApiClient, type Fetcher } from "../api-client.ts";
import { CliError } from "../cli-error.ts";
import { createLinkMaterial } from "../core/machine-keys.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { readCliEnv, type CliEnv } from "../env.ts";
import { REPO_PATTERN, hasGh, parseGitRemote, readOriginRemote, resolveRepoIds, setRepoSecret, systemSpawn, type SpawnFn } from "../github.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { LAST_LOGIN_KEY, describeApiError, normalizeServer, serverHost, systemKeychain, type Keychain } from "../session.ts";
import { CLI_VERSION } from "../version.ts";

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
};

export const LOGIN_USAGE = "Uso: wolfden login [--server <url>] [--name <nombre>] [--github [--repo owner/repo] [--repo-id <n> --owner-id <n>]]";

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

	const anonymous = createApiClient({ server, fetcher: deps.fetcher });
	let material: LinkMaterial;
	let started: LinkStartResult;
	try {
		let init = await anonymous.linkInit();
		material = await newMaterial(init.machineUid);
		try {
			started = await anonymous.linkStart(linkBody(material, { name, github: githubInfo, linkToken: init.linkToken }));
		} catch (error) {
			// Colisión de hash o token reusado: se pide un init nuevo y se reintenta una vez.
			if (!(error instanceof ApiError) || error.status !== 409) throw error;
			material.keySecret.fill(0);
			init = await anonymous.linkInit();
			material = await newMaterial(init.machineUid);
			started = await anonymous.linkStart(linkBody(material, { name, github: githubInfo, linkToken: init.linkToken }));
		}
	} catch (error) {
		throw describeApiError(error);
	}

	out(`Código de vinculación: ${sanitizeTerminalText(started.code, 32)}`);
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
		if (result.status === "denied") throw new CliError("La vinculación fue rechazada en la web.", EXIT.error);
		if (result.status === "expired") throw new CliError("El código venció.\nVolvé a correr `wolfden login`.", EXIT.error);
		if (result.status === "approved") {
			await finish(result, material, { server, github: githubInfo, keychain, spawn, out });
			return;
		}
		if (now() >= deadline) throw new CliError("El código venció.\nVolvé a correr `wolfden login`.", EXIT.error);
		await sleep(LINK_POLL_INTERVAL_MS);
	}
}

async function finish(
	result: Extract<Awaited<ReturnType<ReturnType<typeof createApiClient>["linkStatus"]>>, { status: "approved" }>,
	material: LinkMaterial,
	context: { server: string; github?: { repository: string }; keychain: Keychain; spawn: SpawnFn; out: (line: string) => void },
): Promise<void> {
	const { out } = context;
	if (result.machine.uid !== material.machineUid) throw new CliError("El servidor aprobó otra máquina.\nNo se guardó nada: volvé a correr `wolfden login`.", EXIT.error);
	let ownerFingerprint: string;
	try {
		const ownerRaw = fromBase64Url(result.owner.publicKey);
		if ((await publicKeyId(ownerRaw)) !== result.owner.publicKeyId) throw new Error("mismatch");
		ownerFingerprint = await fingerprint(ownerRaw);
	} catch {
		throw new CliError("La clave del dueño que entregó el servidor no es coherente.\nNo se guardó nada.", EXIT.error);
	}

	out(`Huella de la clave de tu cuenta: ${ownerFingerprint}`);
	out("Compará esta huella con la de /vault/security. Si no coincide, revocá la máquina.");
	out(`Máquina vinculada: ${sanitizeTerminalText(result.machine.name, 80)}. Vence el ${sanitizeTerminalText(formatDate(result.machine.expiresAt), 40)}.`);

	const keyHalf = await formatKeyHalf({ machineUid: material.machineUid, ownerKeyId: result.owner.publicKeyId, secret: material.keySecret });
	material.keySecret.fill(0);

	if (context.github) {
		// La mitad de acceso se descarta: el job de CI entra siempre por OIDC.
		const repo = context.github.repository;
		if ((await hasGh(context.spawn)) && (await setRepoSecret(repo, CI_SECRET_NAME, keyHalf, { spawn: context.spawn }))) {
			out(`Listo: ${CI_SECRET_NAME} quedó cargado en ${repo}.`);
			return;
		}
		out(`Cargá este valor como secret ${CI_SECRET_NAME} en https://github.com/${repo}/settings/secrets/actions`);
		out("No se vuelve a mostrar.");
		out(`${CI_SECRET_NAME}=${keyHalf}`);
		return;
	}

	const credential = formatCredential({ v: 1, server: context.server, machineUid: material.machineUid, ownerUid: result.owner.uid, access: material.access, key: keyHalf });
	const saved = await context.keychain.save(serverHost(context.server), credential);
	if (saved.ok) {
		out("Credencial guardada en el llavero del sistema.");
		// Sin el puntero `@last` la credencial igual está guardada para su host: sólo hace falta decir cuál usar.
		const pointer = await context.keychain.save(LAST_LOGIN_KEY, credential);
		if (!pointer.ok) out(`No se pudo recordar este servidor como el último usado.\nDefiní WOLFDEN_SERVER=${context.server} para usarla.`);
		return;
	}
	out(MESSAGES.keychainUnavailable);
	out("No se vuelve a mostrar.");
	out(`WOLFDEN_CREDENTIAL=${credential}`);
}
