import { describe, expect, test } from "bun:test";
import { ALLOWED_COMMIT_EMAILS, OWNER_COMMIT_EMAIL, findIdentityProblems, findInternalReferences } from "./check-public";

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

	test("sólo acepta la identidad pública como autor y committer", () => {
		const [allowed] = ALLOWED_COMMIT_EMAILS;
		expect(findIdentityProblems(allowed, allowed, "commit a")).toEqual([]);
		expect(findIdentityProblems("alguien@example.com", allowed, "commit a")).toEqual([{ path: "commit a", line: 0, pattern: "mail de autor no público" }]);
		expect(findIdentityProblems(allowed, "alguien@example.com", "commit a")).toEqual([{ path: "commit a", line: 0, pattern: "mail de committer no público" }]);
	});

	test("acepta el bot de Actions y el committer de los merges de GitHub; no cualquier noreply", () => {
		expect(findIdentityProblems("41898282+github-actions[bot]@users.noreply.github.com", "41898282+github-actions[bot]@users.noreply.github.com", "commit b")).toEqual([]);
		expect(findIdentityProblems(OWNER_COMMIT_EMAIL, "noreply@github.com", "commit c")).toEqual([]);
		expect(findIdentityProblems("12345+alguien@users.noreply.github.com", "noreply@github.com", "commit d")).toHaveLength(1);
	});

	test("el código fuente del barrido no se auto-marca", async () => {
		expect(findInternalReferences(await Bun.file(new URL("./check-public.ts", import.meta.url)).text(), "check-public.ts")).toEqual([]);
	});
});
