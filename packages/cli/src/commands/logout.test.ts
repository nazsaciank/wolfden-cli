import { describe, expect, test } from "bun:test";
import { LAST_LOGIN_KEY } from "../session.ts";
import { baseEnv, linkedFixture, memoryKeychain } from "../testing/session.ts";
import { runLogout } from "./logout.ts";

function capture() {
	const lines: string[] = [];
	return { lines, out: (line: string) => lines.push(line), text: () => lines.join("\n") };
}

describe("logout", () => {
	test("con credencial en el llavero la borra y lo dice", async () => {
		const { credential } = await linkedFixture();
		const keychain = memoryKeychain({ "vault.example.com": credential, [LAST_LOGIN_KEY]: credential });
		const c = capture();
		await runLogout([], { env: baseEnv(), keychain, out: c.out });
		expect(keychain.store.size).toBe(0);
		expect(c.text()).toContain("Credencial borrada");
	});

	test("sin nada guardado no dice que borró", async () => {
		const c = capture();
		await runLogout([], { env: baseEnv(), keychain: memoryKeychain(), out: c.out });
		expect(c.text()).not.toContain("Credencial borrada");
		expect(c.text()).toContain("No había credencial guardada");
	});

	test("sin llavero y con WOLFDEN_CREDENTIAL avisa que sigue en el entorno", async () => {
		const { credential } = await linkedFixture();
		const c = capture();
		await runLogout([], { env: baseEnv({ credential }), keychain: memoryKeychain({}, false), out: c.out });
		expect(c.text()).not.toContain("Credencial borrada");
		expect(c.text()).toContain("No hay llavero disponible");
		expect(c.text()).toContain("WOLFDEN_CREDENTIAL sigue definida");
		expect(c.text()).not.toContain(credential);
	});
});
