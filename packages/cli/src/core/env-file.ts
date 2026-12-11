/**
 * Parser de `.env.wolfden`. Formato `.env`: `KEY=VALUE`, `#` sólo al inicio de línea, `export ` opcional, comillas simples o dobles.
 * Un valor que empieza con `wolfden://` es una referencia; el resto pasa tal cual. Sin comentarios inline: un título puede tener `#`.
 */
export type EnvEntry = { key: string; value: string; reference: string | null; line: number };

const REFERENCE_PREFIX = "wolfden://";
const LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

function unquote(raw: string): string {
	if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
		return raw.slice(1, -1).replace(/\\(n|r|"|\\)/g, (_, char: string) => (char === "n" ? "\n" : char === "r" ? "\r" : char));
	}
	if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
	return raw;
}

export function parseEnvFile(text: string): { entries: EnvEntry[]; errors: { line: number; message: string }[] } {
	const entries: EnvEntry[] = [];
	const errors: { line: number; message: string }[] = [];
	const seen = new Set<string>();

	text.split(/\r?\n/).forEach((rawLine, index) => {
		const line = index + 1;
		const trimmed = rawLine.trim();
		if (trimmed === "" || trimmed.startsWith("#")) return;
		const match = LINE.exec(trimmed);
		if (!match) {
			errors.push({ line, message: "Línea inválida: se espera CLAVE=VALOR" });
			return;
		}
		const key = match[1];
		if (seen.has(key)) {
			errors.push({ line, message: `Clave repetida: ${key}` });
			return;
		}
		seen.add(key);
		const value = unquote(match[2].trim());
		entries.push({ key, value, reference: value.startsWith(REFERENCE_PREFIX) ? value : null, line });
	});

	return { entries, errors };
}

/**
 * Codifica un valor para un `.env` que lean sin alterarlo `@next/env` (dotenv + dotenv-expand), `bash source` y docker compose; `null` si no se puede sin pérdida o expansión.
 * - Comillas simples: literales en bash y dotenv, pero dotenv-expand igual expande `$VAR`: sólo sirven sin `$`.
 * - Comillas dobles con `\$`: la única forma que dotenv-expand y bash leen igual con `$`; dotenv no deshace `\\`, `\"` ni "\`", así que esos valores se rechazan.
 * - `\r` (dotenv lo normaliza a `\n`), NUL y, con comillas simples, `'` no tienen forma segura.
 */
export function encodeDotenvValue(value: string): string | null {
	if (value.includes("\0") || value.includes("\r")) return null;
	if (!value.includes("'") && !value.includes("$")) return `'${value}'`;
	if (/[`\\"]/.test(value)) return null;
	return `"${value.replace(/\$/g, "\\$")}"`;
}

/** Escribe `KEY=valor` por línea; las claves cuyo valor no se puede escribir sin alterarlo salen en `rejected` y no se emite nada. */
export function formatDotenv(values: Record<string, string>): { text: string; rejected: string[] } {
	const lines: string[] = [];
	const rejected: string[] = [];
	for (const [key, value] of Object.entries(values)) {
		const encoded = encodeDotenvValue(value);
		if (encoded === null) rejected.push(key);
		else lines.push(`${key}=${encoded}`);
	}
	return { text: rejected.length > 0 || lines.length === 0 ? "" : `${lines.join("\n")}\n`, rejected };
}
