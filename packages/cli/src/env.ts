import { CREDENTIAL_PREFIX } from "@wolfden-vault/core/protocol/constants";

/** Único archivo del CLI que lee `process.env` (lo blinda directives.source.test.ts). */
export type CliEnv = {
	credential: string | null;
	key: string | null;
	server: string | null;
	githubActions: boolean;
	oidcRequestUrl: string | null;
	oidcRequestToken: string | null;
	noColor: boolean;
	debug: boolean;
	sshConnection: boolean;
	sshTty: boolean;
	display: boolean;
	waylandDisplay: boolean;
	wsl: boolean;
	browser: string | null;
};

/** Variables que guardan material de credencial de la máquina: `run` las saca del entorno del hijo. Una nueva se suma acá y la lee `readCliEnv`. */
export const CREDENTIAL_ENV = { credential: "WOLFDEN_CREDENTIAL", key: "WOLFDEN_KEY" } as const;
export const CREDENTIAL_ENV_VARS: readonly string[] = Object.values(CREDENTIAL_ENV);

const CREDENTIAL_VALUE_PREFIXES: readonly string[] = Object.values(CREDENTIAL_PREFIX);

/** Una variable es de credencial por nombre o porque su valor tiene la forma de una credencial (`wfd_cred_`, `wfd_key_`, `wfd_acc_`, `wfd_tok_`). */
function isCredentialVariable(name: string, value: string): boolean {
	return CREDENTIAL_ENV_VARS.includes(name) || CREDENTIAL_VALUE_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/** Separa el entorno heredado en lo que puede ver el hijo y los valores de credencial que hay que enmascarar. */
export function splitCredentialEnvironment(environment: Record<string, string>): { safe: Record<string, string>; credentials: string[] } {
	const safe: Record<string, string> = {};
	const credentials: string[] = [];
	for (const [name, value] of Object.entries(environment)) {
		if (isCredentialVariable(name, value)) {
			if (value.length > 0) credentials.push(value);
		} else safe[name] = value;
	}
	return { safe, credentials };
}

function read(name: string): string | null {
	const value = process.env[name];
	return value ? value : null;
}

export function readCliEnv(): CliEnv {
	return {
		credential: read(CREDENTIAL_ENV.credential),
		key: read(CREDENTIAL_ENV.key),
		server: read("WOLFDEN_SERVER"),
		githubActions: process.env.GITHUB_ACTIONS === "true",
		oidcRequestUrl: read("ACTIONS_ID_TOKEN_REQUEST_URL"),
		oidcRequestToken: read("ACTIONS_ID_TOKEN_REQUEST_TOKEN"),
		noColor: read("NO_COLOR") !== null,
		debug: read("WOLFDEN_DEBUG") !== null,
		sshConnection: read("SSH_CONNECTION") !== null || read("SSH_CLIENT") !== null,
		sshTty: read("SSH_TTY") !== null,
		display: read("DISPLAY") !== null,
		waylandDisplay: read("WAYLAND_DISPLAY") !== null,
		wsl: read("WSL_DISTRO_NAME") !== null || read("WSL_INTEROP") !== null,
		browser: read("BROWSER"),
	};
}

/** Copia del entorno filtrada a strings, para el hijo de `run`. */
export function currentEnvironment(): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") result[key] = value;
	}
	return result;
}
