import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { generateRunSecret, hashRunSecret } from "@wolfden-vault/core/protocol/runs";
import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";

export type RunKey = {
	privateKey: CryptoKey;
	publicKeyRaw: Uint8Array;
	publicKey: string;
	runKeyId: string;
	secret: string;
	authHash: string;
};

/**
 * Par P-256 y secreto sólo para esta corrida. La privada vive únicamente en la memoria del proceso (nunca se exporta ni se guarda) y al server van la pública,
 * su id y el hash del secreto.
 */
export async function createRunKey(): Promise<RunKey> {
	const { publicKeyRaw, privateKey } = await generateUserKeyPair();
	const runKeyId = await publicKeyId(publicKeyRaw);
	const secret = generateRunSecret();
	const authHash = await hashRunSecret(secret);
	if (!authHash) throw new CliError(MESSAGES.credentialInvalid, EXIT.credential);
	return { privateKey, publicKeyRaw, publicKey: toBase64Url(publicKeyRaw), runKeyId, secret, authHash };
}
