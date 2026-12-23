import { describe, expect, test } from "bun:test";
import {
	decryptSecret,
	encryptSecret,
	generateItemKey,
	generateItemUid,
	ITEM_UID_PATTERN,
	openRunItemKey,
	openSealedItemKey,
	unwrapItemKeyFromVault,
	wrapItemKeyForVault,
} from "./item-secret.ts";
import { sealItemKey, sealRunItemKey } from "../seal/index.ts";
import { generateUserKeyPair, publicKeyId } from "./keypair.ts";
import { aad } from "./labels.ts";
import { sealToPublicKey } from "./seal.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { generateVaultId, generateVaultKey, importVaultKey } from "./vault-key.ts";

describe("llave por item", () => {
	test("encrypt/decrypt round-trip", async () => {
		const key = generateItemKey();
		const uid = generateItemUid();
		for (const secret of ["", "línea 1\nlínea 2", "😀é".repeat(5000)]) {
			expect(await decryptSecret(key, await encryptSecret(key, secret, uid, 1), uid, 1)).toBe(secret);
		}
	});

	test("otro itemUid o secretVersion falla", async () => {
		const key = generateItemKey();
		const uid = generateItemUid();
		const ct = await encryptSecret(key, "x", uid, 1);
		expect(await fails(decryptSecret(key, ct, generateItemUid(), 1))).toBe(true);
		expect(await fails(decryptSecret(key, ct, uid, 2))).toBe(true);
	});

	test("wrap vault round-trip; otro keyEpoch falla", async () => {
		const vk = await importVaultKey(generateVaultKey());
		const vaultId = generateVaultId();
		const key = generateItemKey();
		const uid = generateItemUid();
		const wrap = await wrapItemKeyForVault(vk, key, uid, 0, vaultId);
		expect(await unwrapItemKeyFromVault(vk, wrap, uid, 0, vaultId)).toEqual(key);
		expect(await fails(unwrapItemKeyFromVault(vk, wrap, uid, 1, vaultId))).toBe(true);
	});

	async function setup() {
		const sender = await generateUserKeyPair();
		const recipient = await generateUserKeyPair();
		const senderKeyId = await publicKeyId(sender.publicKeyRaw);
		const recipientKeyId = await publicKeyId(recipient.publicKeyRaw);
		const itemKey = generateItemKey();
		const itemUid = generateItemUid();
		const keyEpoch = 3;
		const wrap = await sealItemKey({
			senderPrivateKey: sender.privateKey,
			senderPublicRaw: sender.publicKeyRaw,
			senderKeyId,
			recipientPublicRaw: recipient.publicKeyRaw,
			recipientKeyId,
			itemKey,
			itemUid,
			keyEpoch,
		});
		const open = (over: Partial<Parameters<typeof openSealedItemKey>[0]> = {}) =>
			openSealedItemKey({
				privateKey: recipient.privateKey,
				ownPublicRaw: recipient.publicKeyRaw,
				ownKeyId: recipientKeyId,
				senderPublicRaw: sender.publicKeyRaw,
				senderKeyId,
				wrap,
				itemUid,
				keyEpoch,
				...over,
			});
		return { sender, recipient, senderKeyId, recipientKeyId, itemKey, itemUid, keyEpoch, wrap, open };
	}

	test("sealed round-trip", async () => {
		const t = await setup();
		expect(await t.open()).toEqual(t.itemKey);
	});

	test("abrir con la pública de OTRO remitente falla", async () => {
		const t = await setup();
		const other = await generateUserKeyPair();
		expect(await fails(t.open({ senderPublicRaw: other.publicKeyRaw }))).toBe(true);
	});

	test("un tercero que se hace pasar por el remitente falla", async () => {
		const t = await setup();
		const attacker = await generateUserKeyPair();
		const attackerKeyId = await publicKeyId(attacker.publicKeyRaw);
		const forged = await sealItemKey({
			senderPrivateKey: attacker.privateKey,
			senderPublicRaw: attacker.publicKeyRaw,
			senderKeyId: attackerKeyId,
			recipientPublicRaw: t.recipient.publicKeyRaw,
			recipientKeyId: t.recipientKeyId,
			itemKey: t.itemKey,
			itemUid: t.itemUid,
			keyEpoch: t.keyEpoch,
		});
		// el destinatario cree que el remitente es el legítimo
		expect(await fails(t.open({ wrap: forged }))).toBe(true);
	});

	test("una copia anónima v1 (server comprometido) no abre", async () => {
		const t = await setup();
		const anon = await sealToPublicKey(t.recipient.publicKeyRaw, t.itemKey, aad.itemKeySealed(t.itemUid, t.keyEpoch, t.recipientKeyId, t.senderKeyId));
		expect(await fails(t.open({ wrap: anon }))).toBe(true);
	});

	test("cambiar senderKeyId, recipientKeyId, keyEpoch o itemUid falla", async () => {
		const t = await setup();
		expect(await fails(t.open({ senderKeyId: generateVaultId() }))).toBe(true);
		expect(await fails(t.open({ ownKeyId: generateVaultId() }))).toBe(true);
		expect(await fails(t.open({ keyEpoch: t.keyEpoch + 1 }))).toBe(true);
		expect(await fails(t.open({ itemUid: generateItemUid() }))).toBe(true);
	});

	test("generateItemUid matchea el patrón y no se repite", () => {
		const seen = new Set<string>();
		for (let i = 0; i < 1000; i++) {
			const uid = generateItemUid();
			expect(uid).toMatch(ITEM_UID_PATTERN);
			seen.add(uid);
		}
		expect(seen.size).toBe(1000);
	});
});

describe("copia de corrida", () => {
	test("sólo abre con el mismo digest, época y remitente, y no con la apertura sin digest", async () => {
		const sender = await generateUserKeyPair();
		const other = await generateUserKeyPair();
		const run = await generateUserKeyPair();
		const senderKeyId = await publicKeyId(sender.publicKeyRaw);
		const recipientKeyId = await publicKeyId(run.publicKeyRaw);
		const itemKey = generateItemKey();
		const uid = generateItemUid();
		const digest = "a".repeat(43);
		const wrap = await sealRunItemKey({
			senderPrivateKey: sender.privateKey,
			senderPublicRaw: sender.publicKeyRaw,
			senderKeyId,
			recipientPublicRaw: run.publicKeyRaw,
			recipientKeyId,
			itemKey,
			itemUid: uid,
			keyEpoch: 1,
			approvalDigest: digest,
		});
		const open = (overrides: Partial<Parameters<typeof openRunItemKey>[0]> = {}) =>
			openRunItemKey({
				privateKey: run.privateKey,
				ownPublicRaw: run.publicKeyRaw,
				ownKeyId: recipientKeyId,
				senderPublicRaw: sender.publicKeyRaw,
				senderKeyId,
				wrap,
				itemUid: uid,
				keyEpoch: 1,
				approvalDigest: digest,
				...overrides,
			});
		expect(await open()).toEqual(itemKey);
		expect(await fails(open({ approvalDigest: "b".repeat(43) }))).toBe(true);
		expect(await fails(open({ keyEpoch: 2 }))).toBe(true);
		expect(await fails(open({ senderPublicRaw: other.publicKeyRaw }))).toBe(true);
		expect(await fails(open({ itemUid: generateItemUid() }))).toBe(true);
		expect(
			await fails(
				openSealedItemKey({
					privateKey: run.privateKey,
					ownPublicRaw: run.publicKeyRaw,
					ownKeyId: recipientKeyId,
					senderPublicRaw: sender.publicKeyRaw,
					senderKeyId,
					wrap,
					itemUid: uid,
					keyEpoch: 1,
				}),
			),
		).toBe(true);
	});
});
