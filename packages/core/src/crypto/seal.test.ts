import { describe, expect, test } from "bun:test";
import { fromBase64Url, toBase64Url, utf8Decode, utf8Encode } from "./encoding.ts";
import { generateUserKeyPair } from "./keypair.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { openSealed, SEALED_PATTERN, sealToPublicKey } from "./seal.ts";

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
