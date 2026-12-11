import { CliError } from "./cli-error.ts";
import type { Fetcher } from "./api-client.ts";
import { EXIT } from "./messages.ts";

/** Detección del repo de GitHub y carga de la mitad de llave como secret. */
export type SpawnResult = { code: number; stdout: string; stderr: string };
export type SpawnFn = (cmd: string[], options?: { stdin?: string }) => Promise<SpawnResult>;

export const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const DIGITS = /^\d{1,20}$/;

/** `git@github.com:o/r.git`, `https://github.com/o/r(.git)` → `o/r`; cualquier otro host da null. */
export function parseGitRemote(remote: string): string | null {
	const value = remote.trim();
	const ssh = /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(value);
	if (ssh) return `${ssh[1]}/${ssh[2]}`;
	const http = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(value);
	if (http) return `${http[1]}/${http[2]}`;
	return null;
}

export const systemSpawn: SpawnFn = async (cmd, options) => {
	const proc =
		options?.stdin === undefined ? Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" }) : Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	if (options?.stdin !== undefined && proc.stdin) {
		proc.stdin.write(options.stdin);
		await proc.stdin.end();
	}
	const [stdout, stderr, code] = await Promise.all([
		proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(""),
		proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(""),
		proc.exited,
	]);
	return { code, stdout, stderr };
};

async function safeSpawn(spawn: SpawnFn, cmd: string[], options?: { stdin?: string }): Promise<SpawnResult | null> {
	try {
		return await spawn(cmd, options);
	} catch {
		return null;
	}
}

export async function readOriginRemote(spawn: SpawnFn = systemSpawn): Promise<string | null> {
	const result = await safeSpawn(spawn, ["git", "remote", "get-url", "origin"]);
	return result && result.code === 0 ? result.stdout.trim() || null : null;
}

export async function hasGh(spawn: SpawnFn = systemSpawn): Promise<boolean> {
	const result = await safeSpawn(spawn, ["gh", "--version"]);
	return result !== null && result.code === 0;
}

export type RepoIds = { repositoryId: string; repositoryOwnerId: string };

function idsFrom(json: unknown): RepoIds | null {
	if (!json || typeof json !== "object") return null;
	const data = json as { id?: unknown; owner?: { id?: unknown } };
	const repositoryId = typeof data.id === "number" || typeof data.id === "string" ? String(data.id) : "";
	const ownerRaw = data.owner?.id;
	const repositoryOwnerId = typeof ownerRaw === "number" || typeof ownerRaw === "string" ? String(ownerRaw) : "";
	return DIGITS.test(repositoryId) && DIGITS.test(repositoryOwnerId) ? { repositoryId, repositoryOwnerId } : null;
}

export type ResolveDeps = { spawn?: SpawnFn; fetcher?: Fetcher; ids?: { repositoryId?: string | null; repositoryOwnerId?: string | null } };

/** Con `--repo-id`/`--owner-id` explícitos no se consulta nada; si no, `gh` y, para repos públicos, la API pública. */
export async function resolveRepoIds(repo: string, deps: ResolveDeps = {}): Promise<RepoIds> {
	if (!REPO_PATTERN.test(repo)) throw new CliError(`El repo "${repo}" no tiene la forma owner/repo.`, EXIT.usage);
	const explicit = deps.ids;
	if (explicit?.repositoryId || explicit?.repositoryOwnerId) {
		if (!explicit.repositoryId || !explicit.repositoryOwnerId || !DIGITS.test(explicit.repositoryId) || !DIGITS.test(explicit.repositoryOwnerId)) {
			throw new CliError("--repo-id y --owner-id van juntos y son sólo dígitos.", EXIT.usage);
		}
		return { repositoryId: explicit.repositoryId, repositoryOwnerId: explicit.repositoryOwnerId };
	}

	const spawn = deps.spawn ?? systemSpawn;
	if (await hasGh(spawn)) {
		const result = await safeSpawn(spawn, ["gh", "api", `repos/${repo}`]);
		if (result && result.code === 0) {
			try {
				const ids = idsFrom(JSON.parse(result.stdout));
				if (ids) return ids;
			} catch {
				// cae a la API pública
			}
		}
	}

	const fetcher: Fetcher = deps.fetcher ?? ((url, init) => fetch(url, init));
	try {
		const response = await fetcher(`https://api.github.com/repos/${repo}`, { headers: { Accept: "application/vnd.github+json" }, redirect: "manual", signal: AbortSignal.timeout(15_000) });
		if (response.ok) {
			const ids = idsFrom(await response.json());
			if (ids) return ids;
		}
	} catch {
		// se informa abajo
	}

	throw new CliError(
		`No pude resolver los ids de ${repo}.\nSi el repo es privado, instalá \`gh\` e iniciá sesión (\`gh auth login\`), o pasá --repo-id y --owner-id a mano.`,
		EXIT.error,
	);
}

/** El valor viaja por stdin: nunca queda en argv ni en el historial. */
export async function setRepoSecret(repo: string, name: string, value: string, deps: { spawn?: SpawnFn } = {}): Promise<boolean> {
	const result = await safeSpawn(deps.spawn ?? systemSpawn, ["gh", "secret", "set", name, "--repo", repo], { stdin: value });
	return result !== null && result.code === 0;
}
