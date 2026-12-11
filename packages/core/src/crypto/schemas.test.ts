import { describe, expect, test } from "bun:test";
import { generateUserKeyPair, publicKeyId, wrapPrivateKey } from "./keypair.ts";
import { aad } from "./labels.ts";
import { generateRecoverySet } from "./recovery-code.ts";
import { AuthKeySchema, CIPHERTEXT_MAX_LENGTH, CiphertextSchema, KdfParamsSchema, PublicKeySchema, RecoveryEntriesSchema, VaultSetupSchema } from "./schemas.ts";
import { generateVaultId, generateVaultKey, importVaultKey, sealVaultKeyForRescue, wrapVaultKey } from "./vault-key.ts";
import { randomBytes, toBase64Url } from "./encoding.ts";
import { importAesKey } from "./envelope.ts";

const message = (result: { success: boolean; error?: { issues: { message: string }[] } }) => result.error?.issues[0]?.message;

describe("schemas de formato", () => {
	test("AuthKeySchema acepta 43 chars base64url y rechaza el resto", () => {
		expect(AuthKeySchema.safeParse("A".repeat(43)).success).toBe(true);
		for (const bad of ["A".repeat(42), "A".repeat(44), "+".repeat(43)]) {
			const result = AuthKeySchema.safeParse(bad);
			expect(result.success).toBe(false);
			expect(message(result)).toBe("vaultCrypto.errors.invalidKey");
		}
	});

	test("CiphertextSchema rechaza más de CIPHERTEXT_MAX_LENGTH", () => {
		expect(CIPHERTEXT_MAX_LENGTH).toBe(65536);
		const ok = `v1.${"A".repeat(16)}.${"B".repeat(100)}`;
		expect(CiphertextSchema.safeParse(ok).success).toBe(true);
		const big = `v1.${"A".repeat(16)}.${"B".repeat(65537)}`;
		const result = CiphertextSchema.safeParse(big);
		expect(result.success).toBe(false);
		expect(message(result)).toBe("vaultCrypto.errors.ciphertextTooLarge");
	});

	test("KdfParamsSchema cotas estructurales", () => {
		const base = { alg: "argon2id", v: 19, m: 19456, t: 2, p: 1, salt: generateVaultId() };
		expect(KdfParamsSchema.safeParse(base).success).toBe(true);
		for (const bad of [{ ...base, m: 2_000_000 }, { ...base, t: 0 }, { ...base, alg: "pbkdf2" }]) {
			const result = KdfParamsSchema.safeParse(bad);
			expect(result.success).toBe(false);
			expect(message(result)).toBe("vaultCrypto.errors.invalidKdf");
		}
	});

	test("RecoveryEntriesSchema exige exactamente 10", async () => {
		const { entries } = await generateRecoverySet(generateVaultKey(), generateVaultId());
		expect(RecoveryEntriesSchema.safeParse(entries).success).toBe(true);
		expect(RecoveryEntriesSchema.safeParse(entries.slice(1)).success).toBe(false);
		expect(RecoveryEntriesSchema.safeParse([...entries, entries[0]]).success).toBe(false);
	});

	test("VaultSetupSchema acepta el setup real", async () => {
		const vaultId = generateVaultId();
		const raw = generateVaultKey();
		const vaultKey = await importVaultKey(raw);
		const kek = await importAesKey(randomBytes(32));
		const pair = await generateUserKeyPair();
		const rescue = await generateUserKeyPair();
		const { entries } = await generateRecoverySet(raw, vaultId);
		const setup = {
			vaultId,
			kdf: { alg: "argon2id", v: 19, m: 19456, t: 2, p: 1, salt: toBase64Url(randomBytes(16)) },
			authKey: toBase64Url(randomBytes(32)),
			masterWrap: await wrapVaultKey(kek, raw, aad.masterWrap(vaultId)),
			publicKey: toBase64Url(pair.publicKeyRaw),
			publicKeyId: await publicKeyId(pair.publicKeyRaw),
			privateKeyEnc: await wrapPrivateKey(vaultKey, pair.privateKey, vaultId),
			rescueWrap: await sealVaultKeyForRescue(rescue.publicKeyRaw, raw, vaultId),
			rescueKeyId: await publicKeyId(rescue.publicKeyRaw),
			recoveryCodes: entries,
		};
		expect(PublicKeySchema.safeParse(setup.publicKey).success).toBe(true);
		const result = VaultSetupSchema.safeParse(setup);
		expect(result.success).toBe(true);
	});
});
