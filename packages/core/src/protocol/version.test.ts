import { describe, expect, test } from "bun:test";

import { compareSemver, parseClientHeader } from "./version.ts";

describe("compareSemver", () => {
	test("compara numéricamente", () => {
		expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
		expect(compareSemver("1.2.0", "1.10.0") < 0).toBe(true);
		expect(compareSemver("2.0.0", "1.99.99") > 0).toBe(true);
	});

	test("un pre-release es menor que la versión limpia", () => {
		expect(compareSemver("1.0.0-beta", "1.0.0") < 0).toBe(true);
		expect(compareSemver("1.0.0", "1.0.0-beta") > 0).toBe(true);
	});

	test("una entrada inválida es menor que una válida", () => {
		expect(compareSemver("basura", "1.0.0")).toBe(-1);
		expect(compareSemver("1.0.0", "basura")).toBe(1);
	});
});

describe("parseClientHeader", () => {
	test("parsea cliente y versión", () => {
		expect(parseClientHeader("cli/1.2.3")).toEqual({ client: "cli", version: "1.2.3" });
	});

	test("rechaza formas inválidas", () => {
		expect(parseClientHeader("x")).toBeNull();
		expect(parseClientHeader(null)).toBeNull();
		expect(parseClientHeader("cli/1.2")).toBeNull();
	});
});
