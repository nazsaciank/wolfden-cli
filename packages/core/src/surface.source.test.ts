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

/** Convierte un patrón de `exports` con un único `*` en una regex sobre la ruta relativa a `dist/` */
function exportTargets(): RegExp[] {
	const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { exports: Record<string, { default: string }> };
	return Object.values(manifest.exports).map((entry) => {
		const pattern = entry.default.replace(/^\.\/dist\//, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace("*", "[^/]+");
		return new RegExp(`^${pattern}$`);
	});
}

describe("superficie publicada del paquete", () => {
	beforeAll(() => {
		const result = Bun.spawnSync(["bun", "run", "build"], { cwd: PACKAGE_ROOT, stdout: "pipe", stderr: "pipe" });
		if (result.exitCode !== 0) throw new Error(`el build de core falló: ${result.stderr.toString()}`);
	});

	test("cada archivo compilado fuera de internal es alcanzable por exports", () => {
		const targets = exportTargets();
		const files = walk(DIST).filter((path) => path.endsWith(".js")).map((path) => relative(DIST, path).split("\\").join("/"));
		expect(files.length).toBeGreaterThan(10);
		for (const file of files.filter((name) => !name.startsWith("internal/"))) {
			expect({ file, reachable: targets.some((regex) => regex.test(file)) }).toEqual({ file, reachable: true });
		}
	});

	test("dist/internal no es alcanzable por ninguna entrada de exports", () => {
		const targets = exportTargets();
		const internal = walk(DIST).map((path) => relative(DIST, path).split("\\").join("/")).filter((name) => name.startsWith("internal/") && name.endsWith(".js"));
		expect(internal.length).toBeGreaterThan(0);
		for (const file of internal) expect(targets.some((regex) => regex.test(file))).toBe(false);
	});

	test("./seal no es alcanzable bajo crypto/*", () => {
		const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { exports: Record<string, unknown> };
		expect(Object.keys(manifest.exports).sort()).toEqual(["./crypto/*", "./protocol/*", "./seal"]);
		expect(walk(join(DIST, "crypto")).some((path) => path.includes("seal/"))).toBe(false);
		expect(exportTargets().some((regex) => regex.test("crypto/index.js"))).toBe(true);
		expect(statSync(join(DIST, "seal", "index.js")).isFile()).toBe(true);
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
		const declaring = sourceFiles().filter((path) => declaredFunctions(parse(readFileSync(path, "utf8"), path)).some((name) => name === "sealItemKey" || name === "sealAuthenticated")).map(rel);
		expect(declaring).toEqual(["seal/index.ts"]);
	});
});

describe("detectores del guard", () => {
	test("ven imports, re-exports, alias e import dinámico", () => {
		const source = parse(`import a from "node:fs"; export { x as y } from "./internal/z.ts"; export * from "./w.ts"; const m = await import("@/x"); require("hash-wasm");`);
		expect(moduleSpecifiers(source)).toEqual(["node:fs", "./internal/z.ts", "./w.ts", "@/x", "hash-wasm"]);
		expect(exportedNames(source)).toContain("x");
		expect(exportedNames(source)).toContain("*");
	});

	test("ven funciones declaradas como flecha y accesos a process.env y Bun", () => {
		const source = parse(`export const sealItemKey = async () => 1; function sealAuthenticated() {} const v = process.env.X; Bun.file("a"); const s = "process.env"; // Bun.x`);
		expect(declaredFunctions(source)).toEqual(["sealItemKey", "sealAuthenticated"]);
		expect(usesRuntimeGlobals(source)).toEqual(["process.env", "Bun"]);
	});
});
