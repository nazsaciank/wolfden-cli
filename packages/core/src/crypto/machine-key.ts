import { Exception } from "@/services/exception";
import { utf8Encode } from "./encoding";
import { openSymmetric, sealSymmetric } from "./envelope";
import { importPrivateKey } from "./keypair";
import { aad, hkdfInfo } from "./labels";

const KEY_HALF_LENGTH = 32;

/**
 * la mitad de llave de la credencial abre la privada de la máquina; el server guarda el sobre y nunca la mitad.
 * Sin Argon2: la mitad ya tiene 256 bits de entropía.
 */
async function deriveWrapKey(keyHalf: Uint8Array, machineUid: string): Promise<CryptoKey> {
	if (!(keyHalf instanceof Uint8Array) || keyHalf.length !== KEY_HALF_LENGTH) throw new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });
	const base = await globalThis.crypto.subtle.importKey("raw", keyHalf as BufferSource, "HKDF", false, ["deriveKey"]);
	return globalThis.crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: utf8Encode(machineUid) as BufferSource, info: hkdfInfo("machine-wrap") as BufferSource },
		base,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

export async function wrapMachinePrivateKey(keyHalf: Uint8Array, machineUid: string, publicKeyId: string, privateKey: CryptoKey): Promise<string> {
	const wrapKey = await deriveWrapKey(keyHalf, machineUid);
	const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", privateKey));
	try {
		return await sealSymmetric(wrapKey, pkcs8, aad.machinePrivateKey(machineUid, publicKeyId));
	} finally {
		pkcs8.fill(0);
	}
}

export async function unwrapMachinePrivateKey(keyHalf: Uint8Array, machineUid: string, publicKeyId: string, envelope: string): Promise<CryptoKey> {
	const wrapKey = await deriveWrapKey(keyHalf, machineUid);
	const pkcs8 = await openSymmetric(wrapKey, envelope, aad.machinePrivateKey(machineUid, publicKeyId));
	try {
		return await importPrivateKey(pkcs8, false);
	} finally {
		pkcs8.fill(0);
	}
}
