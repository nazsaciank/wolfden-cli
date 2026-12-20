import { formatCredential, formatKeyHalf } from "@wolfden-vault/core/protocol/credential";
import type { MeResult } from "@wolfden-vault/core/protocol/api";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { CliEnv } from "../env.ts";
import { createLinkMaterial, type LinkMaterial } from "../core/machine-keys.ts";
import type { Keychain } from "../session.ts";

/** Fixtures compartidos por los tests del CLI: una máquina vinculada de verdad (material real) contra un dueño simulado. */
export const TEST_SERVER = "https://vault.example.com";

export function baseEnv(overrides: Partial<CliEnv> = {}): CliEnv {
	return { credential: null, key: null, server: null, githubActions: false, oidcRequestUrl: null, oidcRequestToken: null, noColor: false,
		debug: false,
		sshConnection: false,
		sshTty: false,
		display: false,
		waylandDisplay: false,
		wsl: false,
		browser: null,
		...overrides };
}

export type LinkedFixture = {
	material: LinkMaterial;
	owner: { uid: string; name: string; publicKey: string; publicKeyId: string };
	keyHalf: string;
	credential: string;
	me: MeResult;
};

export async function linkedFixture(ownerKeyIdOverride?: string): Promise<LinkedFixture> {
	const material = await createLinkMaterial("TESTMACHINE1");
	const ownerPair = await generateUserKeyPair();
	const ownerId = await publicKeyId(ownerPair.publicKeyRaw);
	const owner = { uid: "OWNEROWNER01", name: "Dueño", publicKey: toBase64Url(ownerPair.publicKeyRaw), publicKeyId: ownerId };
	const keyHalf = await formatKeyHalf({ machineUid: material.machineUid, ownerKeyId: ownerKeyIdOverride ?? ownerId, secret: material.keySecret.slice() });
	const credential = formatCredential({ v: 1, server: TEST_SERVER, machineUid: material.machineUid, ownerUid: owner.uid, access: material.access, key: keyHalf });
	const me: MeResult = {
		machine: {
			uid: material.machineUid,
			name: "laptop",
			kind: "laptop",
			expiresAt: "2027-01-01T00:00:00.000Z",
			publicKey: material.publicKey,
			publicKeyId: material.publicKeyId,
			scopes: ["read"],
		},
		privateKeyEnc: material.privateKeyEnc,
		owner,
	};
	return { material, owner, keyHalf, credential, me };
}

export function memoryKeychain(initial: Record<string, string> = {}, available = true): Keychain & { store: Map<string, string> } {
	const store = new Map(Object.entries(initial));
	return {
		store,
		async load(host) {
			return available ? { ok: true, value: store.get(host) ?? null } : { ok: false, reason: "unavailable" };
		},
		async save(host, value) {
			if (!available) return { ok: false, reason: "unavailable" };
			store.set(host, value);
			return { ok: true, value: undefined };
		},
		async remove(host) {
			if (!available) return { ok: false, reason: "unavailable" };
			return { ok: true, value: store.delete(host) };
		},
	};
}

export function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function ok(data: unknown): Response {
	return jsonResponse({ ok: true, data });
}

export function fail(code: string, status: number, extra: Record<string, unknown> = {}): Response {
	return jsonResponse({ ok: false, error: { code, message: code, ...extra } }, status);
}

/** Captura el error de una promesa (el shim de bun:test no trae `toThrow`). */
export async function rejection(promise: Promise<unknown>): Promise<Error & { exitCode?: number; code?: string }> {
	try {
		await promise;
	} catch (error) {
		return error as Error & { exitCode?: number; code?: string };
	}
	throw new Error("la promesa no rechazó");
}
