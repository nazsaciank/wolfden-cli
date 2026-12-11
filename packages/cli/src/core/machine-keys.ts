import { CoreError } from "@wolfden-vault/core/crypto/errors";
import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { fromBase64Url, randomBytes, toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { ITEM_UID_PATTERN } from "@wolfden-vault/core/crypto/item-secret";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { unwrapMachinePrivateKey, wrapMachinePrivateKey } from "@wolfden-vault/core/crypto/machine-key";
import { generateAccessHalf, hashAccessHalf, parseKeyHalf } from "@wolfden-vault/core/protocol/credential";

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
	if (!ITEM_UID_PATTERN.test(machineUid)) throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	const { publicKeyRaw, privateKey } = await generateUserKeyPair();
	const keyId = await publicKeyId(publicKeyRaw);
	const access = generateAccessHalf();
	const authHash = await hashAccessHalf(access);
	if (!authHash) throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	const keySecret = randomBytes(32);
	const privateKeyEnc = await wrapMachinePrivateKey(keySecret, machineUid, keyId, privateKey);
	return { machineUid, publicKey: toBase64Url(publicKeyRaw), publicKeyId: keyId, access, authHash, keySecret, privateKeyEnc };
}

/** El `ownerKeyId` sale de la mitad de llave (el pin de la clave del dueño), nunca de lo que diga el server */
export async function openMachinePrivateKey(input: { keyHalf: string; publicKey: string; publicKeyId: string; privateKeyEnc: string }): Promise<MachineIdentity> {
	const parsed = await parseKeyHalf(input.keyHalf);
	if (!parsed) throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	try {
		const publicKeyRaw = fromBase64Url(input.publicKey);
		if ((await publicKeyId(publicKeyRaw)) !== input.publicKeyId) throw new CoreError("VAULT_DECRYPT_ERROR", 422);
		const privateKey = await unwrapMachinePrivateKey(parsed.secret, parsed.machineUid, input.publicKeyId, input.privateKeyEnc);
		return { privateKey, publicKeyRaw, publicKeyId: input.publicKeyId, ownerKeyId: parsed.ownerKeyId };
	} finally {
		parsed.secret.fill(0);
	}
}
