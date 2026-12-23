import { parseArgs } from "node:util";
import { CliError } from "../cli-error.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { EXIT } from "../messages.ts";
import { assertNoUidAsOption, runPlan, usageError, type RunCommandDeps } from "./execute-deps.ts";

export const ROTATE_USAGE = "Uso: wolfden rotate [--dry-run] [--restore <versión>] [--skip-signals] [--allow-weak] [--no-browser] [--] <item>";

const ROTATE_OPTIONS = {
	"dry-run": { type: "boolean", default: false },
	restore: { type: "string" },
	"skip-signals": { type: "boolean", default: false },
	"allow-weak": { type: "boolean", default: false },
	"no-browser": { type: "boolean", default: false },
} as const;

function parseRotateArgs(args: string[]) {
	assertNoUidAsOption(args, ROTATE_OPTIONS, ROTATE_USAGE);
	try {
		return parseArgs({
			args,
			options: ROTATE_OPTIONS,
			strict: true,
			allowPositionals: true,
		});
	} catch (error) {
		throw usageError(sanitizeTerminalText((error as Error).message, 200), ROTATE_USAGE);
	}
}

export async function runRotate(args: string[], deps: RunCommandDeps): Promise<number> {
	const parsed = parseRotateArgs(args);
	const [raw, ...extra] = parsed.positionals;
	if (!raw || extra.length > 0) throw new CliError(ROTATE_USAGE, EXIT.usage);
	const dryRun = parsed.values["dry-run"] === true;
	const restore = parsed.values.restore;
	let restoreRevision: number | undefined;
	if (restore !== undefined) {
		if (!/^[1-9][0-9]{0,8}$/.test(restore)) throw usageError("--restore necesita un número de versión entero, 1 o más.", ROTATE_USAGE);
		if (dryRun) throw usageError("--restore no se combina con --dry-run.", ROTATE_USAGE);
		restoreRevision = Number(restore);
	}
	return runPlan(
		raw,
		{
			kind: restoreRevision === undefined ? "rotate" : "restore",
			dryRun,
			...(restoreRevision === undefined ? {} : { restoreRevision }),
			skipSignals: parsed.values["skip-signals"] === true,
			allowWeakRecipe: parsed.values["allow-weak"] === true,
			noBrowser: parsed.values["no-browser"] === true,
		},
		deps,
	);
}
