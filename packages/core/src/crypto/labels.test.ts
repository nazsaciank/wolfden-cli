import { describe, expect, test } from "bun:test";
import { utf8Decode } from "./encoding.ts";
import { aad, hkdfInfo } from "./labels.ts";
import { throws } from "./vault-crypto.test-utils.ts";

describe("AAD inyectivo", () => {
	test("los casos válidos conservan los bytes históricos", () => {
		expect(utf8Decode(aad.masterWrap("v1d"))).toBe("wolfden-vault/v1/vault-key/master/v1d");
		expect(utf8Decode(aad.passkeyWrap("v", "p"))).toBe("wolfden-vault/v1/vault-key/passkey/v/p");
		expect(utf8Decode(aad.itemSecret("it_1-x", 3))).toBe("wolfden-vault/v1/item-secret/it_1-x/3");
		expect(utf8Decode(aad.itemKeyVault("i", 0, "v"))).toBe("wolfden-vault/v1/item-key/i/0/vault/v");
		expect(utf8Decode(aad.itemKeySealed("i", 2, "k", "s"))).toBe("wolfden-vault/v1/item-key/i/2/sealed/k/from/s");
		expect(utf8Decode(aad.trustedKey("p", "k", "v"))).toBe("wolfden-vault/v1/trusted-key/p/k/v");
		expect(utf8Decode(aad.pinnedKey("p", "k", "v"))).toBe("wolfden-vault/v1/pinned-key/p/k/v");
	});

	test("un identificador con '/', vacío, con punto o demasiado largo lanza", () => {
		expect(throws(() => aad.itemKeyVault("a/b", 1, "v"))).toBe(true);
		expect(throws(() => aad.itemKeyVault("a", 1, "v/x"))).toBe(true);
		expect(throws(() => aad.masterWrap(""))).toBe(true);
		expect(throws(() => aad.privateKey("a.b"))).toBe(true);
		expect(throws(() => aad.rescueWrap("a".repeat(129)))).toBe(true);
		expect(throws(() => aad.passkeyWrap("v", "p/q"))).toBe(true);
		expect(throws(() => aad.itemKeySealed("i", 1, "k/z", "s"))).toBe(true);
		expect(throws(() => aad.itemKeySealed("i", 1, "k", "s/z"))).toBe(true);
		expect(throws(() => aad.trustedKey("p/q", "k", "v"))).toBe(true);
		expect(throws(() => aad.trustedKey("p", "k.z", "v"))).toBe(true);
		expect(throws(() => aad.trustedKey("p", "k", ""))).toBe(true);
	});

	test("un epoch o versión no entero, negativo o NaN lanza", () => {
		for (const bad of [1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
			expect(throws(() => aad.itemKeyVault("i", bad, "v"))).toBe(true);
			expect(throws(() => aad.itemKeySealed("i", bad, "k", "s"))).toBe(true);
			expect(throws(() => aad.itemSecret("i", bad))).toBe(true);
		}
	});
});

describe("máquina", () => {
	test("hkdfInfo(machine-wrap) es distinto de los otros labels", () => {
		const machine = utf8Decode(hkdfInfo("machine-wrap"));
		for (const other of ["auth", "kek", "seal", "recovery-proof", "recovery-wrap", "passkey-wrap", "seal-auth"] as const) {
			expect(utf8Decode(hkdfInfo(other))).not.toBe(machine);
		}
	});

	test("aad.machinePrivateKey es inyectivo y distinto de privateKey", () => {
		const uid = "abcdefghijkl";
		const key = "k".repeat(22);
		const base = utf8Decode(aad.machinePrivateKey(uid, key));
		expect(base).toBe(`wolfden-vault/v1/machine-private-key/${uid}/${key}`);
		expect(base).not.toBe(utf8Decode(aad.privateKey(uid)));
		expect(base).not.toBe(utf8Decode(aad.machinePrivateKey("otro-uid-1234", key)));
		expect(base).not.toBe(utf8Decode(aad.machinePrivateKey(uid, "z".repeat(22))));
	});

	test("un uid o publicKeyId con '/' o '.' lanza", () => {
		expect(throws(() => aad.machinePrivateKey("a/b", "k"))).toBe(true);
		expect(throws(() => aad.machinePrivateKey("a", "k.z"))).toBe(true);
	});

	test("un contexto inválido lanza CoreError INVALID_REQUEST_BODY 400", () => {
		let thrown: unknown;
		try {
			aad.machinePrivateKey("a/b", "k");
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toMatchObject({ name: "CoreError", code: "INVALID_REQUEST_BODY", status: 400 });
	});
});

describe("copia de corrida", () => {
	const digest = "d".repeat(43);

	test("itemKeyRun es distinto de itemKeySealed y rechaza un digest mal formado", () => {
		expect(utf8Decode(aad.itemKeyRun("i", 2, "k", "s", digest))).toBe(`wolfden-vault/v1/item-key/i/2/run/k/from/s/approval/${digest}`);
		expect(utf8Decode(aad.itemKeyRun("i", 2, "k", "s", digest))).not.toBe(utf8Decode(aad.itemKeySealed("i", 2, "k", "s")));
		for (const bad of ["", "d".repeat(42), "d".repeat(44), `${"d".repeat(42)}.`, `${"d".repeat(42)}/`]) expect(throws(() => aad.itemKeyRun("i", 2, "k", "s", bad))).toBe(true);
		expect(throws(() => aad.itemKeyRun("i/x", 2, "k", "s", digest))).toBe(true);
	});
});
