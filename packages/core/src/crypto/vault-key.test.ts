import { describe, expect, test } from "bun:test";
import { randomBytes, utf8Decode, utf8Encode } from "./encoding.ts";
import { importAesKey, openSymmetric, sealSymmetric } from "./envelope.ts";
import { generateUserKeyPair } from "./keypair.ts";
import { aad } from "./labels.ts";
import { openSealed } from "./seal.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { derivePasskeyWrapKey, generateVaultId, generateVaultKey, importVaultKey, sealVaultKeyForRescue, unwrapVaultKey, wrapVaultKey } from "./vault-key.ts";

describe("llave de vault", () => {
	test("generateVaultKey 32 B y vaultId de 22 chars", () => {
		expect(generateVaultKey().length).toBe(32);
		expect(generateVaultId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
	});

	test("wrap/unwrap con la misma vaultId; otra vaultId falla", async () => {
		const kek = await importAesKey(randomBytes(32));
		const raw = generateVaultKey();
		const vaultId = generateVaultId();
		const wrap = await wrapVaultKey(kek, raw, aad.masterWrap(vaultId));
		expect(await unwrapVaultKey(kek, wrap, aad.masterWrap(vaultId))).toEqual(raw);
		expect(await fails(unwrapVaultKey(kek, wrap, aad.masterWrap(generateVaultId())))).toBe(true);
	});

	test("importVaultKey no es extraíble", async () => {
		const key = await importVaultKey(generateVaultKey());
		expect(key.extractable).toBe(false);
		expect(await fails(globalThis.crypto.subtle.exportKey("raw", key))).toBe(true);
	});

	test("sealVaultKeyForRescue abre con la privada de rescate", async () => {
		const rescue = await generateUserKeyPair();
		const raw = generateVaultKey();
		const vaultId = generateVaultId();
		const sealed = await sealVaultKeyForRescue(rescue.publicKeyRaw, raw, vaultId);
		expect(await openSealed(rescue.privateKey, rescue.publicKeyRaw, sealed, aad.rescueWrap(vaultId))).toEqual(raw);
	});

	test("derivePasskeyWrapKey envuelve y abre; otro prf no abre", async () => {
		const prf = randomBytes(32);
		const vaultId = generateVaultId();
		const a = aad.passkeyWrap(vaultId, "pk1");
		const envelope = await sealSymmetric(await derivePasskeyWrapKey(prf), utf8Encode("x"), a);
		expect(utf8Decode(await openSymmetric(await derivePasskeyWrapKey(prf), envelope, a))).toBe("x");
		expect(await fails(openSymmetric(await derivePasskeyWrapKey(randomBytes(32)), envelope, a))).toBe(true);
	});
});
