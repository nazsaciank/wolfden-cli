import { describe, expect, test } from "bun:test";

import { CLI_VERSION, compareSemver } from "../version.ts";

describe("CLI_VERSION", () => {
	test("es semver válido", () => {
		expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
	});

	test("compareSemver ordena versiones", () => {
		expect(compareSemver(CLI_VERSION, "1.0.0")).toBeGreaterThanOrEqual(0);
	});
});
