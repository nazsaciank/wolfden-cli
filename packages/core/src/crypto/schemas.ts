import z from "zod";
import { ENVELOPE_PATTERN } from "./envelope.ts";
import { ITEM_UID_PATTERN } from "./item-secret.ts";
import { SEALED_AUTH_PATTERN, SEALED_PATTERN } from "./seal.ts";

/** Tope del ciphertext de un secret que acepta el server */
export const CIPHERTEXT_MAX_LENGTH = 65536;
const ENVELOPE_MAX_LENGTH = 4096;

const invalidKey = "vaultCrypto.errors.invalidKey";
const invalidKdf = "vaultCrypto.errors.invalidKdf";

export const AuthKeySchema = z.string(invalidKey).regex(/^[A-Za-z0-9_-]{43}$/, invalidKey);
export type AuthKeySchema = z.input<typeof AuthKeySchema>;

export const EnvelopeSchema = z.string(invalidKey).max(ENVELOPE_MAX_LENGTH, invalidKey).regex(ENVELOPE_PATTERN, invalidKey);
export type EnvelopeSchema = z.input<typeof EnvelopeSchema>;

export const CiphertextSchema = z.string(invalidKey).max(CIPHERTEXT_MAX_LENGTH, "vaultCrypto.errors.ciphertextTooLarge").regex(ENVELOPE_PATTERN, invalidKey);
export type CiphertextSchema = z.input<typeof CiphertextSchema>;

export const SealedSchema = z.string(invalidKey).max(ENVELOPE_MAX_LENGTH, invalidKey).regex(SEALED_PATTERN, invalidKey);
export type SealedSchema = z.input<typeof SealedSchema>;

export const SealedAuthSchema = z.string(invalidKey).max(ENVELOPE_MAX_LENGTH, invalidKey).regex(SEALED_AUTH_PATTERN, invalidKey);
export type SealedAuthSchema = z.input<typeof SealedAuthSchema>;

export const PublicKeySchema = z.string(invalidKey).regex(/^[A-Za-z0-9_-]{87}$/, invalidKey);
export type PublicKeySchema = z.input<typeof PublicKeySchema>;

export const KeyIdSchema = z.string(invalidKey).regex(/^[A-Za-z0-9_-]{22}$/, invalidKey);
export type KeyIdSchema = z.input<typeof KeyIdSchema>;

export const VaultIdSchema = KeyIdSchema;
export type VaultIdSchema = z.input<typeof VaultIdSchema>;

export const ItemUidSchema = z.string(invalidKey).regex(ITEM_UID_PATTERN, invalidKey);
export type ItemUidSchema = z.input<typeof ItemUidSchema>;

/** Cotas estructurales; el piso de seguridad (m >= 19456, t >= 2) lo aplican el cliente y `kdf-floor.ts` en el server */
export const KdfParamsSchema = z.object({
	alg: z.literal("argon2id", invalidKdf),
	v: z.literal(19, invalidKdf),
	m: z.number(invalidKdf).int(invalidKdf).min(8, invalidKdf).max(1048576, invalidKdf),
	t: z.number(invalidKdf).int(invalidKdf).min(1, invalidKdf).max(10, invalidKdf),
	p: z.number(invalidKdf).int(invalidKdf).min(1, invalidKdf).max(4, invalidKdf),
	salt: z.string(invalidKdf).regex(/^[A-Za-z0-9_-]{22}$/, invalidKdf),
});
export type KdfParamsSchema = z.input<typeof KdfParamsSchema>;

const wrapInvalid = "vaultCrypto.errors.wrapInvalid";

export const RecoveryEntrySchema = z.object({ proof: AuthKeySchema, wrap: EnvelopeSchema });
export type RecoveryEntrySchema = z.input<typeof RecoveryEntrySchema>;

export const RecoveryEntriesSchema = z.array(RecoveryEntrySchema, wrapInvalid).length(10, wrapInvalid);
export type RecoveryEntriesSchema = z.input<typeof RecoveryEntriesSchema>;

export const VaultSetupSchema = z.object({
	vaultId: VaultIdSchema,
	kdf: KdfParamsSchema,
	authKey: AuthKeySchema,
	masterWrap: EnvelopeSchema,
	publicKey: PublicKeySchema,
	publicKeyId: KeyIdSchema,
	privateKeyEnc: EnvelopeSchema,
	rescueWrap: SealedSchema,
	rescueKeyId: KeyIdSchema,
	recoveryCodes: RecoveryEntriesSchema,
});
export type VaultSetupSchema = z.input<typeof VaultSetupSchema>;
