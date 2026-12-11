import { describe, expect, test } from "bun:test";
import { EXIT } from "../messages.ts";
import { fromBase64Url, toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { ITEM_UID_PATTERN, generateItemKey, openSealedItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { sealItemKey } from "@wolfden-vault/core/seal";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { formatKeyHalf, hashAccessHalf } from "@wolfden-vault/core/protocol/credential";
import { createLinkMaterial, openMachinePrivateKey } from "./machine-keys.ts";

async function linked() {
	const material = await createLinkMaterial("Abc123_-xyz9");
	const ownerKeyId = "owner-key-id";
	const keyHalf = await formatKeyHalf({ machineUid: material.machineUid, ownerKeyId, secret: material.keySecret });
	return { material, ownerKeyId, keyHalf };
}

describe("createLinkMaterial", () => {
	test("uid válido, hash coherente y publicKeyId recomputable", async () => {
		const { material } = await linked();
		expect(material.machineUid).toBe("Abc123_-xyz9");
		expect(ITEM_UID_PATTERN.test(material.machineUid)).toBe(true);
		expect<string | null>(material.authHash).toBe(await hashAccessHalf(material.access));
		expect(material.publicKeyId).toBe(await publicKeyId(fromBase64Url(material.publicKey)));
	});
});

describe("openMachinePrivateKey", () => {
	test("devuelve una privada no extraíble que deriva el mismo secreto", async () => {
		const { material, keyHalf, ownerKeyId } = await linked();
		const identity = await openMachinePrivateKey({ keyHalf, publicKey: material.publicKey, publicKeyId: material.publicKeyId, privateKeyEnc: material.privateKeyEnc });
		expect(identity.ownerKeyId).toBe(ownerKeyId);
		expect(identity.privateKey.extractable).toBe(false);
		const owner = await generateUserKeyPair();
		const ownerId = await publicKeyId(owner.publicKeyRaw);
		const itemKey = generateItemKey();
		const wrap = await sealItemKey({
			senderPrivateKey: owner.privateKey,
			senderPublicRaw: owner.publicKeyRaw,
			senderKeyId: ownerId,
			recipientPublicRaw: identity.publicKeyRaw,
			recipientKeyId: identity.publicKeyId,
			itemKey,
			itemUid: "AAAAAAAAAAAA",
			keyEpoch: 1,
		});
		const opened = await openSealedItemKey({
			privateKey: identity.privateKey,
			ownPublicRaw: identity.publicKeyRaw,
			ownKeyId: identity.publicKeyId,
			senderPublicRaw: owner.publicKeyRaw,
			senderKeyId: ownerId,
			wrap,
			itemUid: "AAAAAAAAAAAA",
			keyEpoch: 1,
		});
		expect(toBase64Url(opened)).toBe(toBase64Url(itemKey));
	});

	test("mitad de otra máquina o con checksum roto falla", async () => {
		const { material, ownerKeyId } = await linked();
		const other = await createLinkMaterial("Other_uid-12");
		const foreign = await formatKeyHalf({ machineUid: other.machineUid, ownerKeyId, secret: other.keySecret });
		const base = { publicKey: material.publicKey, publicKeyId: material.publicKeyId, privateKeyEnc: material.privateKeyEnc };
		await expect(openMachinePrivateKey({ ...base, keyHalf: foreign })).rejects.toMatchObject({ message: expect.any(String) });
		const good = await formatKeyHalf({ machineUid: material.machineUid, ownerKeyId, secret: material.keySecret });
		const broken = good.slice(0, -1) + (good.endsWith("A") ? "B" : "A");
		await expect(openMachinePrivateKey({ ...base, keyHalf: broken })).rejects.toMatchObject({ name: "CliError", exitCode: EXIT.credential });
	});

	test("publicKeyId distinto del recomputado falla", async () => {
		const { material, keyHalf } = await linked();
		await expect(openMachinePrivateKey({ keyHalf, publicKey: material.publicKey, publicKeyId: "otro", privateKeyEnc: material.privateKeyEnc })).rejects.toMatchObject({
			code: "VAULT_DECRYPT_ERROR",
		});
	});
});
