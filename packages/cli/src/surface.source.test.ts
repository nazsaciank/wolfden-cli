import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** Guards de superficie del CLI. Usan el compiler API de TypeScript: sólo cuenta el nodo real del AST, no un comentario o string que mencione la regla. */
const SRC = import.meta.dir;
const PACKAGE_ROOT = join(SRC, "..");
const REPO_ROOT = join(PACKAGE_ROOT, "..", "..");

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

const NETWORK_CALLEES = new Set(["fetch", "fetcher"]);

function calleeName(call: ts.CallExpression): string | null {
	if (ts.isIdentifier(call.expression)) return call.expression.text;
	if (ts.isPropertyAccessExpression(call.expression)) return call.expression.name.text;
	return null;
}

function enclosingFunction(node: ts.Node): ts.Node | null {
	for (let current = node.parent; current; current = current.parent) {
		if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current) || ts.isArrowFunction(current) || ts.isMethodDeclaration(current)) return current;
	}
	return null;
}

function calls(root: ts.Node, names: ReadonlySet<string>): ts.CallExpression[] {
	const found: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node)) {
			const name = calleeName(node);
			if (name !== null && names.has(name)) found.push(node);
		}
		ts.forEachChild(node, visit);
	};
	visit(root);
	return found;
}

/** Nombre de la función (declaración o const con arrow) que contiene el nodo, si lo tiene */
function functionName(fn: ts.Node): string | null {
	if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) return fn.name && ts.isIdentifier(fn.name) ? fn.name.text : null;
	if (fn.parent && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
	return null;
}

/** Valor de cada propiedad `redirect` asignada en un objeto literal; `null` si no es un literal de texto */
function redirectValues(source: ts.SourceFile): (string | null)[] {
	const out: (string | null)[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isPropertyAssignment(node) && ((ts.isIdentifier(node.name) && node.name.text === "redirect") || (ts.isStringLiteral(node.name) && node.name.text === "redirect"))) {
			out.push(ts.isStringLiteral(node.initializer) ? node.initializer.text : null);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return out;
}

/** Los pedidos de red de `signals/`: toda función que llama a `fetch`/`fetcher` debe ser invocada sólo desde funciones que antes pasaron por el guard de URL, y cada pedido fija `redirect: "manual"` */
function signalNetworkViolations(source: ts.SourceFile): string[] {
	const violations: string[] = [];
	const netCalls = calls(source, NETWORK_CALLEES);
	for (const call of netCalls) {
		const hasManual = call.arguments.some((arg) => ts.isObjectLiteralExpression(arg) && arg.properties.some((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "redirect" && ts.isStringLiteral(p.initializer) && p.initializer.text === "manual"));
		const fn = enclosingFunction(call);
		if (!hasManual) violations.push("pedido sin redirect manual");
		if (fn === null) {
			violations.push("pedido fuera de una función");
			continue;
		}
		if (calls(fn, new Set(["assertSafeSignalUrl"])).length > 0) continue;
		const name = functionName(fn);
		if (name === null) {
			violations.push("pedido en una función anónima sin guard");
			continue;
		}
		const callers = calls(source, new Set([name]));
		if (callers.length === 0) violations.push(`${name} hace el pedido, nadie lo llama`);
		for (const caller of callers) {
			const holder = enclosingFunction(caller);
			const guards = holder === null ? [] : calls(holder, new Set(["assertSafeSignalUrl"])).filter((g) => g.getStart() < caller.getStart());
			if (guards.length === 0) violations.push(`${name} se llama sin pasar antes por assertSafeSignalUrl`);
		}
	}
	return violations;
}

/** Los pedidos de `providers/`: sólo `providerRequest` (en http.ts) llama a `fetch`/`fetcher` */
function providerNetworkViolations(path: string, source: ts.SourceFile): string[] {
	const violations: string[] = [];
	for (const call of calls(source, NETWORK_CALLEES)) {
		const fn = enclosingFunction(call);
		const name = fn === null ? null : functionName(fn);
		if (path !== "providers/http.ts" || name !== "providerRequest") violations.push(`${path}: pedido fuera de providerRequest`);
	}
	return violations;
}

const RUN_CRYPTO = new Set(["openSealedItemKey", "openRunItemKey", "decryptSecret", "encryptSecret"]);
const RUN_CRYPTO_HOMES = new Set(["core/open-copy.ts", "runs/open-material.ts"]);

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
				expect(allowed(specifier), `${rel(file)} importa ${specifier}`).toBe(true);
			}
		}
	});

	test("nunca importa @wolfden-vault/core/seal ni sella copias", () => {
		for (const file of files) {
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

	test("signals/: todo pedido pasa por assertSafeSignalUrl y fija redirect manual", () => {
		const signalFiles = files.filter((file) => rel(file).startsWith("signals/"));
		expect(signalFiles.length).toBeGreaterThan(0);
		for (const file of signalFiles) expect(signalNetworkViolations(parseFile(file)), rel(file)).toEqual([]);
		expect(signalFiles.some((file) => calls(parseFile(file), NETWORK_CALLEES).length > 0)).toBe(true);
	});

	test("providers/: el único pedido está en providerRequest", () => {
		for (const file of files.filter((f) => rel(f).startsWith("providers/"))) expect(providerNetworkViolations(rel(file), parseFile(file)), rel(file)).toEqual([]);
		expect(calls(parseFile(join(SRC, "providers/http.ts")), NETWORK_CALLEES).length).toBe(1);
	});

	test("ningún archivo de producción sigue redirecciones", () => {
		for (const file of files) for (const value of redirectValues(parseFile(file))) expect(value, `${rel(file)} usa redirect distinto de manual`).toBe("manual");
	});

	test("las copias se abren y el valor se cifra sólo en open-copy.ts y runs/open-material.ts", () => {
		for (const file of files) {
			if (RUN_CRYPTO_HOMES.has(rel(file))) continue;
			expect(identifiers(parseFile(file), RUN_CRYPTO), `${rel(file)} abre copias o cifra valores sin pasar por openRunMaterial`).toEqual([]);
		}
		expect(identifiers(parseFile(join(SRC, "runs/open-material.ts")), new Set(["openSealedItemKey", "encryptSecret"])).length).toBeGreaterThan(0);
	});

	test("los guards de red y de apertura fallan ante fixtures que los violan", () => {
		const unguarded = parse(`async function go(fetcher: any, url: string) { await fetcher(url, { method: "POST", redirect: "manual" }); }`);
		expect(signalNetworkViolations(unguarded).length).toBeGreaterThan(0);
		const follow = parse(`async function go(fetcher: any, url: string) { await assertSafeSignalUrl(url); await fetcher(url, { redirect: "follow" }); }`);
		expect(signalNetworkViolations(follow)).toContain("pedido sin redirect manual");
		expect(redirectValues(follow)).toEqual(["follow"]);
		const guardedAfter = parse(`async function hit(fetcher: any, url: string) { return fetcher(url, { redirect: "manual" }); }\nasync function go(fetcher: any, url: string) { await hit(fetcher, url); await assertSafeSignalUrl(url); }`);
		expect(signalNetworkViolations(guardedAfter).length).toBeGreaterThan(0);
		const guardedBefore = parse(`async function hit(fetcher: any, url: string) { return fetcher(url, { redirect: "manual" }); }\nasync function go(fetcher: any, url: string) { await assertSafeSignalUrl(url); await hit(fetcher, url); }`);
		expect(signalNetworkViolations(guardedBefore)).toEqual([]);
		const rogue = parse(`export async function other(fetcher: any) { return fetcher("https://x", {}); }`);
		expect(providerNetworkViolations("providers/atlas.ts", rogue).length).toBe(1);
		const open = parse(`import { openSealedItemKey as o } from "@wolfden-vault/core/crypto/item-secret"; o();`);
		expect(identifiers(open, RUN_CRYPTO)).toEqual(["openSealedItemKey"]);
		expect(identifiers(parse(`const e = encryptSecret(k, v);`), RUN_CRYPTO)).toEqual(["encryptSecret"]);
	});

	test("packages/cli/LICENSE es idéntico al de la raíz", () => {
		expect(readFileSync(join(PACKAGE_ROOT, "LICENSE"), "utf8")).toBe(readFileSync(join(REPO_ROOT, "LICENSE"), "utf8"));
	});

	test("el manifiesto fija core a la versión exacta, sin workspace:", () => {
		const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; version: string };
		expect(manifest.dependencies["@wolfden-vault/core"]).toBe("1.3.0");
		expect(JSON.stringify(manifest)).not.toContain("workspace:");
	});
});
