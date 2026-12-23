import { describe, expect, test } from "bun:test";
import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { readValueFromStdin, SET_VALUE_MAX_LENGTH, type RawTerminal } from "./read-value.ts";

function pipe(text: string) {
	return { isTTY: false, stderr: memoryWriter().writer, readAll: async () => text };
}

/** Terminal falsa: cada línea del guion se entrega como un chunk de teclas al pedir la lectura. */
function fakeTerminal(lines: string[], options: { throwOnResume?: boolean } = {}) {
	const modes: boolean[] = [];
	let listener: ((chunk: string) => void) | null = null;
	let index = 0;
	const terminal: RawTerminal = {
		setRawMode: (enabled) => void modes.push(enabled),
		setEncoding: () => undefined,
		resume: () => {
			if (options.throwOnResume) throw new Error("boom");
			const line = lines[index++];
			queueMicrotask(() => listener?.(line));
		},
		pause: () => undefined,
		on: (_event, fn) => void (listener = fn),
		off: () => void (listener = null),
	};
	return { terminal, modes };
}

describe("readValueFromStdin sin terminal", () => {
	test("quita un único salto final", async () => {
		expect(await readValueFromStdin(pipe("abc\n"))).toBe("abc");
		expect(await readValueFromStdin(pipe("abc\r\n"))).toBe("abc");
		expect(await readValueFromStdin(pipe("a\nb\n"))).toBe("a\nb");
	});

	test("vacío es error de uso", async () => {
		const error = await readValueFromStdin(pipe("")).catch((e) => e);
		expect(error).toBeInstanceOf(CliError);
		expect(error.exitCode).toBe(EXIT.usage);
		expect(error.message).toBe(MESSAGES.setValueEmpty);
		expect((await readValueFromStdin(pipe("\n")).catch((e) => e)).message).toBe(MESSAGES.setValueEmpty);
	});

	test("más del tope es error de uso", async () => {
		const error = await readValueFromStdin(pipe("x".repeat(SET_VALUE_MAX_LENGTH + 1))).catch((e) => e);
		expect(error.exitCode).toBe(EXIT.usage);
		expect(await readValueFromStdin(pipe("x".repeat(SET_VALUE_MAX_LENGTH)))).toHaveLength(SET_VALUE_MAX_LENGTH);
	});
});

describe("readValueFromStdin con terminal", () => {
	test("dos lecturas iguales devuelven el valor sin eco", async () => {
		const { terminal, modes } = fakeTerminal(["secrex\u007ft\r", "secret\r"]);
		const err = memoryWriter();
		const value = await readValueFromStdin({ isTTY: true, stderr: err.writer, readAll: async () => "", terminal });
		expect(value).toBe("secret");
		expect(modes).toEqual([true, false, true, false]);
		expect(err.text()).not.toContain("secret");
	});

	test("distintas: no coinciden", async () => {
		const { terminal, modes } = fakeTerminal(["uno\r", "dos\r"]);
		const error = await readValueFromStdin({ isTTY: true, stderr: memoryWriter().writer, readAll: async () => "", terminal }).catch((e) => e);
		expect(error.message).toBe(MESSAGES.setValueMismatch);
		expect(error.exitCode).toBe(EXIT.usage);
		expect(modes.at(-1)).toBe(false);
	});

	test("Ctrl-C aborta y restaura el modo", async () => {
		const { terminal, modes } = fakeTerminal(["ab\u0003"]);
		const error = await readValueFromStdin({ isTTY: true, stderr: memoryWriter().writer, readAll: async () => "", terminal }).catch((e) => e);
		expect(error.message).toBe(MESSAGES.setValueAborted);
		expect(modes).toEqual([true, false]);
	});

	test("restaura el modo aunque la terminal falle", async () => {
		const { terminal, modes } = fakeTerminal([], { throwOnResume: true });
		await readValueFromStdin({ isTTY: true, stderr: memoryWriter().writer, readAll: async () => "", terminal }).catch(() => undefined);
		expect(modes).toEqual([true, false]);
	});
});
