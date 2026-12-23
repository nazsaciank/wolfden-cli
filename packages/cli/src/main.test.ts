import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeChunk } from "./commands/run.ts";

const MAIN = fileURLToPath(new URL("./main.ts", import.meta.url));
const BYTES = 2_000_000;

/** Lanza el CLI real con un lector que arranca tarde: si el CLI sale con `process.exit`, lo que quedó en el buffer del pipe se pierde. */
async function runWithSlowReader(args: string[], cwd: string, delayMs: number): Promise<{ code: number; bytes: number }> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string" && key !== "GITHUB_ACTIONS") env[key] = value;
	const child = Bun.spawn([process.execPath, MAIN, ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
	await new Promise((resolve) => setTimeout(resolve, delayMs));
	let bytes = 0;
	const reader = child.stdout!.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value?.length ?? 0;
	}
	return { code: await child.exited, bytes };
}

describe("main", () => {
	test("no llama a process.exit: fija process.exitCode", async () => {
		const source = await readFile(MAIN, "utf8");
		expect(/process\.exit\s*\(/.test(source)).toBe(false);
		expect(source).toContain("process.exitCode = await main(");
	});

	test("run entrega toda la salida del hijo a un pipe lento y propaga el código", async () => {
		const dir = await mkdtemp(join(tmpdir(), "wolfden-main-"));
		try {
			await writeFile(join(dir, ".env.wolfden"), "PLAIN=hola\n");
			const script = `process.stdout.write("x".repeat(${BYTES}), () => process.exit(3))`;
			const result = await runWithSlowReader(["run", "--", process.execPath, "-e", script], dir, 700);
			expect(result.bytes).toBe(BYTES);
			expect(result.code).toBe(3);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 20_000);
});

describe("errores propios", () => {
	async function stderrOf(args: string[]): Promise<{ code: number; text: string }> {
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (typeof value === "string" && key !== "GITHUB_ACTIONS") env[key] = value;
		const child = Bun.spawn([process.execPath, MAIN, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const [text, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
		return { code, text };
	}

	test("un comando inexistente anuncia `wolfden:` y sale 1/2 según corresponda", async () => {
		const result = await stderrOf(["nada"]);
		expect(result.text.startsWith("wolfden: ")).toBe(true);
		expect(result.code).toBe(2);
	});

	test("run sin comando (error de uso) anuncia `wolfden:`", async () => {
		const result = await stderrOf(["run"]);
		expect(result.text.startsWith("wolfden: ")).toBe(true);
		expect(result.code).toBe(2);
	});

	test("la ayuda lista rotate, set y runs, y documenta --allow-weak", async () => {
		const child = Bun.spawn([process.execPath, MAIN, "help"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const text = await new Response(child.stdout).text();
		for (const line of ["rotate <item>", "set <item>", "runs [item] [--json]", "--allow-weak"]) expect(text).toContain(line);
	});

	test("rotate, set y runs despachan: sin item son error de uso, no comando desconocido", async () => {
		for (const command of ["rotate", "set"]) {
			const result = await stderrOf([command]);
			expect(result.code).toBe(2);
			expect(result.text).toContain("Uso: wolfden");
		}
	});

	test("la ayuda explica el código de salida de run", async () => {
		const child = Bun.spawn([process.execPath, MAIN, "run", "--help"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const text = await new Response(child.stdout).text();
		expect(text).toContain("código del comando");
		expect(text).toContain("wolfden:");
	});
});

describe("writeChunk", () => {
	test("si write devuelve false espera drain antes de seguir", async () => {
		let drain: () => void = () => {};
		const target = { write: () => false, once: (_event: "drain", listener: () => void) => (drain = listener) };
		let done = false;
		const pending = writeChunk(target, new Uint8Array([1])).then(() => (done = true));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(done).toBe(false);
		drain();
		await pending;
		expect(done).toBe(true);
	});

	test("un writer sin once no se cuelga", async () => {
		await writeChunk({ write: () => false }, new Uint8Array([1]));
	});
});
