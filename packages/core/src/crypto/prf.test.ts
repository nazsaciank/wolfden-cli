import { describe, expect, test } from "bun:test";
import { toBase64Url, utf8Encode } from "./encoding.ts";
import { extractPrfOutput, PRF_SALT, withPrfEval } from "./prf.ts";

describe("PRF de passkey", () => {
	test("PRF_SALT es SHA-256 de la etiqueta", async () => {
		const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", utf8Encode("wolfden-vault/v1/prf-salt") as BufferSource));
		expect(PRF_SALT.length).toBe(32);
		expect(toBase64Url(PRF_SALT)).toBe(toBase64Url(digest));
	});

	test("withPrfEval agrega prf.eval.first sin perder extensions ni mutar el input", () => {
		const input: { extensions: Record<string, unknown> } = { extensions: { appid: "x" } };
		const out = withPrfEval(input);
		expect(out.extensions).toEqual({ appid: "x", prf: { eval: { first: PRF_SALT } } });
		expect(input.extensions).toEqual({ appid: "x" });
		expect(withPrfEval<{ extensions?: Record<string, unknown> }>({}).extensions).toEqual({ prf: { eval: { first: PRF_SALT } } });
	});

	test("extractPrfOutput quita prf de la respuesta", () => {
		const first = new Uint8Array(32).fill(7);
		const response = { id: "abc", clientExtensionResults: { prf: { enabled: true, results: { first: first.buffer } }, other: 1 } };
		const { response: clean, prfOutput } = extractPrfOutput<{ id: string; clientExtensionResults: Record<string, unknown> }>(response);
		expect(prfOutput).toEqual(first);
		expect(JSON.stringify(clean)).not.toContain("prf");
		expect(clean.clientExtensionResults).toEqual({ other: 1 });
	});

	test("acepta Uint8Array y, sin prf, devuelve null y respuesta intacta", () => {
		const first = new Uint8Array(32).fill(1);
		expect(extractPrfOutput({ clientExtensionResults: { prf: { results: { first } } } }).prfOutput).toEqual(first);
		const plain = { id: "x", clientExtensionResults: {} };
		const out = extractPrfOutput(plain);
		expect(out.prfOutput).toBeNull();
		expect(out.response).toEqual(plain);
	});
});
