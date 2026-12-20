import { describe, expect, test } from "bun:test";

import { pump } from "../commands/run.ts";
import { createMasker } from "./mask.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function run(secrets: string[], chunks: Uint8Array[]): string {
	const masker = createMasker(secrets);
	const parts = chunks.map((chunk) => masker.transform(chunk));
	parts.push(masker.flush());
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return decoder.decode(out);
}

function splitAt(text: string, index: number): Uint8Array[] {
	const bytes = encoder.encode(text);
	return [bytes.subarray(0, index), bytes.subarray(index)];
}

describe("createMasker", () => {
	test("un secret partido en cada posición nunca aparece y sale *** una vez", () => {
		const secret = "Zq9!kLm2#pXw8RtYv4Nb";
		const text = `antes ${secret} despues`;
		const total = encoder.encode(text).length;
		for (let cut = 0; cut <= total; cut++) {
			const output = run([secret], splitAt(text, cut));
			expect(output).toBe("antes *** despues");
		}
	});

	test("un secret que es prefijo de otro: gana el más largo", () => {
		const short = "abcd1234";
		const long = "abcd1234efgh";
		const text = `x ${long} y ${short} z`;
		const total = encoder.encode(text).length;
		for (let cut = 0; cut <= total; cut++) {
			const output = run([short, long, "otroSecret99"], splitAt(text, cut));
			expect(output).toBe("x *** y *** z");
		}
	});

	test("UTF-8 multibyte partido dentro de un carácter", () => {
		const secret = "contraseña€";
		const text = `[${secret}]`;
		const total = encoder.encode(text).length;
		for (let cut = 0; cut <= total; cut++) {
			expect(run([secret], splitAt(text, cut))).toBe("[***]");
		}
	});

	test("secret multilínea entero y línea suelta de 8+ caracteres", () => {
		const pem = "-----BEGIN KEY-----\nMIIEvQIBADANBgkq\n-----END KEY-----";
		expect(run([pem], [encoder.encode(`a\n${pem}\nb`)])).toBe("a\n***\nb");
		expect(run([pem], [encoder.encode("solo MIIEvQIBADANBgkq suelta")])).toBe("solo *** suelta");
		expect(run([pem], [encoder.encode("corto -----END KEY-----")])).toBe("corto ***");
	});

	test("variantes base64 y URL-encoded", () => {
		const secret = "p@ss w0rd/Larga!";
		expect(run([secret], [encoder.encode(`b64=${btoa(secret)}`)])).toBe("b64=***");
		expect(run([secret], [encoder.encode(`url=${encodeURIComponent(secret)}`)])).toBe("url=***");
	});

	test("un secret de 3 bytes no se enmascara", () => {
		expect(run(["abc"], [encoder.encode("xx abc yy")])).toBe("xx abc yy");
	});

	test("texto sin secrets sale entero en el mismo transform", () => {
		const masker = createMasker(["Zq9!kLm2#pXw8RtYv4Nb"]);
		const text = "hola mundo sin nada raro";
		expect(decoder.decode(masker.transform(encoder.encode(text)))).toBe(text);
		expect(masker.flush().length).toBe(0);
	});

	test("un prefijo parcial al final se retiene y flush lo emite si no se completa", () => {
		const masker = createMasker(["Zq9!kLm2#pXw8RtYv4Nb"]);
		const first = decoder.decode(masker.transform(encoder.encode("ok Zq9!kL")));
		expect(first).toBe("ok ");
		expect(decoder.decode(masker.flush())).toBe("Zq9!kL");
	});

	test("flush enmascara un secret completo que además es prefijo de otro patrón", () => {
		expect(run(["abcd", "abcdefgh"], [encoder.encode("fin abcd")])).toBe("fin ***");
	});

	test("lo mismo partido en dos chunks", () => {
		const text = "fin abcd";
		const total = encoder.encode(text).length;
		for (let cut = 0; cut <= total; cut++) {
			expect(run(["abcd", "abcdefgh"], splitAt(text, cut))).toBe("fin ***");
		}
	});

	test("un patrón completo dentro de bytes retenidos, no al inicio, se enmascara en flush", () => {
		const output = run(["bcde", "abcdbcde99"], [encoder.encode("zzabcdbcde")]);
		expect(output).toBe("zzabcd***");
	});
});

describe("variantes base64", () => {
	const secret = "Zq9!kLm2#pXw8RtYv4Nb?>";
	const bytes = encoder.encode(secret);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	const padded = btoa(binary);
	const unpadded = padded.replace(/=+$/, "");
	const url = unpadded.replace(/\+/g, "-").replace(/\//g, "_");

	test("base64 sin padding y base64url se enmascaran", () => {
		expect(padded).not.toBe(unpadded);
		expect(url).not.toBe(unpadded);
		for (const variant of [padded, unpadded, url]) {
			expect(run([secret], [encoder.encode(`x ${variant} y`)])).toBe("x *** y");
		}
	});
});

describe("flush por inactividad", () => {
	const secret = "Zq9!kLm2#pXw8RtYv4Nb";

	function controlled() {
		let push!: (value: Uint8Array) => void;
		let close!: () => void;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				push = (value) => controller.enqueue(value);
				close = () => controller.close();
			},
		});
		return { stream, push, close };
	}
	const sink = () => {
		const chunks: string[] = [];
		return { target: { write: (chunk: string | Uint8Array) => (chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)), true) }, text: () => chunks.join("") };
	};
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	test("lo retenido sale tal cual tras el silencio", async () => {
		const { stream, push, close } = controlled();
		const out = sink();
		const done = pump(stream, [secret], out.target as never, 20);
		push(encoder.encode(`hola ${secret.slice(0, 8)}`));
		await wait(80);
		expect(out.text()).toBe(`hola ${secret.slice(0, 8)}`);
		close();
		await done;
	});

	test("si el siguiente chunk completa el secret antes del flush, se enmascara entero", async () => {
		const { stream, push, close } = controlled();
		const out = sink();
		const done = pump(stream, [secret], out.target as never, 200);
		push(encoder.encode(`hola ${secret.slice(0, 8)}`));
		await wait(20);
		push(encoder.encode(`${secret.slice(8)} fin`));
		close();
		await done;
		expect(out.text()).toBe("hola *** fin");
	});
});
