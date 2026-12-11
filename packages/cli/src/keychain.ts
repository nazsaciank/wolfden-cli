/** Única puerta a `Bun.secrets`. Nunca cae a un archivo: sin llavero queda `WOLFDEN_CREDENTIAL`. */
const SERVICE = "wolfden";

export type KeychainResult<T> = { ok: true; value: T } | { ok: false; reason: "unavailable" };

const nameFor = (serverHost: string) => `credential:${serverHost}`;

async function guard<T>(work: () => Promise<T>): Promise<KeychainResult<T>> {
	try {
		return { ok: true, value: await work() };
	} catch {
		return { ok: false, reason: "unavailable" };
	}
}

export function saveCredential(serverHost: string, value: string): Promise<KeychainResult<void>> {
	return guard(() => Bun.secrets.set({ service: SERVICE, name: nameFor(serverHost), value }));
}

export function loadCredential(serverHost: string): Promise<KeychainResult<string | null>> {
	return guard(() => Bun.secrets.get({ service: SERVICE, name: nameFor(serverHost) }));
}

export function deleteCredential(serverHost: string): Promise<KeychainResult<boolean>> {
	return guard(() => Bun.secrets.delete({ service: SERVICE, name: nameFor(serverHost) }));
}
