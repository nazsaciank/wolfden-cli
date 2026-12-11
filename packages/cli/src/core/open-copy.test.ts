import { describe, expect, test } from "bun:test";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { encryptSecret, generateItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { sealItemKey } from "@wolfden-vault/core/seal";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { RevealedItem } from "@wolfden-vault/core/protocol/api";
import type { MachineIdentity } from "./machine-keys.ts";
import { openRevealedItem } from "./open-copy.ts";

const UID = "ABCDEFGHIJKL";

async function setup(sealer: "owner" | "fake" = "owner") {
	const machine = await generateUserKeyPair();
	const machineId = await publicKeyId(machine.publicKeyRaw);
	const owner = await generateUserKeyPair();
	const ownerId = await publicKeyId(owner.publicKeyRaw);
	const fake = await generateUserKeyPair();
	const fakeId = await publicKeyId(fake.publicKeyRaw);
	const sender = sealer === "owner" ? { ...owner, id: ownerId } : { ...fake, id: fakeId };
	const identity: MachineIdentity = { privateKey: machine.privateKey, publicKeyRaw: machine.publicKeyRaw, publicKeyId: machineId, ownerKeyId: ownerId };
	const itemKey = generateItemKey();
	const wrap = await sealItemKey({
		senderPrivateKey: sender.privateKey,
		senderPublicRaw: sender.publicKeyRaw,
		senderKeyId: sender.id,
		recipientPublicRaw: machine.publicKeyRaw,
		recipientKeyId: machineId,
		itemKey,
		itemUid: UID,
		keyEpoch: 2,
	});
	const item: RevealedItem = {
		ok: true,
		itemUid: UID,
		secretVersion: 3,
		keyEpoch: 2,
		ciphertext: await encryptSecret(itemKey, "hunter2", UID, 3),
		copy: { recipientKeyId: machineId, senderKeyId: sender.id, senderUid: "x", senderPublicKey: toBase64Url(sender.publicKeyRaw), wrap },
	};
	return { identity, item };
}

describe("openRevealedItem", () => {
	test("abre una copia del owner fijado", async () => {
		const { identity, item } = await setup();
		expect(await openRevealedItem(identity, UID, item)).toBe("hunter2");
	});

	test("material válido de otro item entregado como respuesta al pedido falla", async () => {
		const { identity, item } = await setup();
		await expect(openRevealedItem(identity, "ZZZZZZZZZZZZ", item)).rejects.toMatchObject({ code: "VAULT_DECRYPT_ERROR" });
		expect(await openRevealedItem(identity, UID, item)).toBe("hunter2");
	});

	test("recipientKeyId ajeno falla", async () => {
		const { identity, item } = await setup();
		await expect(openRevealedItem(identity, UID, { ...item, copy: { ...item.copy, recipientKeyId: "otro" } })).rejects.toMatchObject({ code: "VAULT_DECRYPT_ERROR" });
	});

	test("pública del remitente que no corresponde a senderKeyId falla", async () => {
		const { identity, item } = await setup();
		const other = await generateUserKeyPair();
		await expect(openRevealedItem(identity, UID, { ...item, copy: { ...item.copy, senderPublicKey: toBase64Url(other.publicKeyRaw) } })).rejects.toMatchObject({
			code: "VAULT_DECRYPT_ERROR",
		});
	});

	test("owner falso coherente pero distinto del fijado falla", async () => {
		const { identity, item } = await setup("fake");
		await expect(openRevealedItem(identity, UID, item)).rejects.toMatchObject({ code: "VAULT_DECRYPT_ERROR" });
	});

	test("keyEpoch o secretVersion alterados fallan", async () => {
		const { identity, item } = await setup();
		await expect(openRevealedItem(identity, UID, { ...item, keyEpoch: 9 })).rejects.toMatchObject({ code: "VAULT_DECRYPT_ERROR" });
		await expect(openRevealedItem(identity, UID, { ...item, secretVersion: 9 })).rejects.toMatchObject({ code: "VAULT_DECRYPT_ERROR" });
	});
});
