import { describe, expect, test } from "bun:test";
import { NPM_MIN_VERSION, NPM_VERSION, PACKAGES, parseTrustList, placeholderManifest, semverGte, trustArgs } from "./npm-bootstrap";

describe("placeholderManifest", () => {
	test("0.0.1, Apache-2.0, repository igual al del paquete real y sin código", async () => {
		for (const pkg of PACKAGES) {
			const manifest = placeholderManifest(pkg.name);
			const real = JSON.parse(await Bun.file(`${import.meta.dir}/../${pkg.directory}/package.json`).text()) as { repository: unknown };
			expect(manifest.version).toBe("0.0.1");
			expect(manifest.license).toBe("Apache-2.0");
			expect(manifest.repository).toEqual(real.repository);
			expect(Object.keys(manifest)).not.toContain("main");
			expect(Object.keys(manifest)).not.toContain("scripts");
			expect(Object.keys(manifest)).not.toContain("bin");
		}
	});
	test("rechaza un paquete desconocido", () => {
		expect(() => placeholderManifest("@otro/x")).toThrow();
	});
});

describe("semverGte", () => {
	test("compara por partes", () => {
		expect(semverGte("11.15.0", "11.15.0")).toBe(true);
		expect(semverGte("10.9.3", "11.15.0")).toBe(false);
		expect(semverGte("11.9.0", "11.15.0")).toBe(false);
		expect(semverGte("12.0.0", "11.15.0")).toBe(true);
	});
	test("la versión fijada cumple el mínimo", () => {
		expect(semverGte(NPM_VERSION, NPM_MIN_VERSION)).toBe(true);
	});
});

describe("parseTrustList", () => {
	test("detecta la configuración en JSON", () => {
		const json = JSON.stringify([{ type: "github", repository: "nazsaciank/wolfden-cli", file: "release.yml", environment: "release" }]);
		expect(parseTrustList(json)).toBe(true);
	});
	test("detecta la configuración en texto", () => {
		expect(parseTrustList("type: github\nrepository: nazsaciank/wolfden-cli\nfile: release.yml\nenvironment: release")).toBe(true);
	});
	test("sin configuración, con otro repo, otro workflow o sin environment es false", () => {
		expect(parseTrustList("")).toBe(false);
		expect(parseTrustList("[]")).toBe(false);
		expect(parseTrustList(JSON.stringify([{ repository: "otro/repo", file: "release.yml", environment: "release" }]))).toBe(false);
		expect(parseTrustList(JSON.stringify([{ repository: "nazsaciank/wolfden-cli", file: "ci.yml", environment: "release" }]))).toBe(false);
		expect(parseTrustList(JSON.stringify([{ repository: "nazsaciank/wolfden-cli", file: "release.yml" }]))).toBe(false);
	});
});

describe("trustArgs", () => {
	test("apunta a release.yml con el environment release y no lleva OTP", () => {
		const args = trustArgs("@wolfden-vault/core");
		expect(args).toContain("release.yml");
		expect(args.join(" ")).toContain("--env release");
		expect(args.join(" ")).not.toContain("otp");
	});
});
