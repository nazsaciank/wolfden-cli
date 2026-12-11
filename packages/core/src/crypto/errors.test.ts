import { describe, expect, test } from "bun:test";

import { CORE_ERROR_CODES, CoreError, isCoreError } from "./errors.ts";

describe("CoreError", () => {
	test("lleva name, code y status", () => {
		const error = new CoreError("VAULT_DECRYPT_ERROR", 422);
		expect(error.name).toBe("CoreError");
		expect(error.code).toBe("VAULT_DECRYPT_ERROR");
		expect(error.status).toBe(422);
		expect(error).toBeInstanceOf(Error);
	});

	test("isCoreError reconoce la instancia y un objeto con name y code", () => {
		expect(isCoreError(new CoreError("KDF_TOO_WEAK", 422))).toBe(true);
		expect(isCoreError({ name: "CoreError", code: "KDF_TOO_WEAK", status: 422 })).toBe(true);
	});

	test("isCoreError rechaza un Error común y valores ajenos", () => {
		expect(isCoreError(new Error("x"))).toBe(false);
		expect(isCoreError({ name: "CoreError", code: "OTRO" })).toBe(false);
		expect(isCoreError(null)).toBe(false);
		expect(isCoreError("CoreError")).toBe(false);
	});

	test("CORE_ERROR_CODES lista los tres códigos", () => {
		expect([...CORE_ERROR_CODES]).toEqual(["VAULT_DECRYPT_ERROR", "INVALID_REQUEST_BODY", "KDF_TOO_WEAK"]);
	});
});
