import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { fingerprint } from "@wolfden-vault/core/crypto/keypair";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { openSession, type SessionDeps } from "../session.ts";

export type WhoamiDeps = SessionDeps & { out?: (line: string) => void };

export async function runWhoami(_args: string[], deps: WhoamiDeps = {}): Promise<void> {
	const out = deps.out ?? ((line: string) => console.log(line));
	const { me, identity, server } = await openSession(deps);
	const expires = Date.parse(me.machine.expiresAt);
	out(`Servidor: ${sanitizeTerminalText(server, 200)}`);
	out(`Máquina: ${sanitizeTerminalText(me.machine.name, 80)} (${sanitizeTerminalText(me.machine.kind, 16)})`);
	out(`Dueño: ${sanitizeTerminalText(me.owner.name, 80)}`);
	out(`Vence: ${Number.isNaN(expires) ? sanitizeTerminalText(me.machine.expiresAt, 40) : new Date(expires).toISOString().slice(0, 10)}`);
	out(`Huella de la máquina: ${await fingerprint(identity.publicKeyRaw)}`);
	out(`Huella del dueño: ${await fingerprint(fromBase64Url(me.owner.publicKey))}`);
}
