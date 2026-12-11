import { describe, expect, test } from "bun:test";
import { EXIT } from "./messages.ts";
import { LAST_LOGIN_KEY, normalizeServer, openSession } from "./session.ts";
import { TEST_SERVER, baseEnv, fail, jsonResponse, linkedFixture, memoryKeychain, ok, rejection } from "./testing/session.ts";

describe("normalizeServer", () => {
	test("origen en minúsculas, sin path ni barra final", () => {
		expect(normalizeServer("https://Vault.example.com/")).toBe("https://vault.example.com");
		expect(normalizeServer("https://vault.example.com/algo/mas")).toBe("https://vault.example.com");
		expect(normalizeServer("https://vault.example.com:8443/")).toBe("https://vault.example.com:8443");
	});

	test("rechaza http salvo localhost (código 2)", async () => {
		expect(normalizeServer("http://localhost:3000")).toBe("http://localhost:3000");
		const error = await rejection(Promise.resolve().then(() => normalizeServer("http://vault.example.com")));
		expect(error.exitCode).toBe(EXIT.usage);
	});
});

describe("openSession en laptop", () => {
	test("abre la sesión con la credencial del llavero (último login)", async () => {
		const fx = await linkedFixture();
		const calls: string[] = [];
		const session = await openSession({
			env: baseEnv(),
			keychain: memoryKeychain({ [LAST_LOGIN_KEY]: fx.credential }),
			fetcher: async (url, init) => {
				calls.push(`${url} ${(init.headers as Record<string, string>).Authorization}`);
				return ok(fx.me);
			},
		});
		expect(session.me.machine.uid).toBe(fx.material.machineUid);
		expect(session.identity.ownerKeyId).toBe(fx.owner.publicKeyId);
		expect(calls[0]).toBe(`${TEST_SERVER}/api/v1/me Bearer ${fx.material.access}`);
	});

	test("sin llavero usa WOLFDEN_CREDENTIAL", async () => {
		const fx = await linkedFixture();
		const session = await openSession({ env: baseEnv({ credential: fx.credential }), keychain: memoryKeychain({}, false), fetcher: async () => ok(fx.me) });
		expect(session.server).toBe(TEST_SERVER);
	});

	test("sin credencial: mensaje con `wolfden login` y código 3", async () => {
		const error = await rejection(openSession({ env: baseEnv(), keychain: memoryKeychain() }));
		expect(error.exitCode).toBe(EXIT.credential);
		expect(error.message).toContain("wolfden login");
	});

	test("MACHINE_EXPIRED y MACHINE_REVOKED dan mensajes distintos con código 3", async () => {
		const fx = await linkedFixture();
		const run = (code: string) =>
			rejection(openSession({ env: baseEnv({ credential: fx.credential }), keychain: memoryKeychain({}, false), fetcher: async () => fail(code, 401) }));
		const expired = await run("MACHINE_EXPIRED");
		const revoked = await run("MACHINE_REVOKED");
		expect(expired.exitCode).toBe(EXIT.credential);
		expect(revoked.exitCode).toBe(EXIT.credential);
		expect(expired.message === revoked.message).toBe(false);
	});

	test("CLI_OUTDATED sale con 5 y la versión mínima", async () => {
		const fx = await linkedFixture();
		const error = await rejection(
			openSession({
				env: baseEnv({ credential: fx.credential }),
				keychain: memoryKeychain({}, false),
				fetcher: async () => fail("CLI_OUTDATED", 426, { minVersion: "9.9.9" }),
			}),
		);
		expect(error.exitCode).toBe(EXIT.outdated);
		expect(error.message).toContain("9.9.9");
	});

	test("si la clave de la cuenta cambió (pin) pide volver a vincular, código 3", async () => {
		const fx = await linkedFixture("otra-clave-de-dueno");
		const error = await rejection(openSession({ env: baseEnv({ credential: fx.credential }), keychain: memoryKeychain({}, false), fetcher: async () => ok(fx.me) }));
		expect(error.exitCode).toBe(EXIT.credential);
		expect(error.message).toContain("wolfden login");
	});

	test("el id del pin con OTRA pública del dueño también pide volver a vincular, código 3", async () => {
		const fx = await linkedFixture();
		const impostor = await linkedFixture();
		const me = { ...fx.me, owner: { ...fx.me.owner, publicKey: impostor.owner.publicKey } };
		const error = await rejection(openSession({ env: baseEnv({ credential: fx.credential }), keychain: memoryKeychain({}, false), fetcher: async () => ok(me) }));
		expect(error.exitCode).toBe(EXIT.credential);
		expect(error.message).toContain("wolfden login");
	});
});

describe("openSession en CI", () => {
	const ciEnv = (fx: Awaited<ReturnType<typeof linkedFixture>>, overrides = {}) =>
		baseEnv({
			githubActions: true,
			key: fx.keyHalf,
			server: "https://Vault.example.com/",
			oidcRequestUrl: "https://actions.example/token?api-version=2.0",
			oidcRequestToken: "request-token",
			...overrides,
		});

	test("pide el JWT con la audience normalizada, lo cambia por wfd_tok_ y abre sesión sin tocar el llavero", async () => {
		const fx = await linkedFixture();
		const keychain = memoryKeychain();
		const oidcUrls: string[] = [];
		const bearers: (string | undefined)[] = [];
		const session = await openSession({
			env: ciEnv(fx),
			keychain,
			oidcFetcher: async (url) => {
				oidcUrls.push(url);
				return jsonResponse({ value: "jwt-de-actions" });
			},
			fetcher: async (url, init) => {
				bearers.push((init.headers as Record<string, string>).Authorization);
				if (url.endsWith("/auth/oidc")) {
					expect(JSON.parse(init.body as string)).toEqual({ machineUid: fx.material.machineUid, jwt: "jwt-de-actions" });
					return ok({ token: "wfd_tok_abc", expiresAt: "2027-01-01T00:00:00.000Z" });
				}
				return ok(fx.me);
			},
		});
		expect(new URL(oidcUrls[0]).searchParams.get("audience")).toBe("https://vault.example.com");
		expect(oidcUrls[0]).toContain("audience=https%3A%2F%2Fvault.example.com");
		expect(bearers).toEqual([undefined, "Bearer wfd_tok_abc"]);
		expect(session.server).toBe("https://vault.example.com");
		expect(keychain.store.size).toBe(0);
	});

	test("las dos grafías del server piden la misma audience", async () => {
		const fx = await linkedFixture();
		const audiences: string[] = [];
		for (const server of ["https://Vault.example.com/", "https://vault.example.com"]) {
			await openSession({
				env: ciEnv(fx, { server }),
				oidcFetcher: async (url) => {
					audiences.push(new URL(url).searchParams.get("audience") ?? "");
					return jsonResponse({ value: "jwt" });
				},
				fetcher: async (url) => (url.endsWith("/auth/oidc") ? ok({ token: "wfd_tok_a", expiresAt: "x" }) : ok(fx.me)),
			});
		}
		expect(audiences[0]).toBe(audiences[1]);
	});

	test("sin id-token: write nombra el permiso y sale con 3", async () => {
		const fx = await linkedFixture();
		const error = await rejection(openSession({ env: ciEnv(fx, { oidcRequestUrl: null, oidcRequestToken: null }) }));
		expect(error.exitCode).toBe(EXIT.credential);
		expect(error.message).toContain("id-token: write");
	});

	test("un server sin https es error de uso (2)", async () => {
		const fx = await linkedFixture();
		const error = await rejection(openSession({ env: ciEnv(fx, { server: "http://vault.example.com" }) }));
		expect(error.exitCode).toBe(EXIT.usage);
	});

	test("OIDC_CLAIMS_MISMATCH explica los tres eventos permitidos", async () => {
		const fx = await linkedFixture();
		const error = await rejection(
			openSession({
				env: ciEnv(fx),
				oidcFetcher: async () => jsonResponse({ value: "jwt" }),
				fetcher: async () => fail("OIDC_CLAIMS_MISMATCH", 403),
			}),
		);
		expect(error.exitCode).toBe(EXIT.credential);
		expect(error.message).toContain("workflow_dispatch");
	});

	test("el mensaje de error nunca incluye la mitad de llave", async () => {
		const fx = await linkedFixture();
		const error = await rejection(openSession({ env: ciEnv(fx, { oidcRequestUrl: null }) }));
		expect(error.message.includes(fx.keyHalf)).toBe(false);
	});
});
