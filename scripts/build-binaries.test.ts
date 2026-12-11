import { describe, expect, test } from "bun:test";
import { checksumLine, expectedAssets, fileName, TARGETS } from "./build-binaries";

describe("build-binaries", () => {
	test("checksumLine tiene el formato de sha256sum", () => {
		expect(checksumLine("ab12", "wolfden-linux-x64")).toBe("ab12  wolfden-linux-x64");
	});

	test("expectedAssets lista los 5 binarios más SHA256SUMS", () => {
		expect(expectedAssets("1.1.0")).toEqual([
			"wolfden-darwin-arm64",
			"wolfden-darwin-x64",
			"wolfden-linux-arm64",
			"wolfden-linux-x64",
			"wolfden-windows-x64.exe",
			"SHA256SUMS",
		]);
	});

	test("sólo windows lleva extensión", () => {
		expect(TARGETS.filter((t) => fileName(t).endsWith(".exe")).map((t) => t.os)).toEqual(["windows"]);
	});
});
