import { utf8Decode, utf8Encode } from "./encoding.ts";
import { openSymmetric, sealSymmetric } from "./envelope.ts";
import { aad } from "./labels.ts";

const TRUSTED = "trusted";

/** `approved`: el usuario vio nombre y huella; es lo único que autoriza a sellar. `pinned`: fijado TOFU, sin que nadie la mire; sólo sirve para detectar un cambio al abrir. El AAD los separa: la base no puede convertir uno en otro. */
export type TrustKind = "approved" | "pinned";

type TrustContext = { vaultKey: CryptoKey; peerUid: string; publicKeyId: string; vaultId: string; kind?: TrustKind };

const contextOf = ({ peerUid, publicKeyId, vaultId, kind = "approved" }: TrustContext) => (kind === "pinned" ? aad.pinnedKey : aad.trustedKey)(peerUid, publicKeyId, vaultId);

/** aprobación de la clave de un par. La guarda la base pero sólo la fabrica quien tiene la llave de vault: el AAD la ata a ese par, esa clave y ese vault */
export async function sealTrustToken(context: TrustContext): Promise<string> {
	return sealSymmetric(context.vaultKey, utf8Encode(TRUSTED), contextOf(context));
}

/** Nunca tira: un token ausente de la confianza es `false`, no un error que corte el mantenimiento */
export async function verifyTrustToken({ token, ...context }: TrustContext & { token: string }): Promise<boolean> {
	try {
		const plaintext = await openSymmetric(context.vaultKey, token, contextOf(context));
		return utf8Decode(plaintext) === TRUSTED;
	} catch {
		return false;
	}
}
