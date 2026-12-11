import { describe, expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "../crypto/encoding.ts";
import { generateUserKeyPair } from "../crypto/keypair.ts";
import { openAuthenticated, openSealed, SEALED_AUTH_PATTERN, sealToPublicKey } from "../crypto/seal.ts";
import { fails } from "../crypto/vault-crypto.test-utils.ts";
import { sealAuthenticated } from "./index.ts";

const aad = utf8Encode("item-key/x");

describe("sellado autenticado", () => {
	test("round-trip, formato v2 y cruce de versiones", async () => {
		const sender = await generateUserKeyPair();
		const rec = await generateUserKeyPair();
		const sealed = await sealAuthenticated(sender.privateKey, sender.publicKeyRaw, rec.publicKeyRaw, utf8Encode("k"), aad);
		expect(sealed).toMatch(SEALED_AUTH_PATTERN);
		expect(utf8Decode(await openAuthenticated(rec.privateKey, rec.publicKeyRaw, sender.publicKeyRaw, sealed, aad))).toBe("k");
		expect(await fails(openSealed(rec.privateKey, rec.publicKeyRaw, sealed, aad))).toBe(true);
		const v1 = await sealToPublicKey(rec.publicKeyRaw, utf8Encode("k"), aad);
		expect(await fails(openAuthenticated(rec.privateKey, rec.publicKeyRaw, sender.publicKeyRaw, v1, aad))).toBe(true);
	});

	test("remitente equivocado, AAD distinto o basura lanzan", async () => {
		const sender = await generateUserKeyPair();
		const other = await generateUserKeyPair();
		const rec = await generateUserKeyPair();
		const sealed = await sealAuthenticated(sender.privateKey, sender.publicKeyRaw, rec.publicKeyRaw, utf8Encode("k"), aad);
		expect(await fails(openAuthenticated(rec.privateKey, rec.publicKeyRaw, other.publicKeyRaw, sealed, aad))).toBe(true);
		expect(await fails(openAuthenticated(rec.privateKey, rec.publicKeyRaw, sender.publicKeyRaw, sealed, utf8Encode("otro")))).toBe(true);
		expect(await fails(openAuthenticated(rec.privateKey, rec.publicKeyRaw, sender.publicKeyRaw, "basura", aad))).toBe(true);
	});
});
