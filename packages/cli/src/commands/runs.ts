import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { escapeJsonForTerminal, sanitizeTerminalText } from "../core/sanitize.ts";
import { getSession, type ReadCommandDeps } from "../fetch-secrets.ts";
import { EXIT } from "../messages.ts";
import { resolveItemTarget } from "../runs/item-target.ts";
import { formatSteps } from "../runs/summary.ts";

export const RUNS_USAGE = "Uso: wolfden runs [item] [--json]";

function parseRunsArgs(args: string[]) {
	try {
		return parseArgs({ args, options: { json: { type: "boolean", default: false } }, strict: true, allowPositionals: true });
	} catch (error) {
		throw new CliError(`${sanitizeTerminalText((error as Error).message, 200)}\n${RUNS_USAGE}`, EXIT.usage);
	}
}

export async function runRuns(args: string[], deps: ReadCommandDeps): Promise<number> {
	const parsed = parseRunsArgs(args);
	const [raw, ...extra] = parsed.positionals;
	if (extra.length > 0) throw new CliError(RUNS_USAGE, EXIT.usage);
	const session = await getSession(deps);
	const itemUid = raw === undefined ? undefined : await resolveItemTarget(raw, session);
	const { runs } = await session.api.runsList(itemUid);
	if (parsed.values.json === true) {
		const plain = runs.map(({ runUid, itemUid, kind, dryRun, status, requestedAt, closedAt, steps, result }) => ({
			runUid,
			itemUid,
			kind,
			dryRun,
			status,
			requestedAt,
			closedAt,
			steps,
			result,
		}));
		deps.stdout.write(`${escapeJsonForTerminal(JSON.stringify(plain))}\n`);
		return EXIT.ok;
	}
	if (runs.length === 0) {
		deps.stdout.write("No hay corridas.\n");
		return EXIT.ok;
	}
	for (const run of runs) {
		const kind = run.dryRun ? `${sanitizeTerminalText(run.kind, 16)} (ensayo)` : sanitizeTerminalText(run.kind, 16);
		const version = run.result && Number.isSafeInteger(run.result.revision) ? `, versión ${run.result.revision}` : "";
		deps.stdout.write(
			`${sanitizeTerminalText(run.runUid, 64)}  item ${sanitizeTerminalText(run.itemUid, 64)}  ${kind}  ${sanitizeTerminalText(run.status, 32)}${version}  ${sanitizeTerminalText(run.requestedAt, 40)}\n`,
		);
		const steps = formatSteps(run.steps);
		if (steps) deps.stdout.write(`${steps}\n`);
	}
	return EXIT.ok;
}
