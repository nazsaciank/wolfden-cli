import { describe, expect, test } from "bun:test";
import { randomBytes, utf8Decode, utf8Encode } from "./encoding.ts";
import { generateUserKeyPair, publicKeyId } from "./keypair.ts";
import { unwrapMachinePrivateKey, wrapMachinePrivateKey } from "./machine-key.ts";
import { openSealed, sealToPublicKey } from "./seal.ts";
import { fails } from "./vault-crypto.test-utils.ts";

const UID = "abcdefghijkl";

async function setup() {
	const { publicKeyRaw, privateKey } = await generateUserKeyPair();
	const keyId = await publicKeyId(publicKeyRaw);
	const half = randomBytes(32);
	const envelope = await wrapMachinePrivateKey(half, UID, keyId, privateKey);
	return { publicKeyRaw, privateKey, keyId, half, envelope };
}

describe("envoltura de la privada de la máquina", () => {
	test("round-trip: la privada devuelta abre un sellado y no es extraíble", async () => {
		const { publicKeyRaw, keyId, half, envelope } = await setup();
		const priv = await unwrapMachinePrivateKey(half, UID, keyId, envelope);
		const ctx = utf8Encode("ctx");
		const sealed = await sealToPublicKey(publicKeyRaw, utf8Encode("hola"), ctx);
		expect(utf8Decode(await openSealed(priv, publicKeyRaw, sealed, ctx))).toBe("hola");
		expect(priv.extractable).toBe(false);
	});

	test("otra mitad de llave falla", async () => {
		const { keyId, envelope } = await setup();
		expect(await fails(unwrapMachinePrivateKey(randomBytes(32), UID, keyId, envelope))).toBe(true);
	});

	test("otro machineUid o otra publicKeyId falla", async () => {
		const { keyId, half, envelope } = await setup();
		expect(await fails(unwrapMachinePrivateKey(half, "otro-uid-1234", keyId, envelope))).toBe(true);
		expect(await fails(unwrapMachinePrivateKey(half, UID, "z".repeat(22), envelope))).toBe(true);
	});

	test("una mitad de longitud distinta de 32 falla con VAULT_DECRYPT_ERROR", async () => {
		const { privateKey, keyId, envelope } = await setup();
		const err = await unwrapMachinePrivateKey(randomBytes(16), UID, keyId, envelope).catch((e: unknown) => e);
		expect((err as { code?: string }).code).toBe("VAULT_DECRYPT_ERROR");
		expect(await fails(wrapMachinePrivateKey(randomBytes(31), UID, keyId, privateKey))).toBe(true);
	});

	test("un sobre manipulado falla con VAULT_DECRYPT_ERROR", async () => {
		const { keyId, half } = await setup();
		const err = await unwrapMachinePrivateKey(half, UID, keyId, "basura").catch((e: unknown) => e);
		expect((err as { code?: string }).code).toBe("VAULT_DECRYPT_ERROR");
	});
});
