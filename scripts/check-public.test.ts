import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	ALLOWED_COMMIT_EMAILS,
	HISTORY_ALLOWLIST_FILE,
	OWNER_COMMIT_EMAIL,
	privateEmails,
	applyHistoryAllowlist,
	findIdentityProblems,
	findInternalPathReferences,
	findInternalReferences,
	findTagProblems,
	hasPrivateEmail,
	parseHistoryAllowlist,
	type Finding,
} from "./check-public";

// Todo ejemplo se arma por partes: escrito literal, el propio barrido marcaría este archivo.
const decision = ["D", "17"].join("-");
const phase = ["Phase", "8"].join(" ");
const planning = [".plan", "ning"].join("");
const patterns = (text: string) => findInternalReferences(text, "a.ts").map((finding) => finding.pattern);

describe("check-public", () => {
	test("detecta ids de decisión, fases y carpeta de planificación", () => {
		expect(findInternalReferences(`// ${decision}: algo`, "a.ts")).toHaveLength(1);
		expect(findInternalReferences(`// ${phase}`, "a.ts")).toHaveLength(1);
		expect(findInternalReferences(`ver ${planning}/x`, "a.ts")).toHaveLength(1);
	});

	test("referencias de fase sin importar mayúsculas", () => {
		for (const text of [["phase", "8.1"].join(" "), ["fase", "8"].join(" "), ["FASE", "8"].join("-")]) expect(patterns(text)).toContain("referencia de fase");
	});

	test("ids de fase con cero adelante, no versiones", () => {
		expect(patterns(`ver ${["08", "1", "1"].join(".")}`)).toContain("id de fase");
		expect(patterns(`ver ${["07", "2"].join(".")}`)).toContain("id de fase");
		for (const version of ["1.1.0", "16.2.6", "11.21.3", "0.0.1", "v1.10.2"]) expect(patterns(`npm@${version}`)).toEqual([]);
	});

	test("ids de plan de cualquier fase, no fechas ni horas", () => {
		expect(patterns(`plan ${["07", "27"].join("-")}`)).toContain("id de plan");
		expect(patterns(`ver ${[["08", "1", "1"].join("."), "22"].join("-")}`)).toContain("id de plan");
		for (const text of ["2026-12-09", "2026-12-09T15:01:00Z", "12:30-45"]) expect(patterns(text)).toEqual([]);
	});

	test("ids de review con y sin prefijo", () => {
		for (const id of [
			["C", "CR", "01"],
			["WR", "05"],
			["CR", "01"],
			["IN", "07"],
		])
			expect(patterns(`revisar ${id.join("-")}`)).toContain("id de review");
	});

	test("ids de quick con y sin la palabra", () => {
		expect(patterns(`ver ${["260927", "txd"].join("-")}`)).toContain("id de quick");
		expect(patterns(`ver ${["quick", "260927"].join(" ")}`)).toContain("id de quick");
	});

	test("rutas locales con el usuario", () => {
		expect(patterns(["", "Users", "alguien", "x"].join("/"))).toContain("ruta local de usuario");
		expect(patterns(["C:", "Users", "alguien"].join("\\"))).toContain("ruta local de usuario");
	});

	test("private emails, case-insensitive, never stored in the repo", () => {
		expect(hasPrivateEmail("contacto: Alguien@Example.com.", ["alguien@example.com"])).toBe(true);
		expect(hasPrivateEmail("contacto: otro@example.com", ["alguien@example.com"])).toBe(false);
		expect(privateEmails()).not.toContain(OWNER_COMMIT_EMAIL);
		expect(hasPrivateEmail(`commit de ${OWNER_COMMIT_EMAIL}`)).toBe(false);
	});

	test("no marca texto limpio", () => {
		expect(findInternalReferences("// el pin de la clave del dueño\nconst a = 1;", "a.ts")).toEqual([]);
	});

	test("informa archivo y número de línea", () => {
		expect(findInternalReferences(`ok\n${decision}`, "x.ts")).toEqual([{ path: "x.ts", line: 2, pattern: "id de decisión" }]);
	});

	test("barre nombres de archivo", () => {
		const path = `docs/${["notas", "fase", "8"].join("-")}.md`;
		expect(findInternalPathReferences(path)).toEqual([{ path: `${path} (nombre)`, line: 0, pattern: "referencia de fase" }]);
		expect(findInternalPathReferences("packages/core/src/crypto/seal.ts")).toEqual([]);
	});

	test("el LICENSE raíz se barre y está limpio", () => {
		expect(findInternalReferences(readFileSync(join(import.meta.dir, "..", "LICENSE"), "utf8"), "LICENSE")).toEqual([]);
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

describe("tags", () => {
	const tag = { type: "tag", name: "v1.1.0", taggerEmail: OWNER_COMMIT_EMAIL, message: "wolfden 1.1.0\n" };
	test("un tag anotado limpio y con el mail público pasa", () => expect(findTagProblems(tag)).toEqual([]));
	test("marca el tagger con un mail no público", () => {
		expect(findTagProblems({ ...tag, taggerEmail: "alguien@example.com" })).toEqual([{ path: "tag v1.1.0", line: 0, pattern: "mail de tagger no público" }]);
	});
	test("barre el mensaje del tag", () => {
		expect(findTagProblems({ ...tag, message: `wolfden 1.1.0\n${decision}` })).toEqual([{ path: "tag v1.1.0 (mensaje)", line: 2, pattern: "id de decisión" }]);
	});
	test("un tag liviano no tiene tagger ni mensaje que barrer", () => {
		expect(findTagProblems({ type: "commit", name: "v1.1.0", taggerEmail: "", message: "" })).toEqual([]);
	});
});

describe("allowlist de la historia", () => {
	const commit = "a".repeat(40);
	const other = "b".repeat(40);
	const historic: Finding = { commit, path: "scripts/x.ts", line: 7, pattern: "id de review" };

	test("acepta sólo el hallazgo exacto: commit, ruta y patrón", () => {
		const allowlist = [{ commit, path: "scripts/x.ts", pattern: "id de review" }];
		expect(applyHistoryAllowlist([historic], allowlist)).toEqual([]);
		for (const changed of [
			{ ...historic, commit: other },
			{ ...historic, path: "scripts/y.ts" },
			{ ...historic, pattern: "id de plan" },
		]) {
			expect(applyHistoryAllowlist([changed], allowlist)).toEqual([changed]);
		}
	});

	test("nunca acepta un hallazgo del árbol actual", () => {
		const tree: Finding = { path: "scripts/x.ts", line: 7, pattern: "id de review" };
		expect(applyHistoryAllowlist([tree], [{ commit, path: "scripts/x.ts", pattern: "id de review" }])).toEqual([tree]);
	});

	test("rechaza entradas sin commit completo", () => {
		expect(() => parseHistoryAllowlist(JSON.stringify([{ commit: "abc1234", path: "x", pattern: "y" }]))).toThrow();
		expect(() => parseHistoryAllowlist("{}")).toThrow();
	});

	test("el allowlist versionado es válido y sólo cubre la historia ya publicada", () => {
		const entries = parseHistoryAllowlist(readFileSync(HISTORY_ALLOWLIST_FILE, "utf8"));
		expect(entries.length).toBeGreaterThan(0);
		expect(new Set(entries.map((entry) => entry.pattern))).toEqual(new Set(["id de review"]));
	});
});
