import { describe, expect, test } from "bun:test";
import { applyVersion, findMismatches } from "./version";

const sources = (v = "1.1.0") => ({
	core: `{\n\t"name": "@wolfden-vault/core",\n\t"version": "${v}",\n\t"type": "module"\n}\n`,
	cli: `{\n\t"name": "@wolfden-vault/cli",\n\t"version": "${v}",\n\t"dependencies": {\n\t\t"@wolfden-vault/core": "${v}",\n\t\t"zod": "4.4.3"\n\t}\n}\n`,
	constant: `/** doc */\nexport const CLI_VERSION = "${v}";\n\nexport { x } from "y";\n`,
});

describe("applyVersion", () => {
	test("escribe la misma versión en los cuatro lugares sin tocar el resto", () => {
		const next = applyVersion(sources(), "1.2.0");
		expect(next).toEqual(sources("1.2.0"));
		expect(findMismatches(next, "1.2.0")).toEqual([]);
	});

	test("rechaza algo que no sea x.y.z", () => {
		for (const bad of ["1.2", "v1.2.0", "1.2.0-rc.1", ""]) expect(() => applyVersion(sources(), bad)).toThrow();
	});
});

describe("findMismatches", () => {
	test("todo en 1.1.0 coincide", () => {
		expect(findMismatches(sources(), "1.1.0")).toEqual([]);
	});

	test("nombra el archivo que difiere, incluida la dependencia de core", () => {
		const s = sources();
		s.cli = s.cli.replace('"@wolfden-vault/core": "1.1.0"', '"@wolfden-vault/core": "1.0.9"');
		const problems = findMismatches(s, "1.1.0");
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("dependencia @wolfden-vault/core");
	});

	test("una constante distinta se nombra", () => {
		const s = sources();
		s.constant = s.constant.replace("1.1.0", "1.1.1");
		expect(findMismatches(s, "1.1.0")[0]).toContain("CLI_VERSION");
	});
});
