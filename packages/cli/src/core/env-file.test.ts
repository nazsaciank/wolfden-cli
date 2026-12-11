import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { formatDotenv, parseEnvFile } from "./env-file.ts";

function subset(actual: unknown, expected: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.keys(expected).map((key) => [key, (actual as Record<string, unknown>)[key]]));
}

describe("parseEnvFile", () => {
	test("una referencia conserva el valor completo con espacios", () => {
		const { entries, errors } = parseEnvFile("KEY=wolfden://Proyecto X/DB producción");
		expect(errors).toEqual([]);
		expect(entries).toEqual([{ key: "KEY", value: "wolfden://Proyecto X/DB producción", reference: "wolfden://Proyecto X/DB producción", line: 1 }]);
	});

	test("export y comillas dan un valor literal sin referencia", () => {
		const { entries } = parseEnvFile("export KEY=\"a b\"\nOTHER='c d'");
		expect(entries.map((entry) => [entry.key, entry.value, entry.reference])).toEqual([
			["KEY", "a b", null],
			["OTHER", "c d", null],
		]);
	});

	test("valores comunes pasan tal cual", () => {
		const { entries } = parseEnvFile("NODE_ENV=production");
		expect(subset(entries[0], { key: "NODE_ENV", value: "production", reference: null })).toEqual({ key: "NODE_ENV", value: "production", reference: null });
	});

	test("comentarios y líneas vacías se ignoran", () => {
		const { entries, errors } = parseEnvFile("# comentario\n\n   # otro\nA=1\n");
		expect(errors).toEqual([]);
		expect(entries.length).toBe(1);
	});

	test("sin comentarios inline: el # queda dentro del título", () => {
		const { entries } = parseEnvFile("KEY=wolfden://G/T # nota");
		expect(entries[0].value).toBe("wolfden://G/T # nota");
	});

	test("línea sin = o clave inválida da error con número de línea", () => {
		const { entries, errors } = parseEnvFile("A=1\nsoloTexto\n1BAD=2");
		expect(entries.length).toBe(1);
		expect(errors.map((error) => error.line)).toEqual([2, 3]);
	});

	test("clave repetida es error", () => {
		const { errors } = parseEnvFile("A=1\nA=2");
		expect(errors.length).toBe(1);
		expect(errors[0].line).toBe(2);
	});
});

const SCRATCH = tmpdir();

/** Lee el archivo con los parsers reales disponibles localmente: `@next/env` (dotenv + dotenv-expand) y `bash source`. */
async function parseWithReal(text: string): Promise<{ next: string | undefined; bash: string }> {
	const { processEnv } = await import("@next/env");
	delete process.env.K;
	processEnv([{ path: ".env.local", contents: text, env: {} }], "/tmp", { info() {}, error() {} }, true);
	const next = process.env.K;
	delete process.env.K;
	const path = `${SCRATCH}/roundtrip-${crypto.randomUUID()}.env`;
	await writeFile(path, text);
	const child = Bun.spawn(["bash", "-c", `set -a; source "${path}"; printf %s "$K"`], { stdout: "pipe", stderr: "pipe" });
	return { next, bash: await new Response(child.stdout).text() };
}

describe("formatDotenv", () => {
	const REPRESENTABLE = [
		"$HOME",
		"${X}",
		"$(id)",
		"a$b c",
		"price$",
		"${HOME:-x}",
		"`id`",
		"a\\nb\\\\c",
		'say "hi"',
		"#x # y",
		"trail  ",
		"  lead",
		"l1\nl2",
		"l1\nl2 $HOME",
		"it's $HOME",
		"x\ty",
		"",
		"p%$q",
	];
	for (const value of REPRESENTABLE) {
		// `\`, `"` y backtick junto con `$` o `'` no tienen forma común: esos casos se rechazan abajo, no se prueban acá.
		if (/\$|'/.test(value) && /[`\\"]/.test(value)) continue;
		test(`round-trip exacto en @next/env y bash: ${JSON.stringify(value)}`, async () => {
			const { text, rejected } = formatDotenv({ K: value });
			expect(rejected).toEqual([]);
			const parsed = await parseWithReal(text);
			expect(parsed.next).toBe(value);
			expect(parsed.bash).toBe(value);
		});
	}

	test("los valores sin forma segura se rechazan y no se emite nada", () => {
		for (const value of ["a\rb", 'it\'s "q"', "it's `x`", "$HOME \\ x", 'cost $5 "q"', "nul\0"]) {
			const result = formatDotenv({ OK: "bien", K: value });
			expect(result.rejected).toEqual(["K"]);
			expect(result.text).toBe("");
		}
	});

	test("un valor con $ nunca sale entre comillas simples ni sin escapar", () => {
		expect(formatDotenv({ K: "$HOME" }).text).toBe('K="\\$HOME"\n');
		expect(formatDotenv({ K: "abc" }).text).toBe("K='abc'\n");
	});
});
