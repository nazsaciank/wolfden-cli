import { describe, expect, test } from "bun:test";
import { concatBytes, fromBase64Url, normalizePassword, randomBytes, toBase64Url, utf8Decode, utf8Encode } from "./encoding.ts";

describe("codificación base64url", () => {
	for (const length of [0, 1, 31, 32, 65]) {
		test(`round-trip de ${length} bytes`, () => {
			const bytes = randomBytes(length);
			const encoded = toBase64Url(bytes);
			expect(encoded).not.toMatch(/[=+/]/);
			expect(fromBase64Url(encoded)).toEqual(bytes);
		});
	}

	test("un string fuera del alfabeto lanza CoreError", () => {
		for (const bad of ["abc+/=", "a b"]) {
			let thrown: unknown = null;
			try {
				fromBase64Url(bad);
			} catch (error) {
				thrown = error;
			}
			expect(thrown instanceof Error).toBe(true);
		}
	});

	test("65 bytes dan 87 caracteres", () => {
		expect(toBase64Url(new Uint8Array(65)).length).toBe(87);
	});

	test("utf8 y concatBytes", () => {
		expect(utf8Decode(utf8Encode("áñ✓"))).toBe("áñ✓");
		expect(concatBytes(new Uint8Array([1]), new Uint8Array([2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
	});

	test("normalizePassword aplica NFKC", () => {
		expect(normalizePassword("ﬁ")).toEqual(normalizePassword("fi"));
	});
});
