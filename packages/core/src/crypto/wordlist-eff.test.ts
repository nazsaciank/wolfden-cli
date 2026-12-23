import { describe, expect, test } from "bun:test";
import { EFF_LARGE_WORDLIST } from "./wordlist-eff.ts";

const WORDLIST_SHA256 = "abae49761b88f3f1ba31ef944bea1f61b795a3cd7e1cfb7d276ed45bf77967ba";

describe("EFF_LARGE_WORDLIST", () => {
	test("tiene 7776 palabras únicas con sólo letras minúsculas y guiones", () => {
		expect(EFF_LARGE_WORDLIST.length).toBe(7776);
		expect(new Set(EFF_LARGE_WORDLIST).size).toBe(7776);
		for (const word of EFF_LARGE_WORDLIST) expect(/^[a-z-]+$/.test(word)).toBe(true);
	});

	test("el contenido coincide con el hash fijado", async () => {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EFF_LARGE_WORDLIST.join("\n")));
		const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		expect(hex).toBe(WORDLIST_SHA256);
	});
});
