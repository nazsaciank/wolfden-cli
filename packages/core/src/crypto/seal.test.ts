import { describe, expect, test } from "bun:test";
import { fromBase64Url, toBase64Url, utf8Decode, utf8Encode } from "./encoding";
import { generateUserKeyPair } from "./keypair";
import { fails } from "./vault-crypto.test-utils";
import { openAuthenticated, openSealed, SEALED_AUTH_PATTERN, SEALED_PATTERN, sealAuthenticated, sealToPublicKey } from "./seal";

const aad = utf8Encode("item-key/x");

describe("sellado a clave pública", () => {
	test("round-trip y formato", async () => {
		const { publicKeyRaw, privateKey } = await generateUserKeyPair();
		const sealed = await sealToPublicKey(publicKeyRaw, utf8Encode("clave de item"), aad);
		expect(sealed).toMatch(SEALED_PATTERN);
		expect(utf8Decode(await openSealed(privateKey, publicKeyRaw, sealed, aad))).toBe("clave de item");
	});

	test("otra privada, AAD distinto o efímero alterado lanzan", async () => {
		const a = await generateUserKeyPair();
		const b = await generateUserKeyPair();
		const sealed = await sealToPublicKey(a.publicKeyRaw, utf8Encode("x"), aad);
		expect(await fails(openSealed(b.privateKey, a.publicKeyRaw, sealed, aad))).toBe(true);
		expect(await fails(openSealed(a.privateKey, a.publicKeyRaw, sealed, utf8Encode("otro")))).toBe(true);
		const [v, eph, iv, ct] = sealed.split(".");
		const bytes = fromBase64Url(eph);
		bytes[10] ^= 1;
		expect(await fails(openSealed(a.privateKey, a.publicKeyRaw, `${v}.${toBase64Url(bytes)}.${iv}.${ct}`, aad))).toBe(true);
		expect(await fails(openSealed(a.privateKey, a.publicKeyRaw, "basura", aad))).toBe(true);
	});

	test("dos sellados difieren", async () => {
		const { publicKeyRaw } = await generateUserKeyPair();
		expect(await sealToPublicKey(publicKeyRaw, utf8Encode("x"), aad)).not.toBe(await sealToPublicKey(publicKeyRaw, utf8Encode("x"), aad));
	});
});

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
