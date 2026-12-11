import { describe, expect, test } from "bun:test";
import { mergeVersion, parseChecksums } from "./update-setup-hashes";

const h = (c: string) => c.repeat(64);
const SUMS = ["wolfden-windows-x64.exe", "wolfden-linux-x64", "wolfden-darwin-arm64", "wolfden-darwin-x64", "wolfden-linux-arm64"].map((n, i) => `${h(String(i))}  ${n}`).join("\n");

describe("parseChecksums", () => {
	test("lee el formato de sha256sum", () => {
		const parsed = parseChecksums(`${SUMS}\n`);
		expect(Object.keys(parsed)).toHaveLength(5);
		expect(parsed["wolfden-linux-x64"]).toBe(h("1"));
	});

	test("rechaza líneas inválidas y archivos vacíos", () => {
		expect(() => parseChecksums("nada\n")).toThrow();
		expect(() => parseChecksums("")).toThrow();
	});
});

describe("mergeVersion", () => {
	test("agrega la versión con los 5 assets, ordenada y estable", () => {
		const out = mergeVersion("{}\n", "1.1.0", parseChecksums(SUMS))!;
		const parsed = JSON.parse(out) as Record<string, Record<string, string>>;
		expect(Object.keys(parsed["1.1.0"]!)).toEqual(["wolfden-darwin-arm64", "wolfden-darwin-x64", "wolfden-linux-arm64", "wolfden-linux-x64", "wolfden-windows-x64.exe"]);
		expect(mergeVersion(out, "1.1.0", parseChecksums(SUMS))).toBeNull();
	});

	test("ordena versiones numéricamente", () => {
		const a = mergeVersion("{}", "1.10.0", parseChecksums(SUMS))!;
		const b = mergeVersion(a, "1.2.0", parseChecksums(SUMS))!;
		expect(Object.keys(JSON.parse(b))).toEqual(["1.2.0", "1.10.0"]);
	});

	test("con hashes distintos falla sin pisar", () => {
		const out = mergeVersion("{}", "1.1.0", parseChecksums(SUMS))!;
		const other = parseChecksums(SUMS.replace(h("0"), h("f")));
		expect(() => mergeVersion(out, "1.1.0", other)).toThrow("hashes distintos");
	});

	test("rechaza versiones que no son x.y.z", () => {
		expect(() => mergeVersion("{}", "v1.1.0", parseChecksums(SUMS))).toThrow();
	});
});
