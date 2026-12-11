import { Exception } from "@/services/exception";
import { fromBase64Url, randomBytes, toBase64Url } from "@/services/vault-crypto/encoding";
import { ITEM_UID_PATTERN } from "@/services/vault-crypto/item-secret";
import { generateUserKeyPair, publicKeyId } from "@/services/vault-crypto/keypair";
import { unwrapMachinePrivateKey, wrapMachinePrivateKey } from "@/services/vault-crypto/machine-key";
import { generateAccessHalf, hashAccessHalf, parseKeyHalf } from "@/modules/machines/helpers/credential";

export type LinkMaterial = {
	machineUid: string;
	publicKey: string;
	publicKeyId: string;
	access: string;
	authHash: string;
	keySecret: Uint8Array;
	privateKeyEnc: string;
};

export type MachineIdentity = { privateKey: CryptoKey; publicKeyRaw: Uint8Array; publicKeyId: string; ownerKeyId: string };

/** Todo se genera en la máquina salvo el uid, que elige el server en `link/init`: al server viajan sólo la pública, el hash de la mitad de acceso y la privada envuelta */
export async function createLinkMaterial(machineUid: string): Promise<LinkMaterial> {
	if (!ITEM_UID_PATTERN.test(machineUid)) throw new Exception("MACHINE_AUTH_INVALID", 401, { message: "machines.errors.auth_invalid" });
	const { publicKeyRaw, privateKey } = await generateUserKeyPair();
	const keyId = await publicKeyId(publicKeyRaw);
	const access = generateAccessHalf();
	const authHash = await hashAccessHalf(access);
	if (!authHash) throw new Exception("MACHINE_AUTH_INVALID", 401, { message: "machines.errors.auth_invalid" });
	const keySecret = randomBytes(32);
	const privateKeyEnc = await wrapMachinePrivateKey(keySecret, machineUid, keyId, privateKey);
	return { machineUid, publicKey: toBase64Url(publicKeyRaw), publicKeyId: keyId, access, authHash, keySecret, privateKeyEnc };
}

/** El `ownerKeyId` sale de la mitad de llave (el pin de la clave del dueño), nunca de lo que diga el server */
export async function openMachinePrivateKey(input: { keyHalf: string; publicKey: string; publicKeyId: string; privateKeyEnc: string }): Promise<MachineIdentity> {
	const parsed = await parseKeyHalf(input.keyHalf);
	if (!parsed) throw new Exception("MACHINE_AUTH_INVALID", 401, { message: "machines.errors.auth_invalid" });
	try {
		const publicKeyRaw = fromBase64Url(input.publicKey);
		if ((await publicKeyId(publicKeyRaw)) !== input.publicKeyId) throw new Exception("VAULT_DECRYPT_ERROR", 422, { message: "vaultCrypto.errors.decrypt" });
		const privateKey = await unwrapMachinePrivateKey(parsed.secret, parsed.machineUid, input.publicKeyId, input.privateKeyEnc);
		return { privateKey, publicKeyRaw, publicKeyId: input.publicKeyId, ownerKeyId: parsed.ownerKeyId };
	} finally {
		parsed.secret.fill(0);
	}
}
