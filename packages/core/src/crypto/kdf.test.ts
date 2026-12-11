import { describe, expect, test } from "bun:test";
import { argon2id } from "@noble/hashes/argon2.js";
import { Exception } from "@/services/exception";
import { argon2idRaw } from "./argon2";
import { aad } from "./labels";
import { openSymmetric, sealSymmetric } from "./envelope";
import { toBase64Url, utf8Encode } from "./encoding";
import { DEFAULT_KDF_PARAMS, KDF_CEILING, KDF_FLOOR, assertKdfFloor, createKdfParams, deriveMasterKey, isKdfAboveFloor, splitMasterKey } from "./kdf";
import { throws } from "./vault-crypto.test-utils";
import type { KdfParams } from "./types";

const LOW = { m: 1024, t: 1, p: 1 };
const SALT = new Uint8Array(16).map((_, i) => i + 1);
const lowParams = (salt = SALT): KdfParams => ({ alg: "argon2id", v: 19, ...LOW, salt: toBase64Url(salt) });

describe("Argon2id known-answer", () => {
	test("hash-wasm coincide byte a byte con @noble/hashes", async () => {
		const password = utf8Encode("correct horse battery staple");
		const ours = await argon2idRaw({ password, salt: SALT, ...LOW });
		const reference = argon2id(password, SALT, { ...LOW, dkLen: 32 });
		expect(ours.length).toBe(32);
		expect(Array.from(ours)).toEqual(Array.from(reference));
	});

	test("deriveMasterKey normaliza NFKC", async () => {
		const a = await deriveMasterKey("contraseña ﬁ", lowParams());
		const b = await deriveMasterKey("contraseña fi", lowParams());
		expect(Array.from(a)).toEqual(Array.from(b));
	});

	test("createKdfParams usa los defaults y un salt aleatorio", () => {
		const a = createKdfParams();
		const b = createKdfParams();
		expect([a.alg, a.v, a.m, a.t, a.p]).toEqual(["argon2id", 19, 65536, 3, 1]);
		expect([DEFAULT_KDF_PARAMS.m, DEFAULT_KDF_PARAMS.t, DEFAULT_KDF_PARAMS.p]).toEqual([65536, 3, 1]);
		expect(a.salt).toMatch(/^[A-Za-z0-9_-]{22}$/);
		expect(a.salt).not.toBe(b.salt);
		expect(KDF_CEILING).toEqual({ m: 1048576, t: 10, p: 4 });
	});

	test("piso de parámetros", () => {
		expect(KDF_FLOOR).toEqual({ m: 19456, t: 2 });
		expect(isKdfAboveFloor({ ...lowParams() })).toBe(false);
		expect(isKdfAboveFloor(createKdfParams())).toBe(true);
		let thrown: unknown;
		try {
			assertKdfFloor(lowParams());
		} catch (error) {
			thrown = error;
		}
		expect(Exception.isException(thrown)).toBe(true);
		expect((thrown as Exception).details?.message).toBe("vaultCrypto.errors.kdfTooWeak");
		expect(throws(() => assertKdfFloor(createKdfParams()))).toBe(false);
	});
});

describe("split auth/kek", () => {
	test("authKey determinístico, base64url de 43 chars, dependiente del salt", async () => {
		const master = await deriveMasterKey("pw", lowParams());
		const a = await splitMasterKey(master);
		const b = await splitMasterKey(master);
		expect(a.authKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(a.authKey).toBe(b.authKey);
		const other = await splitMasterKey(await deriveMasterKey("pw", lowParams(new Uint8Array(16).fill(9))));
		expect(other.authKey).not.toBe(a.authKey);
		expect(a.authKey).not.toBe(toBase64Url(master));
	});

	test("kek no extraíble y re-derivable", async () => {
		const { kek } = await splitMasterKey(await deriveMasterKey("pw", lowParams()));
		expect(kek.extractable).toBe(false);
		expect([...kek.usages].sort()).toEqual(["decrypt", "encrypt"]);
		const context = aad.masterWrap("vault1");
		const sealed = await sealSymmetric(kek, utf8Encode("secreto"), context);
		const again = (await splitMasterKey(await deriveMasterKey("pw", lowParams()))).kek;
		expect(new TextDecoder().decode(await openSymmetric(again, sealed, context))).toBe("secreto");
	});
});
