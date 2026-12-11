import { describe, expect, test } from "bun:test";
import { findInternalReferences } from "./check-public";

const decision = ["D", "17"].join("-");
const phase = ["Phase", "8"].join(" ");
const planning = [".plan", "ning"].join("");

describe("check-public", () => {
	test("detecta ids de decisión, fases y carpeta de planificación", () => {
		expect(findInternalReferences(`// ${decision}: algo`, "a.ts")).toHaveLength(1);
		expect(findInternalReferences(`// ${phase}`, "a.ts")).toHaveLength(1);
		expect(findInternalReferences(`ver ${planning}/x`, "a.ts")).toHaveLength(1);
	});

	test("no marca texto limpio", () => {
		expect(findInternalReferences("// el pin de la clave del dueño\nconst a = 1;", "a.ts")).toEqual([]);
	});

	test("informa archivo y número de línea", () => {
		expect(findInternalReferences(`ok\n${decision}`, "x.ts")).toEqual([{ path: "x.ts", line: 2, pattern: "id de decisión" }]);
	});

	test("el código fuente del barrido no se auto-marca", async () => {
		expect(findInternalReferences(await Bun.file(new URL("./check-public.ts", import.meta.url)).text(), "check-public.ts")).toEqual([]);
	});
});
