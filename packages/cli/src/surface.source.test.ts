import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** Guards de superficie del CLI. Usan el compiler API de TypeScript: sólo cuenta el nodo real del AST, no un comentario o string que mencione la regla. */
const SRC = import.meta.dir;
const PACKAGE_ROOT = join(SRC, "..");
const REPO_ROOT = join(PACKAGE_ROOT, "..", "..");
const TESTING_DIR = join(SRC, "testing");

const FORBIDDEN_CRYPTO = new Set(["argon2", "kdf", "vault-key", "recovery-code", "prf"]);
const SEALING = new Set(["sealItemKey", "sealItemKeyForPeer", "sealToPublicKey", "sealAuthenticated"]);

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

const isTest = (path: string) => /\.test\.ts$|\.test-utils\.ts$/.test(path);
const nonTest = () => walk(SRC).filter((path) => path.endsWith(".ts") && !isTest(path));
const rel = (path: string) => relative(SRC, path).split("\\").join("/");
const parse = (text: string, name = "x.ts") => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const parseFile = (path: string) => parse(readFileSync(path, "utf8"), path);

/** Todo lo que un archivo importa o re-exporta: import, export from, import() y require, también de tipos */
function specifiers(source: ts.SourceFile): string[] {
	const found: string[] = [];
	const visit = (node: ts.Node) => {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) found.push(node.moduleSpecifier.text);
		if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) {
			if (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) found.push(node.arguments[0].text);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function hasAccess(source: ts.SourceFile, object: string, property: string): boolean {
	let found = false;
	const visit = (node: ts.Node) => {
		if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === object && node.name.text === property) found = true;
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/** Identificadores (también los de alias y los de un `export { x } from`) con alguno de esos nombres */
function identifiers(source: ts.SourceFile, names: ReadonlySet<string>): string[] {
	const out: string[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isIdentifier(node) && names.has(node.text)) out.push(node.text);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return out;
}

const isCoreSubpath = (specifier: string, subpath: string) => specifier === `@wolfden-vault/core/${subpath}` || specifier.startsWith(`@wolfden-vault/core/${subpath}/`);

function allowed(specifier: string): boolean {
	if (specifier.startsWith(".") || specifier.startsWith("node:") || specifier === "zod") return true;
	if (specifier.startsWith("@wolfden-vault/core/protocol/")) return true;
	if (specifier.startsWith("@wolfden-vault/core/crypto/")) return !FORBIDDEN_CRYPTO.has(specifier.slice("@wolfden-vault/core/crypto/".length));
	return false;
}

const files = nonTest();

describe("superficie del CLI", () => {
	test("hay código para revisar", () => {
		expect(files.length).toBeGreaterThan(15);
	});

	test("Bun.secrets sólo en keychain.ts", () => {
		for (const file of files) {
			if (rel(file) === "keychain.ts") continue;
			expect(hasAccess(parseFile(file), "Bun", "secrets"), `${rel(file)} usa Bun.secrets: sólo keychain.ts toca el llavero`).toBe(false);
		}
		expect(hasAccess(parseFile(join(SRC, "keychain.ts")), "Bun", "secrets")).toBe(true);
	});

	test("process.env sólo en env.ts", () => {
		for (const file of files) {
			if (rel(file) === "env.ts") continue;
			const source = parseFile(file);
			expect(hasAccess(source, "process", "env"), `${rel(file)} lee process.env: sólo env.ts lo hace`).toBe(false);
		}
	});

	test("sólo importa relativos, node:*, zod y core/{crypto,protocol} sin Argon2, KDF ni llaves de vault", () => {
		for (const file of files) {
			for (const specifier of specifiers(parseFile(file))) {
				expect(allowed(specifier) || (file.startsWith(TESTING_DIR) && specifier === "@wolfden-vault/core/seal"), `${rel(file)} importa ${specifier}`).toBe(true);
			}
		}
	});

	test("nunca importa @wolfden-vault/core/seal ni sella copias (sólo el soporte de pruebas de src/testing/ arma copias selladas)", () => {
		for (const file of files) {
			if (file.startsWith(TESTING_DIR)) continue;
			const source = parseFile(file);
			expect(specifiers(source).some((s) => isCoreSubpath(s, "seal")), `${rel(file)} importa core/seal: el CLI abre copias y nunca sella`).toBe(false);
			expect(identifiers(source, SEALING), `${rel(file)} referencia sellado`).toEqual([]);
		}
	});

	test("nada de internal/ de core ni deriveAuthenticatedKey", () => {
		for (const file of files) {
			const source = parseFile(file);
			for (const specifier of specifiers(source)) expect(/@wolfden-vault\/core.*internal|internal.*@wolfden-vault\/core|dist\/internal/.test(specifier), `${rel(file)} importa ${specifier}`).toBe(false);
			expect(identifiers(source, new Set(["deriveAuthenticatedKey"])), `${rel(file)} referencia deriveAuthenticatedKey`).toEqual([]);
		}
	});

	test("el detector ve usos con alias, re-export e import dinámico", () => {
		const aliased = parse(`import { sealItemKey as s } from "@wolfden-vault/core/seal"; s();`);
		expect(identifiers(aliased, SEALING)).toEqual(["sealItemKey"]);
		expect(specifiers(aliased).some((s) => isCoreSubpath(s, "seal"))).toBe(true);
		const reexport = parse(`export { sealToPublicKey } from "@wolfden-vault/core/seal";`);
		expect(identifiers(reexport, SEALING)).toEqual(["sealToPublicKey"]);
		expect(specifiers(parse(`const m = await import("@wolfden-vault/core/crypto/argon2");`))).toEqual(["@wolfden-vault/core/crypto/argon2"]);
		expect(allowed("@wolfden-vault/core/crypto/argon2")).toBe(false);
		expect(allowed("@wolfden-vault/core/crypto/prf")).toBe(false);
		expect(allowed("@wolfden-vault/core/crypto/keypair")).toBe(true);
		expect(allowed("@wolfden-vault/core/protocol/api")).toBe(true);
		expect(allowed("hash-wasm")).toBe(false);
		expect(hasAccess(parse(`const x = Bun.secrets.get();`), "Bun", "secrets")).toBe(true);
		expect(hasAccess(parse(`// Bun.secrets\nconst x = "process.env";`), "process", "env")).toBe(false);
	});

	test("packages/cli/LICENSE es idéntico al de la raíz", () => {
		expect(readFileSync(join(PACKAGE_ROOT, "LICENSE"), "utf8")).toBe(readFileSync(join(REPO_ROOT, "LICENSE"), "utf8"));
	});

	test("el manifiesto fija core a la versión exacta, sin workspace:", () => {
		const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; version: string };
		expect(manifest.dependencies["@wolfden-vault/core"]).toBe("1.1.0");
		expect(JSON.stringify(manifest)).not.toContain("workspace:");
	});
});
