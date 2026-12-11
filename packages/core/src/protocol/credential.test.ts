import { describe, expect, test } from "bun:test";

import {
	formatCredential,
	formatKeyHalf,
	generateAccessHalf,
	generateLinkCode,
	hashAccessHalf,
	hashLinkCode,
	normalizeLinkCode,
	parseAccessHalf,
	parseCredential,
	parseKeyHalf,
} from "./credential.ts";

const UID = "abcdefghijkl";
const KEY_ID = "A".repeat(22);

describe("mitad de acceso", () => {
	test("formato, largo y hash estable", async () => {
		const half = generateAccessHalf();
		expect(half.startsWith("wfd_acc_")).toBe(true);
		expect(half.length).toBe("wfd_acc_".length + 43);
		expect(parseAccessHalf(half)?.length).toBe(32);
		const hash = await hashAccessHalf(half);
		expect(hash).toMatch(/^[0-9a-f]{64}$/);
		expect(await hashAccessHalf(half)).toBe(hash);
	});

	test("basura devuelve null", async () => {
		expect(parseAccessHalf("wfd_acc_corto")).toBeNull();
		expect(parseAccessHalf("otro_" + "a".repeat(43))).toBeNull();
		expect(await hashAccessHalf("basura")).toBeNull();
	});
});

describe("mitad de llave", () => {
	test("round-trip", async () => {
		const secret = crypto.getRandomValues(new Uint8Array(32));
		const parsed = await parseKeyHalf(await formatKeyHalf({ machineUid: UID, ownerKeyId: KEY_ID, secret }));
		expect(parsed?.machineUid).toBe(UID);
		expect(parsed?.ownerKeyId).toBe(KEY_ID);
		expect(Array.from(parsed?.secret ?? [])).toEqual(Array.from(secret));
	});

	test("un carácter cambiado rompe el checksum", async () => {
		const value = await formatKeyHalf({ machineUid: UID, ownerKeyId: KEY_ID, secret: crypto.getRandomValues(new Uint8Array(32)) });
		const at = value.indexOf(UID) + 3;
		const tampered = value.slice(0, at) + (value[at] === "z" ? "y" : "z") + value.slice(at + 1);
		expect(await parseKeyHalf(tampered)).toBeNull();
		const secretAt = value.length - 8;
		const tamperedSecret = value.slice(0, secretAt) + (value[secretAt] === "z" ? "y" : "z") + value.slice(secretAt + 1);
		expect(await parseKeyHalf(tamperedSecret)).toBeNull();
	});

	test("rechaza uid inválido y ownerKeyId vacío", async () => {
		const secret = crypto.getRandomValues(new Uint8Array(32));
		expect(await parseKeyHalf(await formatKeyHalf({ machineUid: "corto", ownerKeyId: KEY_ID, secret }))).toBeNull();
		expect(await parseKeyHalf(await formatKeyHalf({ machineUid: UID, ownerKeyId: "", secret }))).toBeNull();
		expect(await parseKeyHalf("basura")).toBeNull();
	});
});

describe("credencial completa", () => {
	const credential = { v: 1 as const, server: "https://x.test", machineUid: UID, ownerUid: "owner", access: "a", key: "k" };

	test("round-trip", () => {
		expect(parseCredential(formatCredential(credential))).toEqual(credential);
	});

	test("versión distinta o campos faltantes dan null", () => {
		expect(parseCredential(formatCredential({ ...credential, v: 2 as unknown as 1 }))).toBeNull();
		const { key: _key, ...partial } = credential;
		expect(parseCredential(formatCredential(partial as unknown as typeof credential))).toBeNull();
		expect(parseCredential("wfd_cred_!!!")).toBeNull();
		expect(parseCredential("nada")).toBeNull();
	});
});

describe("código de vinculación", () => {
	test("formato con alfabeto sin ambiguos", () => {
		for (let i = 0; i < 50; i++) expect(generateLinkCode()).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
	});

	test("normaliza y valida", async () => {
		expect(normalizeLinkCode(" abcd-efgh ")).toBe("ABCDEFGH");
		expect(normalizeLinkCode("ABCD-EFG0")).toBeNull();
		expect(normalizeLinkCode("ABC")).toBeNull();
		expect(await hashLinkCode("ABCDEFGH")).toMatch(/^[0-9a-f]{64}$/);
	});
});
