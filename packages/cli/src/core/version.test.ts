import { describe, expect, test } from "bun:test";

import { MIN_CLI_VERSION } from "@/modules/machines/constants/cli";

import { CLI_VERSION, compareSemver } from "../version";

describe("CLI_VERSION", () => {
	test("es semver válido", () => {
		expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
	});

	test("nunca nace desactualizado respecto de MIN_CLI_VERSION", () => {
		expect(compareSemver(CLI_VERSION, MIN_CLI_VERSION)).toBeGreaterThanOrEqual(0);
	});
});
