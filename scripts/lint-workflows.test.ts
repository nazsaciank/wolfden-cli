import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { ACTIONLINT_SHA256, verifyArchive } from "./lint-workflows";

describe("verifyArchive", () => {
	const bytes = new TextEncoder().encode("tarball");
	const hash = createHash("sha256").update(bytes).digest("hex");

	test("acepta sólo los bytes del hash fijado", () => {
		expect(() => verifyArchive(bytes, hash, "a.tar.gz")).not.toThrow();
		expect(() => verifyArchive(new TextEncoder().encode("otro"), hash, "a.tar.gz")).toThrow(/no coincide/);
	});

	test("cada plataforma tiene un sha256 completo", () => {
		for (const value of Object.values(ACTIONLINT_SHA256)) expect(value).toMatch(/^[0-9a-f]{64}$/);
	});
});
