import { z } from "zod";

import { EnvelopeSchema, ItemUidSchema, PublicKeySchema } from "../crypto/schemas.ts";

import type { MachineKind, MachineScope } from "./machine-types.ts";

/**
 * Contrato de `/api/v1/*`. Lo importan los route handlers y el CLI: sin `@/constants/environments`, `@/modules/database`, mongoose ni `next/*`.
 */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const LinkStartBody = z
	.object({
		linkToken: z.string("machines.code.invalid").min(1, "machines.code.invalid").max(1024, "machines.code.invalid"),
		publicKey: PublicKeySchema,
		authHash: z.string("machines.code.invalid").regex(/^[0-9a-f]{64}$/, "machines.code.invalid"),
		privateKeyEnc: EnvelopeSchema,
		name: z.string("machines.name.required").trim().min(1, "machines.name.required").max(60, "machines.name.too_long"),
		kind: z.enum(["laptop", "github"], "machines.kind.invalid"),
		github: z
			.object({
				repository: z.string("machines.github.invalid").regex(/^[\w.-]+\/[\w.-]+$/, "machines.github.invalid"),
				repositoryId: z.string("machines.github.invalid").regex(/^\d{1,20}$/, "machines.github.invalid"),
				repositoryOwnerId: z.string("machines.github.invalid").regex(/^\d{1,20}$/, "machines.github.invalid"),
			})
			.strict()
			.optional(),
		cliVersion: z.string("machines.code.invalid").regex(SEMVER, "machines.code.invalid"),
	})
	.strict();
export type LinkStartBody = z.input<typeof LinkStartBody>;

/** `browserLogin` ausente: el server no soporta el login por navegador y el CLI usa el flujo con código */
export type LinkInitResult = { machineUid: string; linkToken: string; expiresAt: string; browserLogin?: boolean };

export type LinkStartResult = { machineUid: string; code: string; expiresAt: string };

/**
 * Contrato ÚNICO del estado del vínculo: discriminante `status`. `authorized` = el dueño autorizó y la máquina espera que la terminal confirme;
 * `approved` = ya activa (server o CLI anterior). Los dos llevan `machine` y `owner`.
 */
export type LinkStatusResult =
	| { status: "pending" | "expired" }
	| { status: "denied"; reason?: "keyMismatch" }
	| {
			status: "approved" | "authorized";
			machine: { uid: string; name: string; kind: MachineKind; expiresAt: string };
			owner: { uid: string; name: string; publicKey: string; publicKeyId: string };
	  };
export type LinkStatusGranted = Extract<LinkStatusResult, { status: "approved" | "authorized" }>;

export const LinkConfirmBody = z.object({ outcome: z.enum(["saved", "aborted"], "machines.confirm.invalid") }).strict();
export type LinkConfirmBody = z.input<typeof LinkConfirmBody>;

export type LinkConfirmResult =
	| { outcome: "saved"; machine: { uid: string; name: string; kind: MachineKind; expiresAt: string }; itemCount: number; groupCount: number }
	| { outcome: "aborted" };

export const OidcExchangeBody = z
	.object({
		machineUid: ItemUidSchema,
		jwt: z.string("machines.github.invalid").min(1, "machines.github.invalid").max(8192, "machines.github.invalid"),
	})
	.strict();
export type OidcExchangeBody = z.input<typeof OidcExchangeBody>;

export type OidcExchangeResult = { token: string; expiresAt: string };

export type MeResult = {
	machine: { uid: string; name: string; kind: MachineKind; expiresAt: string; publicKey: string; publicKeyId: string; scopes: MachineScope[] };
	privateKeyEnc: string;
	owner: { uid: string; name: string; publicKey: string; publicKeyId: string };
};

export type ApiItem = {
	uid: string;
	title: string;
	username: string | null;
	groupUid: string;
	groupTitle: string;
	state: "ready" | "pending";
	deliverable: boolean;
	reason: "confirmOnReveal" | "keyPending" | "legacy" | null;
};
export type ItemsResult = { items: ApiItem[]; truncated: boolean };

export const RevealBody = z
	.object({
		itemUids: z
			.array(ItemUidSchema, "machines.items.invalid")
			.min(1, "machines.items.invalid")
			.max(25, "machines.items.too_many")
			.refine((uids) => new Set(uids).size === uids.length, "machines.items.invalid"),
	})
	.strict();
export type RevealBody = z.input<typeof RevealBody>;

export type RevealedItem = {
	ok: true;
	itemUid: string;
	secretVersion: number;
	keyEpoch: number;
	ciphertext: string;
	copy: { recipientKeyId: string; senderKeyId: string; senderUid: string; senderPublicKey: string; wrap: string };
};
export type RevealFailure = { ok: false; itemUid: string; code: string; message: string };
export type RevealResult = { items: (RevealedItem | RevealFailure)[] };

export type ApiErrorBody = { ok: false; error: { code: string; message: string; minVersion?: string; retryAfterMs?: number } };

/** `runs` y `runsMinCliVersion` ausentes: el server no soporta corridas de escritura */
export type StatusResult = { apiVersion: number; minCliVersion: string; runs?: boolean; runsMinCliVersion?: string };
