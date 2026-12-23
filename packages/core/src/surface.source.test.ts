import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const PACKAGE_ROOT = join(import.meta.dir, "..");
const SRC = join(PACKAGE_ROOT, "src");
const DIST = join(PACKAGE_ROOT, "dist");

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

const isTest = (path: string) => /\.test\.ts$|\.test-utils\.ts$/.test(path);
const sourceFiles = () => walk(SRC).filter((path) => path.endsWith(".ts") && !isTest(path));
const rel = (path: string) => relative(SRC, path).split("\\").join("/");
const parse = (text: string, name = "x.ts") => ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);

/** Módulos que un archivo importa o re-exporta (import, export from, import() y require) */
function moduleSpecifiers(source: ts.SourceFile): string[] {
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
		if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
			if (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) found.push(node.arguments[0].text);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/** Nombres de las funciones o constantes declaradas en el archivo */
function declaredFunctions(source: ts.SourceFile): string[] {
	const names: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isFunctionDeclaration(node) && node.name) names.push(node.name.text);
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) names.push(node.name.text);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return names;
}

/** Nombres exportados (incluidos alias y re-exports) */
function exportedNames(source: ts.SourceFile): string[] {
	const names: string[] = [];
	for (const statement of source.statements) {
		if (ts.isExportDeclaration(statement)) {
			if (statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) names.push(element.name.text, (element.propertyName ?? element.name).text);
			else names.push("*");
		}
	}
	return names;
}

/** Identificadores `process.env` y `Bun.` en el código real, no en comentarios ni strings */
function usesRuntimeGlobals(source: ts.SourceFile): string[] {
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
			if (node.expression.text === "process" && node.name.text === "env") found.push("process.env");
			if (node.expression.text === "Bun") found.push("Bun");
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/** Nombres importados desde `internal/`; `*` si es un import de namespace o default (no se puede saber qué usa) */
function internalImports(source: ts.SourceFile): string[] {
	const names: string[] = [];
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !/(^|\/)internal\//.test(statement.moduleSpecifier.text)) continue;
		const clause = statement.importClause;
		if (!clause || clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) names.push("*");
		if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) names.push((element.propertyName ?? element.name).text);
	}
	return names.sort();
}

/** Nombre local de cada import: alias incluidos (`import { a as b }` da `a -> b`) */
function localBindings(source: ts.SourceFile): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const statement of source.statements) {
		const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
		if (!bindings || !ts.isNamedImports(bindings)) continue;
		for (const element of bindings.elements) {
			const imported = (element.propertyName ?? element.name).text;
			map.set(imported, [...(map.get(imported) ?? []), element.name.text]);
		}
	}
	return map;
}

/** Lo que sella con una clave: el sobre simétrico, el formato `v2.` o un `subtle.encrypt` directo */
const SEALING = ["sealSymmetric", "encodeAuthenticatedEnvelope", "encrypt"];

/**
 * Funciones que tocan la derivación autenticada y además sellan. Fuera de `seal/` ninguna puede existir: una así fabrica copias `v2.` con otro
 * nombre y `seal` deja de ser la única puerta. Mira identificadores reales del cuerpo (llamadas, accesos `x.encrypt`, alias de import).
 */
function sealingWithAuthenticatedKey(source: ts.SourceFile): string[] {
	const imports = localBindings(source);
	const derive = new Set(["deriveAuthenticatedKey", ...(imports.get("deriveAuthenticatedKey") ?? [])]);
	const sealing = new Set(SEALING.flatMap((name) => [name, ...(imports.get(name) ?? [])]));
	const found: string[] = [];
	const identifiersIn = (node: ts.Node): string[] => {
		const out: string[] = [];
		const visit = (child: ts.Node) => {
			if (ts.isIdentifier(child)) out.push(child.text);
			ts.forEachChild(child, visit);
		};
		visit(node);
		return out;
	};
	const visit = (node: ts.Node) => {
		if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)) && node.body) {
			const ids = identifiersIn(node.body);
			if (ids.some((id) => derive.has(id)) && ids.some((id) => sealing.has(id))) {
				const parent = node.parent;
				const name = node.name && ts.isIdentifier(node.name) ? node.name.text : parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) ? parent.name.text : "(anónima)";
				found.push(name);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/** Únicos importadores de `internal/` y qué puede traer cada uno. `crypto/seal.ts` sólo abre: nunca recibe el codificador del formato `v2.`. */
const INTERNAL_IMPORTS: Record<string, string[]> = {
	"crypto/seal.ts": ["decodeAuthenticatedEnvelope", "deriveAuthenticatedKey"],
	"seal/index.ts": ["deriveAuthenticatedKey", "encodeAuthenticatedEnvelope"],
};

/** Convierte un patrón de `exports` con un único `*` en una regex sobre la ruta relativa a `dist/` */
function targetsOf(defaults: string[]): RegExp[] {
	return defaults.map((target) => {
		// en Node el `*` de un subpath pattern también cruza `/`
		const pattern = target.replace(/^\.\/dist\//, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace("*", ".+");
		return new RegExp(`^${pattern}$`);
	});
}

function exportTargets(): RegExp[] {
	const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { exports: Record<string, { default: string }> };
	return targetsOf(Object.values(manifest.exports).map((entry) => entry.default));
}

/** Un segmento `internal/` a cualquier profundidad */
const INTERNAL_SEGMENT = /(^|\/)internal\//;

describe("superficie publicada del paquete", () => {
	beforeAll(() => {
		const result = Bun.spawnSync(["bun", "run", "build"], { cwd: PACKAGE_ROOT, stdout: "pipe", stderr: "pipe" });
		if (result.exitCode !== 0) throw new Error(`el build de core falló: ${result.stderr.toString()}`);
	});

	test("cada archivo compilado fuera de internal es alcanzable por exports", () => {
		const targets = exportTargets();
		const files = walk(DIST).filter((path) => path.endsWith(".js")).map((path) => relative(DIST, path).split("\\").join("/"));
		expect(files.length).toBeGreaterThan(10);
		for (const file of files.filter((name) => !INTERNAL_SEGMENT.test(name))) {
			expect({ file, reachable: targets.some((regex) => regex.test(file)) }).toEqual({ file, reachable: true });
		}
	});

	test("dist/internal no es alcanzable por ninguna entrada de exports", () => {
		const targets = exportTargets();
		const internal = walk(DIST).map((path) => relative(DIST, path).split("\\").join("/")).filter((name) => INTERNAL_SEGMENT.test(name) && name.endsWith(".js"));
		expect(internal.length).toBeGreaterThan(0);
		for (const file of internal) expect(targets.some((regex) => regex.test(file))).toBe(false);
	});

	test("./seal no es alcanzable bajo crypto/*", async () => {
		const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { exports: Record<string, { default: string }> };
		expect(Object.keys(manifest.exports).sort()).toEqual(["./crypto/*", "./protocol/*", "./seal"]);
		expect(manifest.exports["./seal"].default).toBe("./dist/seal/index.js");
		// Ninguna entrada que no sea ./seal resuelve al código de sellado.
		const others = Object.entries(manifest.exports).filter(([key]) => key !== "./seal").map(([, entry]) => entry.default.replace(/^\.\/dist\//, ""));
		for (const pattern of others) expect(new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace("*", ".+")}$`).test("seal/index.js")).toBe(false);
		// Lo que crypto/seal publica es exactamente esto: abrir y el sellado anónimo del rescate, nunca un sellado autenticado.
		const cryptoSeal = (await import(join(DIST, "crypto", "seal.js"))) as Record<string, unknown>;
		expect(Object.keys(cryptoSeal).sort()).toEqual(["SEALED_AUTH_PATTERN", "SEALED_PATTERN", "openAuthenticated", "openSealed", "sealToPublicKey"]);
		const seal = (await import(join(DIST, "seal", "index.js"))) as Record<string, unknown>;
		expect(Object.keys(seal).sort()).toEqual(["sealAuthenticated", "sealItemKey", "sealRunItemKey"]);
	});

	test("LICENSE de core es idéntico al de la raíz y hay README", () => {
		expect(readFileSync(join(PACKAGE_ROOT, "LICENSE")).equals(readFileSync(join(PACKAGE_ROOT, "..", "..", "LICENSE")))).toBe(true);
		expect(statSync(join(PACKAGE_ROOT, "README.md")).isFile()).toBe(true);
	});

	test("protocol/constants no exporta MIN_CLI_VERSION", () => {
		expect(readFileSync(join(SRC, "protocol", "constants.ts"), "utf8")).not.toContain("MIN_CLI_VERSION");
	});
});

describe("aislamiento del código fuente", () => {
	test("sólo crypto/seal.ts y seal/index.ts importan internal/, y nadie lo re-exporta", () => {
		const importers: string[] = [];
		for (const path of sourceFiles()) {
			const source = parse(readFileSync(path, "utf8"), path);
			const touchesInternal = moduleSpecifiers(source).some((specifier) => /(^|\/)internal\//.test(specifier));
			if (touchesInternal) importers.push(rel(path));
			if (rel(path).startsWith("internal/")) continue;
			const reexported = exportedNames(source).filter((name) => ["deriveAuthenticatedKey", "encodeAuthenticatedEnvelope", "decodeAuthenticatedEnvelope", "*"].includes(name));
			const exportsFromInternal = source.statements.some((statement) => ts.isExportDeclaration(statement) && statement.moduleSpecifier && /internal\//.test((statement.moduleSpecifier as ts.StringLiteral).text));
			expect({ file: rel(path), reexported: reexported.length > 0 && touchesInternal, exportsFromInternal }).toEqual({ file: rel(path), reexported: false, exportsFromInternal: false });
		}
		expect(importers.sort()).toEqual(["crypto/seal.ts", "seal/index.ts"]);
	});

	test("cada importador de internal/ trae sólo lo que le corresponde", () => {
		const actual: Record<string, string[]> = {};
		for (const path of sourceFiles().filter((file) => !rel(file).startsWith("internal/"))) {
			const names = internalImports(parse(readFileSync(path, "utf8"), path));
			if (names.length > 0) actual[rel(path)] = names;
		}
		expect(actual).toEqual(INTERNAL_IMPORTS);
	});

	test("fuera de seal/ ninguna función deriva la clave autenticada y además sella", () => {
		for (const path of sourceFiles().filter((file) => !/^(seal|internal)\//.test(rel(file)))) {
			expect({ file: rel(path), sealing: sealingWithAuthenticatedKey(parse(readFileSync(path, "utf8"), path)) }).toEqual({ file: rel(path), sealing: [] });
		}
	});

	test("hash-wasm sólo aparece en crypto/argon2.ts", () => {
		const users = sourceFiles().filter((path) => moduleSpecifiers(parse(readFileSync(path, "utf8"), path)).includes("hash-wasm")).map(rel);
		expect(users).toEqual(["crypto/argon2.ts"]);
	});

	test("ningún archivo importa node:*, @/ ni usa process.env o Bun", () => {
		for (const path of sourceFiles()) {
			const source = parse(readFileSync(path, "utf8"), path);
			const bad = moduleSpecifiers(source).filter((specifier) => specifier.startsWith("node:") || specifier.startsWith("@/") || specifier === "bun" || specifier.startsWith("bun:"));
			expect({ file: rel(path), bad, globals: usesRuntimeGlobals(source) }).toEqual({ file: rel(path), bad: [], globals: [] });
		}
	});

	test("crypto/ y protocol/ no importan seal/", () => {
		for (const path of sourceFiles().filter((file) => /^(crypto|protocol)\//.test(rel(file)))) {
			const specifiers = moduleSpecifiers(parse(readFileSync(path, "utf8"), path));
			expect({ file: rel(path), seal: specifiers.filter((specifier) => /(^|\/)seal(\/|$)/.test(specifier) && !specifier.endsWith("crypto/seal.ts") && !specifier.endsWith("/seal.ts") && specifier !== "./seal.ts") }).toEqual({ file: rel(path), seal: [] });
		}
	});

	test("sólo seal/index.ts declara sealItemKey y sealAuthenticated", () => {
		const declaring = sourceFiles().filter((path) => declaredFunctions(parse(readFileSync(path, "utf8"), path)).some((name) => name === "sealItemKey" || name === "sealRunItemKey" || name === "sealAuthenticated")).map(rel);
		expect(declaring).toEqual(["seal/index.ts"]);
	});
});

describe("detectores del guard", () => {
	test("el * de un subpath pattern cruza carpetas y un internal anidado se detecta", () => {
		const targets = targetsOf(["./dist/crypto/*"]);
		expect(targets.some((regex) => regex.test("crypto/internal/x.js"))).toBe(true);
		expect(INTERNAL_SEGMENT.test("crypto/internal/x.js")).toBe(true);
		expect(INTERNAL_SEGMENT.test("crypto/seal.js")).toBe(false);
	});

	test("ven imports, re-exports, alias e import dinámico", () => {
		const source = parse(`import a from "node:fs"; export { x as y } from "./internal/z.ts"; export * from "./w.ts"; const m = await import("@/x"); require("hash-wasm");`);
		expect(moduleSpecifiers(source)).toEqual(["node:fs", "./internal/z.ts", "./w.ts", "@/x", "hash-wasm"]);
		expect(exportedNames(source)).toContain("x");
		expect(exportedNames(source)).toContain("*");
	});

	test("ven qué se importa de internal/, con alias, namespace o default", () => {
		expect(internalImports(parse(`import { deriveAuthenticatedKey as d, decodeAuthenticatedEnvelope } from "../internal/authenticated-seal.ts"; import { x } from "./y.ts";`))).toEqual(["decodeAuthenticatedEnvelope", "deriveAuthenticatedKey"]);
		expect(internalImports(parse(`import * as internal from "../internal/authenticated-seal.ts";`))).toEqual(["*"]);
		expect(internalImports(parse(`import internal from "../internal/authenticated-seal.ts";`))).toEqual(["*"]);
	});

	test("ven un sellado autenticado con otro nombre, alias o encrypt directo; no la apertura", () => {
		const header = `import { deriveAuthenticatedKey } from "../internal/authenticated-seal.ts"; import { openSymmetric, sealSymmetric } from "./envelope.ts";`;
		expect(sealingWithAuthenticatedKey(parse(`${header} export async function wrapForPeer(a, b) { const key = await deriveAuthenticatedKey(a, b); return sealSymmetric(key, a, b); }`))).toEqual(["wrapForPeer"]);
		expect(sealingWithAuthenticatedKey(parse(`import { deriveAuthenticatedKey as d } from "../internal/a.ts"; import { sealSymmetric as s } from "./envelope.ts"; export const wrap = async (a) => s(await d(a), a);`))).toEqual(["wrap"]);
		expect(sealingWithAuthenticatedKey(parse(`${header} export async function raw(a) { const key = await deriveAuthenticatedKey(a); return globalThis.crypto.subtle.encrypt({ name: "AES-GCM" }, key, a); }`))).toEqual(["raw"]);
		expect(sealingWithAuthenticatedKey(parse(`${header} export async function openIt(a) { const key = await deriveAuthenticatedKey(a); return openSymmetric(key, a, a); }`))).toEqual([]);
	});

	test("ven funciones declaradas como flecha y accesos a process.env y Bun", () => {
		const source = parse(`export const sealItemKey = async () => 1; function sealAuthenticated() {} const v = process.env.X; Bun.file("a"); const s = "process.env"; // Bun.x`);
		expect(declaredFunctions(source)).toEqual(["sealItemKey", "sealAuthenticated"]);
		expect(usesRuntimeGlobals(source)).toEqual(["process.env", "Bun"]);
	});
});
