import { CliError } from "../cli-error.ts";
import { readCliEnv } from "../env.ts";
import { getSession, type ReadCommandDeps } from "../fetch-secrets.ts";
import { systemSpawn } from "../github.ts";
import { EXIT } from "../messages.ts";
import { executeRun, type ExecuteDeps, type RunOutcome, type RunPlan } from "../runs/execute.ts";
import { resolveItemTarget } from "../runs/item-target.ts";
import type { CliSession } from "../session.ts";

/** Dependencias de los comandos que ejecutan una corrida: todo inyectable para probar sin red, terminal ni proveedor. */
export type RunCommandDeps = ReadCommandDeps & {
	execute?: (session: CliSession, plan: RunPlan, deps: ExecuteDeps) => Promise<RunOutcome>;
	executeDeps?: Partial<ExecuteDeps>;
};

export function buildExecuteDeps(deps: RunCommandDeps): ExecuteDeps {
	const fetcher = (url: string, init: RequestInit) => fetch(url, init);
	return {
		stdout: deps.stdout,
		stderr: deps.stderr,
		env: readCliEnv(),
		platform: process.platform,
		spawn: systemSpawn,
		providerFetcher: fetcher,
		signalFetcher: fetcher,
		...deps.executeDeps,
	};
}

/** Abre la sesión, resuelve el item y ejecuta la corrida; devuelve el código de salida. */
export async function runPlan(raw: string, plan: Omit<RunPlan, "itemUid">, deps: RunCommandDeps): Promise<number> {
	const session = await getSession(deps);
	const itemUid = await resolveItemTarget(raw, session);
	const outcome = await (deps.execute ?? executeRun)(session, { ...plan, itemUid }, buildExecuteDeps(deps));
	return outcome.exit;
}

export function usageError(message: string, usage: string): CliError {
	return new CliError(`${message}\n${usage}`, EXIT.usage);
}
