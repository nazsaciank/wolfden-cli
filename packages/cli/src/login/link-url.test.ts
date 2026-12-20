import { describe, expect, test } from "bun:test";
import { buildLinkUrl, buildPrintedLinkUrl, generateState } from "./link-url.ts";

describe("link-url", () => {
	test("buildLinkUrl arma el fragmento", () => {
		expect(buildLinkUrl("https://vault.x", "ABCD-2345", "KEYID", 53123, "ST")).toBe("https://vault.x/link#ABCD2345.KEYID.53123.ST");
	});
	test("buildPrintedLinkUrl omite puerto y state", () => {
		expect(buildPrintedLinkUrl("https://vault.x", "ABCD-2345", "KEYID")).toBe("https://vault.x/link#ABCD2345.KEYID");
	});
	test("rechaza caracteres que rompen el fragmento", () => {
		expect(() => buildLinkUrl("https://vault.x", "ABCD-2345", "K&D", 1, "S")).toThrow();
		expect(() => buildLinkUrl("https://vault.x", "ABCD-2345", "K", 1, "a=b")).toThrow();
		expect(() => buildPrintedLinkUrl("https://vault.x", "AB CD", "K")).toThrow();
	});
	test("generateState: 43 caracteres base64url y distintos", () => {
		const a = generateState();
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(generateState()).not.toBe(a);
	});
});
