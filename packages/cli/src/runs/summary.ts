import { MIN_RECIPE_BITS } from "@wolfden-vault/core/crypto/recipe";
import type { RunKind, RunStep } from "@wolfden-vault/core/protocol/runs";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { MESSAGES } from "../messages.ts";

export type RunResultKind = "done" | "signalsPending" | "checked" | "checkFailed" | "pendingApply" | "rejected";

export type RunSummaryInput = {
	kind: RunKind;
	dryRun: boolean;
	steps: RunStep[];
	result: RunResultKind;
	version?: number | null;
	bits: number | null;
	weak: boolean;
	resumedFrom?: string;
};

const STEP_LABELS: Record<RunStep["step"], string | ((index: number) => string)> = {
	approval: MESSAGES.stepApproval,
	pending: MESSAGES.stepPending,
	apply: MESSAGES.stepApply,
	check: MESSAGES.stepCheck,
	promote: MESSAGES.stepPromote,
	signal: MESSAGES.stepSignal,
};

function statusLabel(status: string): string {
	return (MESSAGES.stepStatus as Record<string, string>)[status] ?? sanitizeTerminalText(status, 16);
}

/** Un paso por línea, con su estado. Los pasos vienen del server: sólo se muestran etiquetas propias. */
export function formatSteps(steps: RunStep[]): string {
	return steps
		.map((entry) => {
			const label = STEP_LABELS[entry.step];
			const text = typeof label === "function" ? label(Number.isSafeInteger(entry.index) ? (entry.index as number) : 0) : (label ?? sanitizeTerminalText(String(entry.step), 24));
			return `  ${text}: ${statusLabel(entry.status)}`;
		})
		.join("\n");
}

function headline(input: RunSummaryInput): string {
	const version = input.version ?? null;
	const bits = input.bits === null ? null : Math.round(input.bits);
	switch (input.result) {
		case "done":
			if (input.kind === "set") return MESSAGES.summarySet(version);
			if (input.kind === "restore") return MESSAGES.summaryRestored(version);
			return MESSAGES.summaryRotated(version, bits);
		case "signalsPending":
			return MESSAGES.summarySignalsPending(version);
		case "checked":
			return MESSAGES.summaryChecked;
		case "checkFailed":
			return MESSAGES.summaryCheckFailed;
		case "pendingApply":
			return MESSAGES.summaryPendingApply;
		case "rejected":
			return MESSAGES.summaryRejected;
	}
}

/** Resumen final de la corrida. Nunca incluye un valor: sólo versión, bits y estado de cada paso. */
export function formatRunSummary(input: RunSummaryInput): string {
	const lines: string[] = [];
	if (input.resumedFrom) lines.push(MESSAGES.summaryResumedFrom(sanitizeTerminalText(input.resumedFrom, 40)));
	lines.push(headline(input));
	if (input.weak && !input.dryRun) lines.push(MESSAGES.summaryWeak(MIN_RECIPE_BITS));
	if (input.steps.length > 0) lines.push(formatSteps(input.steps));
	return lines.join("\n");
}
