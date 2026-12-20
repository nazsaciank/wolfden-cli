import { describe, expect, test } from "bun:test";
import { processEnv } from "@next/env";
import { fakeSession, type FakeItem } from "../fake-session.test-utils.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { runEnv } from "./env.ts";

const ITEMS: FakeItem[] = [
	{ uid: "AAAAAAAAAAAA", group: "Prod", title: "DB", username: "admin", secret: 'linea1\nlinea2 "comillas"' },
	{ uid: "BBBBBBBBBBBB", group: "Prod", title: "Dup", secret: "dup-one-value" },
	{ uid: "CCCCCCCCCCCC", group: "Prod", title: "Dup", secret: "dup-two-value" },
	{ uid: "DDDDDDDDDDDD", group: "Prod", title: "Ctl", secret: "valor\u001b[2Kcon-escape" },
	{ uid: "EEEEEEEEEEEE", group: "Prod", title: "Dollar", secret: "pa$$word-$HOME" },
	{ uid: "FFFFFFFFFFFF", group: "Prod", title: "Cr", secret: "a\rb-valor" },
];

async function setup(file: string | null, isTTY = false) {
	const fake = await fakeSession(ITEMS);
	const out = memoryWriter();
	const err = memoryWriter();
	const deps = { session: fake.session, stdout: out.writer, stderr: err.writer, isTTY, cwd: "/work", readFile: async () => file, githubActions: false };
	return { fake, out, err, deps };
}

describe("env", () => {
	test("en GitHub Actions registra cada valor como máscara por stderr antes de escribir el dotenv", async () => {
		const { out, err, deps } = await setup("DB=wolfden://Prod/DB\nPLAIN=hola");
		expect(await runEnv([], { ...deps, githubActions: true })).toBe(0);
		expect(err.text()).toBe("::add-mask::linea1\n::add-mask::linea2 \"comillas\"\n");
		expect(out.text()).not.toContain("::add-mask::");
	});

	test("sin terminal escribe un dotenv con todas las claves", async () => {
		const { out, deps } = await setup(["DB=wolfden://Prod/DB", "USER=wolfden://AAAAAAAAAAAA#username", "PLAIN=hola", ""].join("\n"));
		expect(await runEnv([], deps)).toBe(0);
		delete process.env.DB;
		delete process.env.USER_X;
		processEnv([{ path: ".env.local", contents: out.text(), env: {} }], "/tmp", { info() {}, error() {} }, true);
		expect((process.env as Record<string, string | undefined>).DB).toBe('linea1\nlinea2 "comillas"');
		expect(out.text()).toContain("USER='admin'");
		expect(out.text()).toContain("PLAIN='hola'");
	});

	test("un valor con $ sale escapado y no se expande", async () => {
		const { out, deps } = await setup("D=wolfden://Prod/Dollar");
		expect(await runEnv([], deps)).toBe(0);
		expect(out.text()).toBe('D="pa\\$\\$word-\\$HOME"\n');
	});

	test("un valor no representable da 4, lista la clave y no imprime nada", async () => {
		const { out, err, deps } = await setup("A=wolfden://Prod/DB\nC=wolfden://Prod/Cr");
		expect(await runEnv([], deps)).toBe(4);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("C → ");
		expect(err.text()).toContain("wolfden run");
		expect(err.text()).not.toContain("valor");
	});

	test("las claves no-referencia pasan por la misma regla", async () => {
		const { out, err, deps } = await setup('PLAIN="a\\rb"');
		expect(await runEnv([], deps)).toBe(4);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("PLAIN → ");
	});

	test("en una terminal con --reveal un valor con ESC no se imprime y sale 2; sin terminal sí", async () => {
		const tty = await setup("C=wolfden://Prod/Ctl", true);
		expect(await runEnv(["--reveal"], tty.deps)).toBe(2);
		expect(tty.out.text()).toBe("");
		expect(tty.err.text()).toContain("archivo o pipe");
		const piped = await setup("C=wolfden://Prod/Ctl", false);
		expect(await runEnv([], piped.deps)).toBe(0);
		expect(piped.out.text()).toContain("\u001b[2K");
	});

	test("en una terminal sin --reveal sale 2 sin tocar la red", async () => {
		const { out, err, deps, fake } = await setup("DB=wolfden://Prod/DB", true);
		expect(await runEnv([], deps)).toBe(2);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("--reveal");
		expect(fake.calls.items).toBe(0);
	});

	test("una referencia ambigua da 4, lista los candidatos y no imprime ningún valor", async () => {
		const { out, err, deps } = await setup(["DB=wolfden://Prod/DB", "D=wolfden://Prod/Dup"].join("\n"));
		expect(await runEnv([], deps)).toBe(4);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("wolfden://Prod/Dup →");
		expect(err.text()).toContain("BBBBBBBBBBBB");
	});

	test("archivo inexistente: código 2 con ayuda", async () => {
		const { deps } = await setup(null);
		const error = await runEnv([], deps).catch((e: unknown) => e as { exitCode: number; message: string });
		expect((error as { exitCode: number }).exitCode).toBe(2);
		expect((error as { message: string }).message).toContain(".env.wolfden");
	});
});
