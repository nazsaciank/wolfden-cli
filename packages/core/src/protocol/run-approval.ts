import { CoreError } from "../crypto/errors.ts";
import { toBase64Url, utf8Encode } from "../crypto/encoding.ts";
import { ITEM_UID_PATTERN } from "../crypto/item-secret.ts";
import { RecipeSchema } from "../crypto/recipe.ts";
import type { Recipe } from "../crypto/recipe.ts";
import { KeyIdSchema } from "../crypto/schemas.ts";

import { RotationConfigSchema, RunKind } from "./runs.ts";
import type { RotationConfig } from "./runs.ts";

/**
 * Lo que el dueño aprueba en una corrida de escritura. El navegador y el CLI calculan el mismo digest con esta misma función: la copia de la llave
 * del item viaja atada a él, así que un server que cambie algo después de aprobar no logra que se abra nada.
 * Isomórfico: sin `node:*` ni `Bun`.
 */
export const RUN_APPROVAL_LABEL = "wolfden-vault/v1/run-approval";

export type RunApprovalBinding = {
	runUid: string;
	runKeyId: string;
	itemUid: string;
	kind: RunKind;
	dryRun: boolean;
	baseVersion: number;
	restoreRevision: number | null;
	config: RotationConfig;
	recipe: Recipe | null;
};

const invalid = () => new CoreError("INVALID_REQUEST_BODY", 400);

function uid(value: unknown): string {
	if (typeof value !== "string" || !ITEM_UID_PATTERN.test(value)) throw invalid();
	return value;
}

function positiveInteger(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw invalid();
	return value;
}

/** JSON canónico: claves ordenadas por unidad de código UTF-16, sólo null, booleanos, strings, enteros seguros, arrays y objetos planos */
function canonical(value: unknown): string {
	if (value === null) return "null";
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value)) throw invalid();
		return String(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (typeof value === "object") {
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) throw invalid();
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
	}
	throw invalid();
}

function normalize(binding: RunApprovalBinding): Record<string, unknown> {
	if (typeof binding !== "object" || binding === null) throw invalid();
	const runKeyId = KeyIdSchema.safeParse(binding.runKeyId);
	const kind = RunKind.safeParse(binding.kind);
	const config = RotationConfigSchema.safeParse(binding.config);
	const recipe = RecipeSchema.nullable().safeParse(binding.recipe);
	if (!runKeyId.success || !kind.success || !config.success || !recipe.success) throw invalid();
	if (typeof binding.dryRun !== "boolean") throw invalid();
	return {
		v: 1,
		runUid: uid(binding.runUid),
		runKeyId: runKeyId.data,
		itemUid: uid(binding.itemUid),
		kind: kind.data,
		dryRun: binding.dryRun,
		baseVersion: positiveInteger(binding.baseVersion),
		restoreRevision: binding.restoreRevision === null ? null : positiveInteger(binding.restoreRevision),
		config: config.data,
		recipe: recipe.data,
	};
}

export function encodeRunApproval(binding: RunApprovalBinding): string {
	return `${RUN_APPROVAL_LABEL}\n${canonical(normalize(binding))}`;
}

/** sha256 de la codificación canónica, en base64url (43 caracteres) */
export async function runApprovalDigest(binding: RunApprovalBinding): Promise<string> {
	const bytes = utf8Encode(encodeRunApproval(binding));
	return toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}
