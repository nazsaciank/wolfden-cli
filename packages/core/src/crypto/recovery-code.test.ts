import { describe, expect, test } from "bun:test";
import { deriveRecoveryMaterial, generateRecoveryCode, generateRecoverySet, normalizeRecoveryCode, openRecoveryWrap } from "./recovery-code.ts";
import { fails } from "./vault-crypto.test-utils.ts";
import { generateVaultId, generateVaultKey } from "./vault-key.ts";

describe("códigos de recuperación", () => {
	test("formato del código", () => {
		expect(generateRecoveryCode()).toMatch(/^([A-HJ-NP-Z2-9]{5}-){3}[A-HJ-NP-Z2-9]{5}$/);
	});

	test("normalize acepta minúsculas, espacios y guiones; rechaza largo legacy y símbolos fuera del alfabeto", () => {
		expect(normalizeRecoveryCode("abcde-fghjk mnpqr-stuvw")).toBe("ABCDEFGHJKMNPQRSTUVW");
		expect(normalizeRecoveryCode("ABCDE-FGHJK")).toBeNull();
		expect(normalizeRecoveryCode("0BCDE-FGHJK-MNPQR-STUVW")).toBeNull();
		expect(normalizeRecoveryCode("OBCDE-FGHJK-MNPQR-STUVW")).toBeNull();
		expect(normalizeRecoveryCode("1BCDE-FGHJK-MNPQR-STUVW")).toBeNull();
		expect(normalizeRecoveryCode("IBCDE-FGHJK-MNPQR-STUVW")).toBeNull();
	});

	test("deriveRecoveryMaterial: proof de 43 chars, determinístico, wrapKey no extraíble", async () => {
		const normalized = normalizeRecoveryCode(generateRecoveryCode())!;
		const a = await deriveRecoveryMaterial(normalized);
		const b = await deriveRecoveryMaterial(normalized);
		expect(a.proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(a.proof).toBe(b.proof);
		expect(a.wrapKey.extractable).toBe(false);
		const other = await deriveRecoveryMaterial(normalizeRecoveryCode(generateRecoveryCode())!);
		expect(other.proof).not.toBe(a.proof);
	});

	test("generateRecoverySet: 10 únicos y cada código abre su wrap", async () => {
		const raw = generateVaultKey();
		const vaultId = generateVaultId();
		const { codes, entries } = await generateRecoverySet(raw, vaultId);
		expect(codes.length).toBe(10);
		expect(new Set(codes).size).toBe(10);
		expect(entries.length).toBe(10);
		expect(await openRecoveryWrap(codes[3], entries[3].wrap, vaultId)).toEqual(raw);
		expect(await fails(openRecoveryWrap(codes[4], entries[3].wrap, vaultId))).toBe(true);
		const material = await deriveRecoveryMaterial(normalizeRecoveryCode(codes[3])!);
		expect(entries[3].proof).toBe(material.proof);
	});
});
