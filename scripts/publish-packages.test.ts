import { describe, expect, test } from "bun:test";
import { parseMode, planPublish, publishArgs, sha256Hex, tarballName, verifyTarball, type PackageRef } from "./publish-packages";

const core: PackageRef = { name: "@wolfden-vault/core", version: "1.1.0", dir: "/core" };
const cli: PackageRef = { name: "@wolfden-vault/cli", version: "1.1.0", dir: "/cli" };
const plan = (published: string[]) => planPublish([core, cli], (p) => published.includes(p.name)).map((s) => `${s.name}:${s.action}`);

describe("planPublish", () => {
	test("ninguno existe: publica core y después cli", () => {
		expect(plan([])).toEqual(["@wolfden-vault/core:publish", "@wolfden-vault/cli:publish"]);
	});

	test("sólo core existe (reintento tras un fallo de cli): saltea core y publica cli", () => {
		expect(plan(["@wolfden-vault/core"])).toEqual(["@wolfden-vault/core:skip", "@wolfden-vault/cli:publish"]);
	});

	test("los dos existen: no publica nada", () => {
		expect(plan(["@wolfden-vault/core", "@wolfden-vault/cli"])).toEqual(["@wolfden-vault/core:skip", "@wolfden-vault/cli:skip"]);
	});
});

describe("tarballs", () => {
	test("tarballName replica el nombre de npm pack", () => {
		expect(tarballName("@wolfden-vault/core", "1.1.0")).toBe("wolfden-vault-core-1.1.0.tgz");
		expect(tarballName("@wolfden-vault/cli", "2.0.1")).toBe("wolfden-vault-cli-2.0.1.tgz");
	});

	test("publish sube el tarball con provenance; el dry-run no la pide", () => {
		expect(publishArgs("/x/a.tgz", false)).toEqual(["npm", "publish", "/x/a.tgz", "--access", "public", "--provenance"]);
		expect(publishArgs("/x/a.tgz", true)).toEqual(["npm", "publish", "/x/a.tgz", "--dry-run", "--access", "public"]);
	});

	test("verifyTarball exige que el tarball esté en SHA256SUMS con el mismo hash", () => {
		const bytes = new TextEncoder().encode("tarball");
		expect(() => verifyTarball("a.tgz", bytes, { "a.tgz": sha256Hex(bytes) })).not.toThrow();
		expect(() => verifyTarball("a.tgz", bytes, { "a.tgz": "0".repeat(64) })).toThrow(/no coincide/);
		expect(() => verifyTarball("a.tgz", bytes, {})).toThrow(/no está/);
	});
});

describe("parseMode", () => {
	test("--pack o --from con su directorio", () => {
		expect(parseMode(["--pack", "dist-npm"])).toEqual({ mode: "pack", dir: "dist-npm", dryRun: false });
		expect(parseMode(["--from", "dist-npm", "--dry-run"])).toEqual({ mode: "from", dir: "dist-npm", dryRun: true });
	});
	test("sin modo, con los dos, sin directorio o --pack con --dry-run es error de uso", () => {
		for (const argv of [[], ["--dry-run"], ["--pack", "a", "--from", "b"], ["--from"], ["--from", "--dry-run"], ["--pack", "a", "--dry-run"]]) expect(() => parseMode(argv)).toThrow();
	});
});
