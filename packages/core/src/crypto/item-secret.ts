import { randomBytes, utf8Decode, utf8Encode } from "./encoding";
import { importAesKey, openSymmetric, sealSymmetric } from "./envelope";
import { aad } from "./labels";
import { openAuthenticated, sealAuthenticated } from "./seal";

/** Mismo largo (NANOID_SIZE = 12) y alfabeto que los uid generados por nanoid en el server */
export const ITEM_UID_PATTERN = /^[A-Za-z0-9_-]{12}$/;

const ITEM_UID_LENGTH = 12;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

export function generateItemUid(): string {
	const bytes = randomBytes(ITEM_UID_LENGTH);
	let uid = "";
	for (const byte of bytes) uid += ALPHABET[byte & 63];
	return uid;
}

export function generateItemKey(): Uint8Array {
	return randomBytes(32);
}

export async function encryptSecret(itemKey: Uint8Array, secret: string, itemUid: string, secretVersion: number): Promise<string> {
	return sealSymmetric(await importAesKey(itemKey), utf8Encode(secret), aad.itemSecret(itemUid, secretVersion));
}

export async function decryptSecret(itemKey: Uint8Array, ciphertext: string, itemUid: string, secretVersion: number): Promise<string> {
	return utf8Decode(await openSymmetric(await importAesKey(itemKey), ciphertext, aad.itemSecret(itemUid, secretVersion)));
}

export function wrapItemKeyForVault(vaultKey: CryptoKey, itemKey: Uint8Array, itemUid: string, keyEpoch: number, vaultId: string): Promise<string> {
	return sealSymmetric(vaultKey, itemKey, aad.itemKeyVault(itemUid, keyEpoch, vaultId));
}

export function unwrapItemKeyFromVault(vaultKey: CryptoKey, wrap: string, itemUid: string, keyEpoch: number, vaultId: string): Promise<Uint8Array> {
	return openSymmetric(vaultKey, wrap, aad.itemKeyVault(itemUid, keyEpoch, vaultId));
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

export async function openSealedItemKey(input: {
	privateKey: CryptoKey;
	ownPublicRaw: Uint8Array;
	ownKeyId: string;
	senderPublicRaw: Uint8Array;
	senderKeyId: string;
	wrap: string;
	itemUid: string;
	keyEpoch: number;
}): Promise<Uint8Array> {
	const context = aad.itemKeySealed(input.itemUid, input.keyEpoch, input.ownKeyId, input.senderKeyId);
	return openAuthenticated(input.privateKey, input.ownPublicRaw, input.senderPublicRaw, input.wrap, context);
}
