import { describe, expect, test } from "bun:test";
import { fakeSession, type FakeItem } from "../fake-session.test-utils.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { runRun, type RunSignal, type RunSpawn } from "./run.ts";

const SECRET = "super-secreto-largo-123";
const ITEMS: FakeItem[] = [
	{ uid: "AAAAAAAAAAAA", group: "Prod", title: "DB", secret: SECRET },
	{ uid: "BBBBBBBBBBBB", group: "Prod", title: "Multi", secret: "primera-linea-secreta\nsegunda-linea-secreta" },
	{ uid: "CCCCCCCCCCCC", group: "Prod", title: "Confirma", secret: "x", reason: "confirmOnReveal" },
];

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		},
	});
}

function fakeSpawn(options: { stdout?: string[]; stderr?: string[]; code?: number } = {}) {
	const calls: { cmd: string[]; options: Parameters<RunSpawn>[1] }[] = [];
	const kills: (string | number | undefined)[] = [];
	let finish: (code: number) => void = () => {};
	const hold = options.code === undefined;
	const spawn: RunSpawn = (cmd, spawnOptions) => {
		calls.push({ cmd, options: spawnOptions });
		const exited = hold ? new Promise<number>((resolve) => (finish = resolve)) : Promise.resolve(options.code ?? 0);
		return {
			stdin: null,
			stdout: spawnOptions.stdout === "pipe" ? streamOf(options.stdout ?? []) : null,
			stderr: spawnOptions.stderr === "pipe" ? streamOf(options.stderr ?? []) : null,
			exited,
			kill: (signal) => {
				kills.push(signal);
				finish(130);
			},
			pid: 1,
		};
	};
	return { spawn, calls, kills };
}

async function setup(file: string, extra: Partial<Parameters<typeof runRun>[1]> = {}) {
	const fake = await fakeSession(ITEMS);
	const out = memoryWriter();
	const err = memoryWriter();
	const deps = {
		session: fake.session,
		stdout: out.writer,
		stderr: err.writer,
		isTTY: false,
		cwd: "/work",
		readFile: async () => file,
		environment: { PATH: "/bin" },
		githubActions: false,
		...extra,
	};
	return { fake, out, err, deps };
}

describe("run", () => {
	test("con una referencia fallida no lanza nada, lista ref → motivo y sale 4", async () => {
		const { deps, err } = await setup("A=wolfden://Prod/DB\nB=wolfden://Prod/Confirma\nC=wolfden://Prod/Nope");
		const child = fakeSpawn({ code: 0 });
		expect(await runRun(["--", "echo", "hola"], { ...deps, spawn: child.spawn })).toBe(4);
		expect(child.calls.length).toBe(0);
		expect(err.text()).toContain("wolfden://Prod/Confirma →");
		expect(err.text()).toContain("wolfden://Prod/Nope →");
	});

	test("lanza con el entorno armado y enmascara un secret partido en dos chunks", async () => {
		const { deps, out, err } = await setup("DB=wolfden://Prod/DB\nPLAIN=hola");
		const child = fakeSpawn({ stdout: ["valor: super-secr", "eto-largo-123 fin\n"], stderr: [`error ${SECRET}\n`], code: 7 });
		expect(await runRun(["--", "app", "--version"], { ...deps, spawn: child.spawn })).toBe(7);
		expect(child.calls[0].cmd).toEqual(["app", "--version"]);
		expect(child.calls[0].options.env).toEqual({ PATH: "/bin", DB: SECRET, PLAIN: "hola" });
		expect(child.calls[0].options.stdin).toBe("inherit");
		expect(out.text()).toBe("valor: *** fin\n");
		expect(err.text()).toBe("error ***\n");
	});

	test("--no-mask hereda la salida y avisa antes de lanzar", async () => {
		const { deps, err } = await setup("DB=wolfden://Prod/DB");
		const child = fakeSpawn({ code: 0 });
		expect(await runRun(["--no-mask", "--", "app"], { ...deps, spawn: child.spawn })).toBe(0);
		expect(child.calls[0].options.stdout).toBe("inherit");
		expect(child.calls[0].options.stderr).toBe("inherit");
		expect(err.text()).toContain("--no-mask");
	});

	test("en GitHub Actions emite ::add-mask:: por línea en stderr antes de lanzar, y nada en stdout", async () => {
		const { deps, out, err } = await setup("M=wolfden://Prod/Multi", { githubActions: true });
		let seenBeforeSpawn = "";
		const child = fakeSpawn({ stdout: ["salida del hijo\n"], code: 0 });
		const spawn: RunSpawn = (cmd, options) => {
			seenBeforeSpawn = err.text();
			return child.spawn(cmd, options);
		};
		expect(await runRun(["--", "app"], { ...deps, spawn })).toBe(0);
		expect(seenBeforeSpawn).toBe("::add-mask::primera-linea-secreta\n::add-mask::segunda-linea-secreta\n");
		expect(out.text()).toBe("salida del hijo\n");
	});

	test("en Actions con stderr a un archivo no emite ::add-mask:: y avisa; el hijo corre igual", async () => {
		const { deps, err } = await setup("M=wolfden://Prod/Multi", { githubActions: true, stderrIsFile: () => true });
		const child = fakeSpawn({ code: 0 });
		expect(await runRun(["--", "app"], { ...deps, spawn: child.spawn })).toBe(0);
		expect(child.calls.length).toBe(1);
		expect(err.text()).not.toContain("::add-mask::");
		expect(err.text()).toContain("stderr va a un archivo");
	});

	test("en Actions con stderr que no es archivo emite ::add-mask:: como siempre", async () => {
		const { deps, err } = await setup("DB=wolfden://Prod/DB", { githubActions: true, stderrIsFile: () => false });
		await runRun(["--", "app"], { ...deps, spawn: fakeSpawn({ code: 0 }).spawn });
		expect(err.text()).toBe(`::add-mask::${SECRET}\n`);
	});

	test("fuera de Actions no avisa ni emite máscaras aunque stderr sea un archivo", async () => {
		const { deps, err } = await setup("DB=wolfden://Prod/DB", { stderrIsFile: () => true });
		await runRun(["--", "app"], { ...deps, spawn: fakeSpawn({ code: 0 }).spawn });
		expect(err.text()).toBe("");
	});

	test("un error propio anuncia `wolfden:` y el código del hijo no agrega nada", async () => {
		const failed = await setup("C=wolfden://Prod/Nope");
		expect(await runRun(["--", "x"], { ...failed.deps, spawn: fakeSpawn({ code: 0 }).spawn })).toBe(4);
		expect(
			failed.err
				.text()
				.split("\n")
				.some((line) => line.startsWith("wolfden: ")),
		).toBe(true);

		const ok = await setup("PLAIN=hola");
		expect(await runRun(["--", "x"], { ...ok.deps, spawn: fakeSpawn({ code: 3 }).spawn })).toBe(3);
		expect(ok.err.text()).not.toContain("wolfden:");
	});

	function signalHarness() {
		const handlers = new Map<string, () => void>();
		const onSignal = (signal: RunSignal, handler: () => void) => {
			handlers.set(signal, handler);
			return () => handlers.delete(signal);
		};
		return { handlers, onSignal };
	}

	test("sin terminal reenvía SIGINT al hijo, propaga su código y suelta los handlers", async () => {
		const { deps } = await setup("DB=wolfden://Prod/DB");
		const child = fakeSpawn();
		const { handlers, onSignal } = signalHarness();
		const pending = runRun(["--", "app"], { ...deps, spawn: child.spawn, onSignal, interactive: false });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect([...handlers.keys()].sort()).toEqual(["SIGHUP", "SIGINT", "SIGQUIT", "SIGTERM"]);
		handlers.get("SIGINT")?.();
		expect(await pending).toBe(130);
		expect(child.kills).toEqual(["SIGINT"]);
		expect(handlers.size).toBe(0);
	});

	test("con terminal no reenvía SIGINT ni SIGQUIT (el hijo ya los recibe por el grupo), pero sí SIGTERM y SIGHUP", async () => {
		const { deps } = await setup("DB=wolfden://Prod/DB");
		const child = fakeSpawn();
		const { handlers, onSignal } = signalHarness();
		const pending = runRun(["--", "app"], { ...deps, spawn: child.spawn, onSignal, interactive: true });
		await new Promise((resolve) => setTimeout(resolve, 20));
		handlers.get("SIGINT")?.();
		handlers.get("SIGQUIT")?.();
		expect(child.kills).toEqual([]);
		handlers.get("SIGHUP")?.();
		expect(child.kills).toEqual(["SIGHUP"]);
		expect(await pending).toBe(130);
		expect(handlers.size).toBe(0);

		const second = fakeSpawn();
		const again = signalHarness();
		const pendingTerm = runRun(["--", "app"], { ...deps, spawn: second.spawn, onSignal: again.onSignal, interactive: true });
		await new Promise((resolve) => setTimeout(resolve, 20));
		again.handlers.get("SIGTERM")?.();
		expect(await pendingTerm).toBe(130);
		expect(second.kills).toEqual(["SIGTERM"]);
	});

	test("el hijo no hereda la credencial del CLI pero sí el resto del entorno, y si la imprime sale enmascarada", async () => {
		const credential = "wfd_cred_credencial-de-la-maquina-1234";
		const key = "wfd_key_mitad-de-llave-5678";
		const { deps, out, err } = await setup("DB=wolfden://Prod/DB", {
			githubActions: true,
			environment: {
				PATH: "/bin",
				WOLFDEN_CREDENTIAL: credential,
				WOLFDEN_KEY: key,
				WOLFDEN_SERVER: "https://v.example.com",
				OTRA: "wfd_tok_corto-1234",
				ACTIONS_ID_TOKEN_REQUEST_URL: "https://t",
			},
		});
		const child = fakeSpawn({ stdout: [`cred=${credential} key=${key}\n`], code: 0 });
		expect(await runRun(["--", "app"], { ...deps, spawn: child.spawn })).toBe(0);
		expect(child.calls[0].options.env).toEqual({ PATH: "/bin", WOLFDEN_SERVER: "https://v.example.com", ACTIONS_ID_TOKEN_REQUEST_URL: "https://t", DB: SECRET });
		expect(out.text()).toBe("cred=*** key=***\n");
		// La credencial heredada no se registra como máscara del runner: sólo los valores entregados, y por stderr.
		expect(err.text()).toBe(`::add-mask::${SECRET}\n`);
		expect(err.text()).not.toContain(credential);
		expect(err.text()).not.toContain(key);
	});

	test("un .env.wolfden que define WOLFDEN_KEY o WOLFDEN_CREDENTIAL sale 2 sin lanzar", async () => {
		for (const name of ["WOLFDEN_KEY", "WOLFDEN_CREDENTIAL"]) {
			const { deps } = await setup(`${name}=wolfden://Prod/DB`);
			const child = fakeSpawn({ code: 0 });
			const error = await runRun(["--", "app"], { ...deps, spawn: child.spawn }).catch((e: unknown) => e as { exitCode: number; message: string });
			expect((error as { exitCode: number }).exitCode).toBe(2);
			expect((error as { message: string }).message).toContain(name);
			expect(child.calls.length).toBe(0);
		}
	});

	test("un valor con NUL sale 4 sin lanzar (el entorno lo truncaría)", async () => {
		const fake = await fakeSession([{ uid: "NNNNNNNNNNNN", group: "Prod", title: "Nul", secret: "ab\u0000cd" }]);
		const err = memoryWriter();
		const child = fakeSpawn({ code: 0 });
		const code = await runRun(["--", "app"], {
			session: fake.session,
			stdout: memoryWriter().writer,
			stderr: err.writer,
			isTTY: false,
			cwd: "/work",
			readFile: async () => "X=wolfden://Prod/Nul",
			environment: { PATH: "/bin" },
			githubActions: false,
			spawn: child.spawn,
		});
		expect(code).toBe(4);
		expect(child.calls.length).toBe(0);
		expect(err.text()).toContain("X → ");
		expect(err.text()).not.toContain("ab");
	});

	test("sin -- o sin comando sale 2", async () => {
		const { deps } = await setup("DB=wolfden://Prod/DB");
		const first = await runRun([], deps).catch((e: unknown) => e as { exitCode: number });
		const second = await runRun(["--"], deps).catch((e: unknown) => e as { exitCode: number });
		expect((first as { exitCode: number }).exitCode).toBe(2);
		expect((second as { exitCode: number }).exitCode).toBe(2);
	});
});
