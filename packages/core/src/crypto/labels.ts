import { CoreError } from "./errors.ts";
import { utf8Encode } from "./encoding.ts";

const PREFIX = "wolfden-vault/v1/";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type HkdfLabel = "auth" | "kek" | "seal" | "recovery-proof" | "recovery-wrap" | "passkey-wrap" | "seal-auth" | "machine-wrap";

export function hkdfInfo(label: HkdfLabel): Uint8Array {
	return utf8Encode(`${PREFIX}${label}`);
}

const invalidContext = () => new CoreError("INVALID_REQUEST_BODY", 400);

/** Sin "/" ni "." en los ids la concatenación es inyectiva: dos tuplas distintas nunca dan el mismo AAD */
function id(value: string): string {
	if (typeof value !== "string" || !ID_PATTERN.test(value)) throw invalidContext();
	return value;
}

function approvalDigest(value: string): string {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw invalidContext();
	return value;
}

function counter(value: number): number {
	if (!Number.isSafeInteger(value) || value < 0) throw invalidContext();
	return value;
}

/** AAD atado a identificadores: el server no puede intercambiar ciphertexts entre items, usuarios o épocas */
export const aad = {
	masterWrap: (vaultId: string) => utf8Encode(`${PREFIX}vault-key/master/${id(vaultId)}`),
	recoveryWrap: (vaultId: string) => utf8Encode(`${PREFIX}vault-key/recovery/${id(vaultId)}`),
	passkeyWrap: (vaultId: string, passkeyUid: string) => utf8Encode(`${PREFIX}vault-key/passkey/${id(vaultId)}/${id(passkeyUid)}`),
	rescueWrap: (vaultId: string) => utf8Encode(`${PREFIX}vault-key/rescue/${id(vaultId)}`),
	/** sobre de la privada de una máquina, atado a su uid y a su pública */
	machinePrivateKey: (machineUid: string, publicKeyId: string) => utf8Encode(`${PREFIX}machine-private-key/${id(machineUid)}/${id(publicKeyId)}`),
	privateKey: (vaultId: string) => utf8Encode(`${PREFIX}user-private-key/${id(vaultId)}`),
	itemSecret: (itemUid: string, secretVersion: number) => utf8Encode(`${PREFIX}item-secret/${id(itemUid)}/${counter(secretVersion)}`),
	itemKeyVault: (itemUid: string, keyEpoch: number, vaultId: string) => utf8Encode(`${PREFIX}item-key/${id(itemUid)}/${counter(keyEpoch)}/vault/${id(vaultId)}`),
	itemKeySealed: (itemUid: string, keyEpoch: number, recipientKeyId: string, senderKeyId: string) =>
		utf8Encode(`${PREFIX}item-key/${id(itemUid)}/${counter(keyEpoch)}/sealed/${id(recipientKeyId)}/from/${id(senderKeyId)}`),
	/** copia de la llave de un item para una corrida, atada al digest de lo que el dueño aprobó */
	itemKeyRun: (itemUid: string, keyEpoch: number, recipientKeyId: string, senderKeyId: string, digest: string) =>
		utf8Encode(`${PREFIX}item-key/${id(itemUid)}/${counter(keyEpoch)}/run/${id(recipientKeyId)}/from/${id(senderKeyId)}/approval/${approvalDigest(digest)}`),
	trustedKey: (peerUid: string, publicKeyId: string, vaultId: string) => utf8Encode(`${PREFIX}trusted-key/${id(peerUid)}/${id(publicKeyId)}/${id(vaultId)}`),
	pinnedKey: (peerUid: string, publicKeyId: string, vaultId: string) => utf8Encode(`${PREFIX}pinned-key/${id(peerUid)}/${id(publicKeyId)}/${id(vaultId)}`),
};
