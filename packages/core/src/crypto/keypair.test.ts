import { describe, expect, test } from "bun:test";
import { randomBytes, toBase64Url, utf8Decode, utf8Encode } from "./encoding.ts";
import { importAesKey } from "./envelope.ts";
import { fingerprint, generateUserKeyPair, publicKeyId, unwrapPrivateKey, wrapPrivateKey } from "./keypair.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { openSealed,sealToPublicKey } from "./seal.ts";

describe("par de claves y huella", () => {
	test("la pública raw mide 65 bytes y empieza con 0x04", async () => {
		const { publicKeyRaw } = await generateUserKeyPair();
		expect(publicKeyRaw.length).toBe(65);
		expect(publicKeyRaw[0]).toBe(0x04);
		expect(toBase64Url(publicKeyRaw).length).toBe(87);
	});

	test("wrap/unwrap de la privada: abre un sellado; otro vaultId falla", async () => {
		const vaultKey = await importAesKey(randomBytes(32));
		const { publicKeyRaw, privateKey } = await generateUserKeyPair();
		const envelope = await wrapPrivateKey(vaultKey, privateKey, "vault-1");
		const unwrapped = await unwrapPrivateKey(vaultKey, envelope, "vault-1");
		const aad = utf8Encode("ctx");
		const sealed = await sealToPublicKey(publicKeyRaw, utf8Encode("hola"), aad);
		expect(utf8Decode(await openSealed(unwrapped, publicKeyRaw, sealed, aad))).toBe("hola");
		expect(await fails(unwrapPrivateKey(vaultKey, envelope, "vault-2"))).toBe(true);
		expect(await fails(crypto.subtle.exportKey("pkcs8", unwrapped))).toBe(true);
	});

	test("publicKeyId es de 22 caracteres y determinístico", async () => {
		const { publicKeyRaw } = await generateUserKeyPair();
		const id = await publicKeyId(publicKeyRaw);
		expect(id.length).toBe(22);
		expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(await publicKeyId(publicKeyRaw)).toBe(id);
	});

	test("fingerprint tiene 8 grupos de 4 hex y es estable", async () => {
		const { publicKeyRaw } = await generateUserKeyPair();
		const fp = await fingerprint(publicKeyRaw);
		expect(fp).toMatch(/^([0-9A-F]{4} ){7}[0-9A-F]{4}$/);
		expect(fp.length).toBe(39);
		expect(await fingerprint(publicKeyRaw)).toBe(fp);
	});
});
