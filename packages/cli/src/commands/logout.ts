import { parseCredential } from "@wolfden-vault/core/protocol/credential";
import { CREDENTIAL_ENV, readCliEnv, type CliEnv } from "../env.ts";
import type { KeychainResult } from "../keychain.ts";
import { LAST_LOGIN_KEY, normalizeServer, serverHost, systemKeychain, type Keychain } from "../session.ts";

export type LogoutDeps = { env?: CliEnv; keychain?: Keychain; out?: (line: string) => void };

/** Borra la credencial del llavero del host. No revoca nada en el server. Sólo dice "borrada" si el llavero borró algo. */
export async function runLogout(_args: string[], deps: LogoutDeps = {}): Promise<void> {
	const env = deps.env ?? readCliEnv();
	const keychain = deps.keychain ?? systemKeychain;
	const out = deps.out ?? ((line: string) => console.log(line));

	let unavailable = false;
	let removed = false;
	const track = (result: KeychainResult<unknown>) => {
		if (!result.ok) unavailable = true;
		else if (result.value === true) removed = true;
		return result;
	};

	let host: string | null = env.server ? serverHost(normalizeServer(env.server)) : null;
	if (!host) {
		const last = track(await keychain.load(LAST_LOGIN_KEY));
		const credential = last.ok && typeof last.value === "string" ? parseCredential(last.value) : null;
		host = credential ? serverHost(normalizeServer(credential.server)) : null;
	}
	if (host) track(await keychain.remove(host));
	const lastNow = track(await keychain.load(LAST_LOGIN_KEY));
	const lastCredential = lastNow.ok && typeof lastNow.value === "string" ? parseCredential(lastNow.value) : null;
	if (!host || (lastCredential && serverHost(normalizeServer(lastCredential.server)) === host)) track(await keychain.remove(LAST_LOGIN_KEY));

	if (unavailable) out("No hay llavero disponible: no se borró nada del llavero.");
	else if (removed) out("Credencial borrada de este equipo.");
	else out("No había credencial guardada en el llavero de este equipo.");
	if (env.credential) out(`${CREDENTIAL_ENV.credential} sigue definida en el entorno y sigue funcionando.\nQuitala del entorno y de tu perfil del shell.`);
	out("Para revocarla del todo, usá /vault/security.");
}
