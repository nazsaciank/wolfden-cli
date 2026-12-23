import { deriveAuthenticatedKey, encodeAuthenticatedEnvelope } from "../internal/authenticated-seal.ts";
import { generateUserKeyPair, importPublicKey } from "../crypto/keypair.ts";
import { sealSymmetric } from "../crypto/envelope.ts";
import { aad } from "../crypto/labels.ts";

/** Sellado AUTENTICADO (v2): sólo quien tiene la privada del remitente puede fabricarlo */
export async function sealAuthenticated(senderPrivateKey: CryptoKey, senderRaw: Uint8Array, recipientRaw: Uint8Array, plaintext: Uint8Array, context: Uint8Array): Promise<string> {
	const recipient = await importPublicKey(recipientRaw);
	const eph = await generateUserKeyPair();
	const key = await deriveAuthenticatedKey({ privateKey: eph.privateKey, peer: recipient }, { privateKey: senderPrivateKey, peer: recipient }, eph.publicKeyRaw, recipientRaw, senderRaw);
	return encodeAuthenticatedEnvelope(eph.publicKeyRaw, await sealSymmetric(key, plaintext, context));
}

export async function sealItemKey(input: {
	senderPrivateKey: CryptoKey;
	senderPublicRaw: Uint8Array;
	senderKeyId: string;
	recipientPublicRaw: Uint8Array;
	recipientKeyId: string;
	itemKey: Uint8Array;
	itemUid: string;
	keyEpoch: number;
}): Promise<string> {
	const context = aad.itemKeySealed(input.itemUid, input.keyEpoch, input.recipientKeyId, input.senderKeyId);
	return sealAuthenticated(input.senderPrivateKey, input.senderPublicRaw, input.recipientPublicRaw, input.itemKey, context);
}

export async function sealRunItemKey(input: {
	senderPrivateKey: CryptoKey;
	senderPublicRaw: Uint8Array;
	senderKeyId: string;
	recipientPublicRaw: Uint8Array;
	recipientKeyId: string;
	itemKey: Uint8Array;
	itemUid: string;
	keyEpoch: number;
	approvalDigest: string;
}): Promise<string> {
	const context = aad.itemKeyRun(input.itemUid, input.keyEpoch, input.recipientKeyId, input.senderKeyId, input.approvalDigest);
	return sealAuthenticated(input.senderPrivateKey, input.senderPublicRaw, input.recipientPublicRaw, input.itemKey, context);
}
