import { describe, expect, test } from "bun:test";
import { classifyStageExit, STAGES } from "./first-release.ts";

describe("classifyStageExit", () => {
	test("0 es OK en cualquier etapa", () => {
		for (const stage of STAGES) expect(classifyStageExit(stage.name, 0)).toBe("OK");
	});
	test("10 de cli:check-runners es AVISO", () => expect(classifyStageExit("cli:check-runners", 10)).toBe("AVISO"));
	test("otros códigos de cli:check-runners son FALLA", () => {
		expect(classifyStageExit("cli:check-runners", 1)).toBe("FALLA");
		expect(classifyStageExit("cli:check-runners", 11)).toBe("FALLA");
	});
	test("10 fuera de cli:check-runners es FALLA", () => expect(classifyStageExit("github:setup", 10)).toBe("FALLA"));
	test("terminar por señal es FALLA", () => expect(classifyStageExit("release", null)).toBe("FALLA"));
	test("las seis etapas van en orden", () => {
		expect(STAGES.map((s) => s.name)).toEqual(["check:public", "github:setup", "cli:check-runners", "npm:bootstrap", "release", "npm:bootstrap --deprecate-placeholders"]);
	});
});
