import { z } from "zod";

import { fromBase64Url, randomBytes, toBase64Url } from "../crypto/encoding.ts";
import { ITEM_UID_PATTERN } from "../crypto/item-secret.ts";
import { RecipeSchema } from "../crypto/recipe.ts";
import { KeyIdSchema, PublicKeySchema } from "../crypto/schemas.ts";
import type { Recipe } from "../crypto/recipe.ts";

import { CREDENTIAL_PREFIX, ROTATION_SIGNALS_MAX } from "./constants.ts";

/**
 * Contrato de `/api/v1/runs/*`. Ningún tipo lleva el valor en claro de un secret: sólo ciphertext, copias selladas y estados.
 * Isomórfico: sin dependencias de runtime.
 */
const RUN_SECRET_LENGTH = 32;
const RUN_SECRET_B64_LENGTH = 43;
const B64URL = /^[A-Za-z0-9_-]+$/;

export function generateRunSecret(): string {
	return CREDENTIAL_PREFIX.run + toBase64Url(randomBytes(RUN_SECRET_LENGTH));
}

/** sha256 en base64url (43 caracteres); `null` si el formato no cierra */
export async function hashRunSecret(value: string): Promise<string | null> {
	if (typeof value !== "string" || !value.startsWith(CREDENTIAL_PREFIX.run)) return null;
	const body = value.slice(CREDENTIAL_PREFIX.run.length);
	if (body.length !== RUN_SECRET_B64_LENGTH || !B64URL.test(body)) return null;
	let bytes: Uint8Array;
	try {
		bytes = fromBase64Url(body);
	} catch {
		return null;
	}
	if (bytes.length !== RUN_SECRET_LENGTH) return null;
	return toBase64Url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}

export const RunKind = z.enum(["rotate", "set", "restore"], "runs.kind.invalid");
export type RunKind = z.infer<typeof RunKind>;

export const RunStatus = z.enum(
	["requested", "approved", "pending_saved", "applied", "promoted", "done", "done_signals_pending", "failed", "declined", "aborted", "discarded", "expired"],
	"runs.status.invalid",
);
export type RunStatus = z.infer<typeof RunStatus>;

export const OPEN_RUN_STATUSES: readonly RunStatus[] = ["requested", "approved", "pending_saved", "applied", "promoted", "done_signals_pending"];

const invalidProvider = "rotation.provider.invalid";
const invalidUid = "rotation.item.invalid";
const ItemUid = z.string(invalidUid).regex(ITEM_UID_PATTERN, invalidUid);

const AtlasProvider = z
	.object({
		id: z.literal("atlas", invalidProvider),
		params: z
			.object({
				groupId: z.string(invalidProvider).regex(/^[0-9a-f]{24}$/, invalidProvider),
				username: z.string(invalidProvider).min(1, invalidProvider).max(128, invalidProvider),
				databaseName: z.string(invalidProvider).min(1, invalidProvider).max(64, invalidProvider).default("admin"),
			})
			.strict(),
	})
	.strict();

const SupabaseProvider = z
	.object({
		id: z.literal("supabase", invalidProvider),
		params: z.object({ projectRef: z.string(invalidProvider).regex(/^[a-z]{20}$/, invalidProvider) }).strict(),
	})
	.strict();

export const ProviderConfigSchema = z.discriminatedUnion("id", [AtlasProvider, SupabaseProvider], invalidProvider);
export type ProviderConfigSchema = z.infer<typeof ProviderConfigSchema>;

const DeployHookSignal = z.object({ kind: z.literal("deployHook", "rotation.signal.invalid"), urlItemUid: ItemUid }).strict();
const WebhookSignal = z.object({ kind: z.literal("webhook", "rotation.signal.invalid"), urlItemUid: ItemUid, secretItemUid: ItemUid }).strict();

export const SignalConfigSchema = z.discriminatedUnion("kind", [DeployHookSignal, WebhookSignal], "rotation.signal.invalid");
export type SignalConfigSchema = z.infer<typeof SignalConfigSchema>;

export const RotationConfigSchema = z
	.object({
		provider: ProviderConfigSchema.nullable(),
		adminItemUid: ItemUid.nullable(),
		signals: z.array(SignalConfigSchema).max(ROTATION_SIGNALS_MAX, "rotation.signals.max"),
	})
	.strict()
	.superRefine((config, ctx) => {
		if ((config.provider === null) !== (config.adminItemUid === null)) ctx.addIssue({ code: "custom", message: "rotation.admin.required", path: ["adminItemUid"] });
	});
export type RotationConfigSchema = z.infer<typeof RotationConfigSchema>;
export type RotationConfig = RotationConfigSchema;

const invalidRun = "runs.body.invalid";
const Base64UrlHash = z.string(invalidRun).regex(/^[A-Za-z0-9_-]{43}$/, invalidRun);

export const CreateRunBody = z
	.object({
		itemUid: ItemUid,
		kind: RunKind,
		dryRun: z.boolean(invalidRun).default(false),
		restoreRevision: z.number(invalidRun).int(invalidRun).min(1, invalidRun).optional(),
		runPublicKey: PublicKeySchema,
		runKeyId: KeyIdSchema,
		runAuthHash: Base64UrlHash,
	})
	.strict()
	.superRefine((body, ctx) => {
		if (body.kind === "restore" && body.restoreRevision === undefined) ctx.addIssue({ code: "custom", message: invalidRun, path: ["restoreRevision"] });
		if (body.kind !== "restore" && body.restoreRevision !== undefined) ctx.addIssue({ code: "custom", message: invalidRun, path: ["restoreRevision"] });
		if (body.dryRun && body.kind !== "rotate") ctx.addIssue({ code: "custom", message: invalidRun, path: ["dryRun"] });
	});
export type CreateRunBody = z.input<typeof CreateRunBody>;

export type RunStep = {
	step: "approval" | "pending" | "apply" | "check" | "promote" | "signal";
	index?: number;
	status: "pending" | "ok" | "failed" | "skipped" | "discarded";
};

export type CreateRunResult = {
	runUid: string;
	resumed: boolean;
	resumedFrom?: string;
	status: RunStatus;
	approvalRequired: boolean;
	expiresAt: string;
	approvalUrl: string;
	steps: RunStep[];
	provider: { id: ProviderConfigSchema["id"] } | null;
	recipe: { bits: number | null; weak: boolean };
};

export type RunMaterialCopy = { via: "run" | "machine"; wrap: string; recipientKeyId: string; senderKeyId: string };

export type RunMaterialEntry = {
	role: "item" | "admin" | "signalUrl" | "signalSecret";
	signalIndex?: number;
	itemUid: string;
	keyEpoch: number;
	secretVersion: number;
	ciphertext: string | null;
	username: string | null;
	copy: RunMaterialCopy;
};

export type RunMaterial = {
	approver: { publicKey: string; publicKeyId: string };
	/** Versión del item cuando se pidió la corrida; entra en el digest de aprobación */
	baseVersion: number;
	config: RotationConfig;
	recipe: Recipe | null;
	entries: RunMaterialEntry[];
	pending: { ciphertext: string; newVersion: number; keyEpoch: number } | null;
};

export type RunStateResult = {
	runUid: string;
	status: RunStatus;
	expiresAt: string;
	grantExpiresAt: string | null;
	steps: RunStep[];
	material: RunMaterial | null;
};

export const PendingBody = z
	.object({
		ciphertext: z.string(invalidRun).min(1, invalidRun).max(64 * 1024, invalidRun),
		newVersion: z.number(invalidRun).int(invalidRun).min(2, invalidRun),
		keyEpoch: z.number(invalidRun).int(invalidRun).min(1, invalidRun),
		bits: z.number(invalidRun).int(invalidRun).min(0, invalidRun).nullable(),
		weak: z.boolean(invalidRun),
	})
	.strict();
export type PendingBody = z.input<typeof PendingBody>;

const Reason = z.string(invalidRun).max(64, invalidRun).regex(/^[a-z0-9_.-]+$/, invalidRun).optional();

export const ReportBody = z.discriminatedUnion(
	"step",
	[
		z.object({ step: z.literal("apply"), outcome: z.enum(["started", "applied", "rejected", "ambiguous"], invalidRun), reason: Reason, final: z.boolean(invalidRun).optional() }).strict(),
		z.object({ step: z.literal("check"), outcome: z.enum(["ok", "rejected", "ambiguous"], invalidRun), reason: Reason }).strict(),
		z
			.object({
				step: z.literal("signal"),
				index: z.number(invalidRun).int(invalidRun).min(0, invalidRun).max(ROTATION_SIGNALS_MAX - 1, invalidRun),
				status: z.enum(["ok", "failed", "skipped"], invalidRun),
				reason: Reason,
			})
			.strict(),
		z.object({ step: z.literal("abort"), reason: Reason }).strict(),
	],
	invalidRun,
);
export type ReportBody = z.input<typeof ReportBody>;

export const PromoteBody = z.object({}).strict();
export type PromoteBody = z.input<typeof PromoteBody>;

export type RunSummary = {
	runUid: string;
	itemUid: string;
	kind: RunKind;
	dryRun: boolean;
	status: RunStatus;
	requestedAt: string;
	closedAt: string | null;
	steps: RunStep[];
	result: { revision: number } | null;
};

export type RunListResult = { runs: RunSummary[] };
