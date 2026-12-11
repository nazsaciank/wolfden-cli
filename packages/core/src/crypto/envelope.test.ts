import { describe, expect, test } from "bun:test";
import { fromBase64Url, randomBytes, toBase64Url, utf8Encode } from "./encoding.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { ENVELOPE_PATTERN,importAesKey, openSymmetric, sealSymmetric } from "./envelope.ts";

const aad = utf8Encode("aad-1");

describe("envoltura simétrica", () => {
	test("round-trip con plaintext vacío, corto y de 40 KB", async () => {
		const key = await importAesKey(randomBytes(32));
		for (const size of [0, 17, 40_000]) {
			const plaintext = randomBytes(size);
			const envelope = await sealSymmetric(key, plaintext, aad);
			expect(envelope.startsWith("v1.")).toBe(true);
			expect(envelope).toMatch(ENVELOPE_PATTERN);
			expect(await openSymmetric(key, envelope, aad)).toEqual(plaintext);
		}
	});

	test("AAD distinto o key distinta falla", async () => {
		const key = await importAesKey(randomBytes(32));
		const other = await importAesKey(randomBytes(32));
		const envelope = await sealSymmetric(key, utf8Encode("x"), aad);
		expect(await fails(openSymmetric(key, envelope, utf8Encode("aad-2")))).toBe(true);
		expect(await fails(openSymmetric(other, envelope, aad))).toBe(true);
	});

	test("un bit cambiado en IV o ciphertext falla", async () => {
		const key = await importAesKey(randomBytes(32));
		const envelope = await sealSymmetric(key, utf8Encode("secreto"), aad);
		const [v, iv, ct] = envelope.split(".");
		const flip = (b64: string) => {
			const bytes = fromBase64Url(b64);
			bytes[0] ^= 1;
			return toBase64Url(bytes);
		};
		expect(await fails(openSymmetric(key, `${v}.${flip(iv)}.${ct}`, aad))).toBe(true);
		expect(await fails(openSymmetric(key, `${v}.${iv}.${flip(ct)}`, aad))).toBe(true);
		expect(await fails(openSymmetric(key, "basura", aad))).toBe(true);
	});

	test("dos sellados del mismo plaintext difieren (IV aleatorio)", async () => {
		const key = await importAesKey(randomBytes(32));
		const a = await sealSymmetric(key, utf8Encode("x"), aad);
		const b = await sealSymmetric(key, utf8Encode("x"), aad);
		expect(a).not.toBe(b);
	});

	test("el error es VAULT_DECRYPT_ERROR sin material", async () => {
		const key = await importAesKey(randomBytes(32));
		const envelope = await sealSymmetric(key, utf8Encode("x"), aad);
		try {
			await openSymmetric(key, envelope, utf8Encode("otro"));
			throw new Error("no debió abrir");
		} catch (error) {
			expect((error as { code?: string }).code).toBe("VAULT_DECRYPT_ERROR");
		}
	});
});
