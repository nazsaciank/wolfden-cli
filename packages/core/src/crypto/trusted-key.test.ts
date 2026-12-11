import { describe, expect, test } from "bun:test";
import { wrapItemKeyForVault } from "./item-secret.ts";
import { sealTrustToken, verifyTrustToken } from "./trusted-key.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { generateVaultId, generateVaultKey, importVaultKey } from "./vault-key.ts";

const PEER_UID = "peer-uid-0001";
const PUBLIC_KEY_ID = "K".repeat(22);

async function setup() {
	const vaultKey = await importVaultKey(generateVaultKey());
	const vaultId = generateVaultId();
	const context = { vaultKey, peerUid: PEER_UID, publicKeyId: PUBLIC_KEY_ID, vaultId };
	return { context, token: await sealTrustToken(context) };
}

describe("token de confianza", () => {
	test("round-trip: el token verifica con los mismos datos", async () => {
		const { context, token } = await setup();
		expect(await verifyTrustToken({ ...context, token })).toBe(true);
	});

	test("un fijado no sirve como aprobación ni al revés", async () => {
		const { context, token } = await setup();
		const pin = await sealTrustToken({ ...context, kind: "pinned" });
		expect(await verifyTrustToken({ ...context, kind: "pinned", token: pin })).toBe(true);
		expect(await verifyTrustToken({ ...context, token: pin })).toBe(false);
		expect(await verifyTrustToken({ ...context, kind: "pinned", token })).toBe(false);
	});

	test("cambiar peerUid invalida el token", async () => {
		const { context, token } = await setup();
		expect(await verifyTrustToken({ ...context, peerUid: "otro-uid-0001", token })).toBe(false);
	});

	test("cambiar publicKeyId invalida el token", async () => {
		const { context, token } = await setup();
		expect(await verifyTrustToken({ ...context, publicKeyId: "J".repeat(22), token })).toBe(false);
	});

	test("cambiar vaultId invalida el token", async () => {
		const { context, token } = await setup();
		expect(await verifyTrustToken({ ...context, vaultId: generateVaultId(), token })).toBe(false);
	});

	test("otra llave de vault no verifica: sin la llave no se puede fabricar", async () => {
		const { context, token } = await setup();
		const otherKey = await importVaultKey(generateVaultKey());
		expect(await verifyTrustToken({ ...context, vaultKey: otherKey, token })).toBe(false);
		const forged = await sealTrustToken({ ...context, vaultKey: otherKey });
		expect(await verifyTrustToken({ ...context, token: forged })).toBe(false);
	});

	test("un token basura da false sin tirar", async () => {
		const { context } = await setup();
		for (const token of ["", "basura", `v1.${"A".repeat(16)}.${"B".repeat(30)}`, "v2.x.y.z"]) {
			expect(await verifyTrustToken({ ...context, token })).toBe(false);
		}
	});

	test("un id inválido en el contexto da false sin tirar al verificar", async () => {
		const { context, token } = await setup();
		for (const peerUid of ["", "con/barra", "con.punto"]) {
			expect(await verifyTrustToken({ ...context, peerUid, token })).toBe(false);
		}
	});

	test("sellar con un id inválido falla: nunca produce un token para un contexto ambiguo", async () => {
		const { context } = await setup();
		expect(await fails(sealTrustToken({ ...context, peerUid: "" }))).toBe(true);
	});

	test("otro envelope de la misma llave de vault no pasa por token", async () => {
		const { context } = await setup();
		const wrap = await wrapItemKeyForVault(context.vaultKey, new Uint8Array(32), "item-uid-0001", 1, context.vaultId);
		expect(await verifyTrustToken({ ...context, token: wrap })).toBe(false);
	});
});
