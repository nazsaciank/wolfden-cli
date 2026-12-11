import { CoreError } from "@wolfden-vault/core/crypto/errors";
import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { decryptSecret, openSealedItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { RevealedItem } from "@wolfden-vault/core/protocol/api";
import type { MachineIdentity } from "./machine-keys.ts";

function senderChanged(): CoreError {
	return new CoreError("VAULT_DECRYPT_ERROR", 422);
}

/**
 * El pin sale de la credencial, nunca del server: un owner nuevo exige volver a vincular.
 * `expectedUid` es el uid que pidió el CLI, nunca el de la respuesta: así un server no puede entregar el item B como si fuera A.
 */
export async function openRevealedItem(identity: MachineIdentity, expectedUid: string, item: RevealedItem): Promise<string> {
	if (item.itemUid !== expectedUid) throw senderChanged();
	const { copy } = item;
	if (copy.recipientKeyId !== identity.publicKeyId) throw senderChanged();
	let senderPublicRaw: Uint8Array;
	try {
		senderPublicRaw = fromBase64Url(copy.senderPublicKey);
		if ((await publicKeyId(senderPublicRaw)) !== copy.senderKeyId) throw senderChanged();
	} catch {
		throw senderChanged();
	}
	if (copy.senderKeyId !== identity.ownerKeyId) throw senderChanged();

	let itemKey: Uint8Array | null = null;
	try {
		itemKey = await openSealedItemKey({
			privateKey: identity.privateKey,
			ownPublicRaw: identity.publicKeyRaw,
			ownKeyId: identity.publicKeyId,
			senderPublicRaw,
			senderKeyId: copy.senderKeyId,
			wrap: copy.wrap,
			itemUid: expectedUid,
			keyEpoch: item.keyEpoch,
		});
		return await decryptSecret(itemKey, item.ciphertext, expectedUid, item.secretVersion);
	} finally {
		itemKey?.fill(0);
	}
}
