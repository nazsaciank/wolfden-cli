import { describe, expect, test } from "bun:test";
import { CLI_VERSION } from "../version.ts";
import { parseCredential, parseKeyHalf } from "@wolfden-vault/core/protocol/credential";
import { LINK_CODE_TTL_MS, LINK_POLL_INTERVAL_MS } from "@wolfden-vault/core/protocol/constants";
import type { LinkStatusResult } from "@wolfden-vault/core/protocol/api";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { SpawnFn } from "../github.ts";
import { LAST_LOGIN_KEY } from "../session.ts";
import { createLinkMaterial } from "../core/machine-keys.ts";
import { SAVED_RETRY_WINDOW_MS } from "../login/confirm-saved.ts";
import { TEST_SERVER, baseEnv, linkedFixture, fail, memoryKeychain, ok, rejection } from "../testing/session.ts";
import { runLogin } from "./login.ts";

async function makeOwner() {
	const pair = await generateUserKeyPair();
	return { uid: "OWNEROWNER01", name: "Dueño", publicKey: toBase64Url(pair.publicKeyRaw), publicKeyId: await publicKeyId(pair.publicKeyRaw) };
}

type Scenario = {
	statuses?: ("pending" | "approved" | "authorized" | "denied" | "denied-key" | "expired")[];
	browserLogin?: boolean;
	confirmFails?: boolean;
	startFailures?: number;
	machineUidOverride?: string;
	/** Respuesta al intento `n` (desde 1) de `saved`; `undefined` deja la respuesta normal. */
	onSaved?: (attempt: number) => Response | "network" | undefined;
	me?: () => Response;
};

async function harness(scenario: Scenario = {}) {
	const owner = await makeOwner();
	const bodies: Record<string, unknown>[] = [];
	const bearers: (string | undefined)[] = [];
	let polls = 0;
	let starts = 0;
	const statuses = scenario.statuses ?? ["pending", "approved"];
	let inits = 0;
	const confirms: string[] = [];
	const startAuth: (string | undefined)[] = [];
	const events: string[] = [];
	const meBearers: (string | undefined)[] = [];
	let savedAttempts = 0;
	const fetcher = async (url: string, init: RequestInit) => {
		if (url.endsWith("/me")) {
			meBearers.push((init.headers as Record<string, string>).Authorization);
			return scenario.me ? scenario.me() : fail("NOT_FOUND", 404);
		}
		if (url.endsWith("/link/init")) {
			const machineUid = `INITUID${String(++inits).padStart(5, "0")}`;
			return ok({ machineUid, linkToken: `tok-${machineUid}`, expiresAt: "2099-01-01T00:00:00.000Z", ...(scenario.browserLogin ? { browserLogin: true } : {}) });
		}
		if (url.endsWith("/link/confirm")) {
			const outcome = JSON.parse(init.body as string).outcome as string;
			confirms.push(outcome);
			events.push(`confirm:${outcome}`);
			if (scenario.confirmFails) return fail("MACHINE_LINK_INVALID", 409);
			if (outcome === "saved" && scenario.onSaved) {
				const override = scenario.onSaved(++savedAttempts);
				if (override === "network") throw new Error("ECONNRESET");
				if (override) return override;
			}
			const last = bodies[bodies.length - 1];
			return ok(
				outcome === "saved"
					? { outcome, machine: { uid: last.machineUid, name: last.name, kind: last.kind, expiresAt: "2027-03-04T00:00:00.000Z" }, itemCount: 1, groupCount: 2 }
					: { outcome },
			);
		}
		if (url.endsWith("/link/start")) {
			starts++;
			startAuth.push((init.headers as Record<string, string>).Authorization);
			const parsed = JSON.parse(init.body as string);
			expect(parsed.machineUid).toBeUndefined();
			const body = { ...parsed, machineUid: (parsed.linkToken as string).slice(4) };
			bodies.push(body);
			if (starts <= (scenario.startFailures ?? 0)) return fail("MACHINE_LINK_INVALID", 409);
			return ok({ machineUid: body.machineUid, code: "ABCD-2345", expiresAt: "2099-01-01T00:00:00.000Z" });
		}
		bearers.push((init.headers as Record<string, string>).Authorization);
		const status = statuses[Math.min(polls++, statuses.length - 1)];
		const last = bodies[bodies.length - 1];
		const result: LinkStatusResult =
			status === "denied-key"
				? { status: "denied", reason: "keyMismatch" }
				: status === "approved" || status === "authorized"
					? {
							status,
							machine: {
								uid: scenario.machineUidOverride ?? (last.machineUid as string),
								name: last.name as string,
								kind: last.kind as "laptop" | "github",
								expiresAt: "2027-03-04T00:00:00.000Z",
							},
							owner,
						}
					: { status };
		return ok(result);
	};
	const lines: string[] = [];
	return {
		owner,
		bodies,
		bearers,
		confirms,
		startAuth,
		events,
		meBearers,
		fetcher,
		lines,
		out: (line: string) => lines.push(line),
		sleep: async () => {},
		polls: () => polls,
	};
}

const ghSpawn =
	(log: { cmd: string[]; stdin?: string }[]): SpawnFn =>
	async (cmd, options) => {
		log.push({ cmd, stdin: options?.stdin });
		if (cmd[0] === "git") return { code: 0, stdout: "git@github.com:acme/app.git\n", stderr: "" };
		if (cmd[1] === "--version") return { code: 0, stdout: "gh", stderr: "" };
		if (cmd[1] === "api") return { code: 0, stdout: JSON.stringify({ id: 11, owner: { id: 22 } }), stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};

const noTools: SpawnFn = async () => {
	throw new Error("ENOENT");
};

describe("login laptop", () => {
	test("muestra código y huella, espera la aprobación y guarda la credencial en el llavero con la huella del dueño pineada", async () => {
		const h = await harness();
		const keychain = memoryKeychain();
		await runLogin(["--server", TEST_SERVER, "--name", "mi-laptop"], { env: baseEnv(), keychain, fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools });

		expect(h.lines.some((line) => line.includes("ABCD-2345"))).toBe(true);
		expect(h.lines.filter((line) => /Huella/.test(line)).length).toBe(2);
		expect(h.lines.some((line) => line.includes("Máquina vinculada: mi-laptop"))).toBe(true);
		expect(h.polls()).toBe(2);
		expect(h.bearers[0]?.startsWith("Bearer wfd_acc_")).toBe(true);
		expect(h.bodies[0].kind).toBe("laptop");
		expect(h.bodies[0].cliVersion).toBe(CLI_VERSION);

		const stored = keychain.store.get("vault.example.com");
		expect(stored).toBeDefined();
		expect(keychain.store.get(LAST_LOGIN_KEY)).toBe(stored);
		const credential = parseCredential(stored!)!;
		expect(credential.ownerUid).toBe(h.owner.uid);
		const half = await parseKeyHalf(credential.key);
		expect(half?.ownerKeyId).toBe(h.owner.publicKeyId);
		expect(half?.machineUid).toBe(h.bodies[0].machineUid as string);
	});

	test("sin llavero imprime una sola vez WOLFDEN_CREDENTIAL y no escribe archivos", async () => {
		const h = await harness();
		await runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain: memoryKeychain({}, false), fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools });
		const printed = h.lines.filter((line) => line.startsWith("WOLFDEN_CREDENTIAL=wfd_cred_"));
		expect(printed.length).toBe(1);
		expect(parseCredential(printed[0].slice("WOLFDEN_CREDENTIAL=".length))).not.toBeNull();
	});

	test("si falla sólo el puntero @last no imprime la credencial: pide WOLFDEN_SERVER", async () => {
		const h = await harness();
		const keychain = memoryKeychain();
		const save = keychain.save;
		keychain.save = async (host, value) => (host === LAST_LOGIN_KEY ? { ok: false, reason: "unavailable" } : save(host, value));
		await runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain, fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools });
		const text = h.lines.join("\n");
		expect(keychain.store.has("vault.example.com")).toBe(true);
		expect(text).toContain("Credencial guardada");
		expect(text).toContain(`WOLFDEN_SERVER=${TEST_SERVER}`);
		expect(text).not.toContain("wfd_cred_");
	});

	test("denegada: error 1 'rechazada en la web'", async () => {
		const h = await harness({ statuses: ["pending", "denied"] });
		const error = await rejection(
			runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain: memoryKeychain(), fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools }),
		);
		expect(error.exitCode).toBe(1);
		expect(error.message).toContain("rechazada en la web");
	});

	test("vencida: error 1 'el código venció'", async () => {
		const h = await harness({ statuses: ["expired"] });
		const error = await rejection(
			runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain: memoryKeychain(), fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools }),
		);
		expect(error.exitCode).toBe(1);
		expect(error.message).toContain("venció");
	});

	test("un expiresAt lejano del server no hace sondear más que la vida de un código", async () => {
		const h = await harness({ statuses: ["pending"] });
		let t = 0;
		const error = await rejection(
			runLogin(["--server", TEST_SERVER], {
				env: baseEnv(),
				keychain: memoryKeychain(),
				fetcher: h.fetcher,
				now: () => t,
				sleep: async (ms) => void (t += ms),
				out: h.out,
				spawn: noTools,
			}),
		);
		expect(error.message).toContain("venció");
		expect(t <= LINK_CODE_TTL_MS + LINK_POLL_INTERVAL_MS).toBe(true);
	});

	test("un error de red suelto en el sondeo se reintenta; varios seguidos cortan", async () => {
		const h = await harness();
		let failures = 1;
		const flaky = async (url: string, init: RequestInit) => {
			if (url.endsWith("/link/status") && failures-- > 0) throw new Error("ECONNRESET");
			return h.fetcher(url, init);
		};
		const keychain = memoryKeychain();
		await runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain, fetcher: flaky, sleep: h.sleep, out: h.out, spawn: noTools });
		expect(keychain.store.size).toBe(2);

		const down = await harness({ statuses: ["pending"] });
		const alwaysDown = async (url: string, init: RequestInit) => {
			if (url.endsWith("/link/status")) throw new Error("ECONNRESET");
			return down.fetcher(url, init);
		};
		const error = await rejection(
			runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain: memoryKeychain(), fetcher: alwaysDown, sleep: down.sleep, out: down.out, spawn: noTools }),
		);
		expect(error.message).toContain("No se pudo conectar");
	});

	test("colisión 409: pide un link/init nuevo y reintenta una vez", async () => {
		const h = await harness({ startFailures: 1 });
		await runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain: memoryKeychain(), fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools });
		expect(h.bodies.length).toBe(2);
		expect(h.bodies[0].machineUid === h.bodies[1].machineUid).toBe(false);
	});

	test("si el server aprueba otra máquina no guarda nada", async () => {
		const h = await harness({ machineUidOverride: "OTRAMAQUINA1" });
		const keychain = memoryKeychain();
		const error = await rejection(runLogin(["--server", TEST_SERVER], { env: baseEnv(), keychain, fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools }));
		expect(error.exitCode).toBe(1);
		expect(keychain.store.size).toBe(0);
	});

	test("sin servidor conocido es error de uso (2)", async () => {
		const h = await harness();
		const error = await rejection(runLogin([], { env: baseEnv(), keychain: memoryKeychain(), fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: noTools }));
		expect(error.exitCode).toBe(2);
	});
});

describe("login --github", () => {
	test("con gh: detecta el remote, resuelve ids y sube sólo la mitad de llave por stdin", async () => {
		const h = await harness();
		const log: { cmd: string[]; stdin?: string }[] = [];
		const keychain = memoryKeychain();
		await runLogin(["--github", "--server", TEST_SERVER], { env: baseEnv(), keychain, fetcher: h.fetcher, sleep: h.sleep, out: h.out, spawn: ghSpawn(log) });

		expect(h.bodies[0].kind).toBe("github");
		expect(h.bodies[0].name).toBe("github:acme/app");
		expect(h.bodies[0].github).toEqual({ repository: "acme/app", repositoryId: "11", repositoryOwnerId: "22" });

		const set = log.find((entry) => entry.cmd[1] === "secret");
		expect(set?.cmd).toEqual(["gh", "secret", "set", "WOLFDEN_KEY", "--repo", "acme/app"]);
		expect(set?.stdin?.startsWith("wfd_key_")).toBe(true);
		expect(log.some((entry) => entry.cmd.join(" ").includes("wfd_key_"))).toBe(false);
		expect(h.lines.join("\n").includes(set!.stdin!)).toBe(false);
		expect(keychain.store.size).toBe(0);
	});

	test("sin gh: muestra la mitad una vez con el link a la página de secrets", async () => {
		const h = await harness();
		await runLogin(["--github", "--repo", "acme/app", "--repo-id", "11", "--owner-id", "22", "--server", TEST_SERVER], {
			env: baseEnv(),
			keychain: memoryKeychain(),
			fetcher: h.fetcher,
			sleep: h.sleep,
			out: h.out,
			spawn: noTools,
		});
		const text = h.lines.join("\n");
		expect(text).toContain("https://github.com/acme/app/settings/secrets/actions");
		expect(h.lines.filter((line) => line.startsWith("WOLFDEN_KEY=wfd_key_")).length).toBe(1);
		expect(text).not.toContain("wfd_acc_");
	});

	test("repo privado sin gh y sin ids a mano falla antes de pedir el código", async () => {
		const h = await harness();
		const error = await rejection(
			runLogin(["--github", "--repo", "acme/app", "--server", TEST_SERVER], {
				env: baseEnv(),
				keychain: memoryKeychain(),
				fetcher: async () => fail("X", 404),
				sleep: h.sleep,
				out: h.out,
				spawn: noTools,
			}),
		);
		expect(error.message).toContain("--repo-id");
		expect(h.bodies.length).toBe(0);
	});

	test("un repo largo recorta el nombre por defecto a 60 caracteres", async () => {
		const h = await harness();
		const repo = "my-organization/my-very-long-infrastructure-repository-name-x";
		await runLogin(["--github", "--repo", repo, "--repo-id", "11", "--owner-id", "22", "--server", TEST_SERVER], {
			env: baseEnv(),
			keychain: memoryKeychain(),
			fetcher: h.fetcher,
			sleep: h.sleep,
			out: h.out,
			spawn: noTools,
		});
		expect(`github:${repo}`.length > 60).toBe(true);
		expect(h.bodies[0].name).toBe(`github:${repo}`.slice(0, 60));
	});

	test("--name de más de 60 caracteres es error de uso antes de pedir el código", async () => {
		const h = await harness();
		const error = await rejection(
			runLogin(["--name", "x".repeat(61), "--server", TEST_SERVER], {
				env: baseEnv(),
				keychain: memoryKeychain(),
				fetcher: h.fetcher,
				sleep: h.sleep,
				out: h.out,
				spawn: noTools,
			}),
		);
		expect(error.exitCode).toBe(2);
		expect(error.message).toContain("--name");
		expect(h.bodies.length).toBe(0);
	});

	test("--repo-id sin --owner-id es error de uso", async () => {
		const h = await harness();
		const error = await rejection(
			runLogin(["--github", "--repo", "a/b", "--repo-id", "1", "--server", TEST_SERVER], {
				env: baseEnv(),
				keychain: memoryKeychain(),
				fetcher: h.fetcher,
				out: h.out,
				spawn: noTools,
			}),
		);
		expect(error.exitCode).toBe(2);
	});
});

function fakeCallback(ownerKeyId: string | null) {
	const state = { stopped: 0, input: null as { server: string; state: string; machineUid: string } | null };
	const server = {
		port: 45678,
		result: new Promise<{ ownerKeyId: string }>(() => {}),
		waitFor: async () => (ownerKeyId ? { ownerKeyId } : null),
		stop: () => void state.stopped++,
	};
	return { state, start: (input: { server: string; state: string; machineUid: string }) => ((state.input = input), server) };
}

describe("login por navegador", () => {
	const common = (h: Awaited<ReturnType<typeof harness>>, extra: Record<string, unknown> = {}) => ({
		env: baseEnv(),
		fetcher: h.fetcher,
		sleep: h.sleep,
		out: h.out,
		spawn: noTools,
		platform: "darwin" as const,
		...extra,
	});

	test("abre el navegador con el link correcto y un callback coincidente no pide comparar huellas", async () => {
		const h = await harness({ browserLogin: true, statuses: ["authorized"] });
		const cb = fakeCallback(h.owner.publicKeyId);
		const opened: string[] = [];
		const keychain = memoryKeychain();
		const save = keychain.save;
		keychain.save = async (host, value) => (h.events.push("save"), save(host, value));
		await runLogin(
			["--server", TEST_SERVER, "--name", "mi-laptop"],
			common(h, { keychain, startCallbackServer: cb.start, openBrowser: async (url: string) => (opened.push(url), { ok: true }) }),
		);

		expect(opened.length).toBe(1);
		expect(opened[0].startsWith(`${TEST_SERVER}/link#ABCD2345.`)).toBe(true);
		expect(opened[0].endsWith(`.45678.${cb.state.input!.state}`)).toBe(true);
		const text = h.lines.join("\n");
		expect(text).not.toContain("Huella de la clave de tu cuenta");
		expect(text).toContain("/link#ABCD2345.");
		expect(text).not.toContain(cb.state.input!.state);
		expect(h.events).toEqual(["save", "save", "confirm:saved"]);
		expect(h.lines.some((line) => line === "Máquina vinculada: mi-laptop. 1 item en 2 grupos. Vence el 2027-03-04. Credencial guardada en el llavero del sistema.")).toBe(true);
		expect(cb.state.stopped).toBe(1);
	});

	test("--no-browser no abre ni levanta servidor", async () => {
		const h = await harness({ browserLogin: true });
		let started = 0;
		await runLogin(
			["--server", TEST_SERVER, "--no-browser"],
			common(h, {
				keychain: memoryKeychain(),
				startCallbackServer: () => (started++, fakeCallback(null).start({ server: "", state: "", machineUid: "" })),
				openBrowser: async () => (started++, { ok: true }),
			}),
		);
		expect(started).toBe(0);
	});

	test("un server sin browserLogin sigue el flujo con código sin servidor local", async () => {
		const h = await harness();
		let started = 0;
		await runLogin(
			["--server", TEST_SERVER],
			common(h, { keychain: memoryKeychain(), startCallbackServer: () => (started++, null as never), openBrowser: async () => (started++, { ok: true }) }),
		);
		expect(started).toBe(0);
		expect(h.confirms).toEqual([]);
	});

	test("si el navegador no se pudo abrir sigue e imprime el link y el código", async () => {
		const h = await harness({ browserLogin: true, statuses: ["authorized"] });
		const cb = fakeCallback(h.owner.publicKeyId);
		await runLogin(["--server", TEST_SERVER], common(h, { keychain: memoryKeychain(), startCallbackServer: cb.start, openBrowser: async () => ({ ok: false }) }));
		const text = h.lines.join("\n");
		expect(text).toContain("No se pudo abrir el navegador");
		expect(text).toContain("ABCD-2345");
	});

	test("callback con otro owner: aborted, nada guardado y error de credencial", async () => {
		const h = await harness({ browserLogin: true, statuses: ["authorized"] });
		const cb = fakeCallback("A".repeat(22));
		const keychain = memoryKeychain();
		const error = await rejection(runLogin(["--server", TEST_SERVER], common(h, { keychain, startCallbackServer: cb.start, openBrowser: async () => ({ ok: true }) })));
		expect(error.exitCode).toBe(3);
		expect(error.message).toContain("La clave no coincide: no se vinculó, volvé a correr wolfden login");
		expect(h.confirms).toEqual(["aborted"]);
		expect(keychain.store.size).toBe(0);
		expect(cb.state.stopped).toBe(1);
	});

	test("sin callback en el plazo muestra la huella del dueño para comparar", async () => {
		const h = await harness({ browserLogin: true, statuses: ["authorized"] });
		const cb = fakeCallback(null);
		await runLogin(
			["--server", TEST_SERVER],
			common(h, { keychain: memoryKeychain(), startCallbackServer: cb.start, openBrowser: async () => ({ ok: true }), callbackGraceMs: 5 }),
		);
		const text = h.lines.join("\n");
		expect(text).toContain("Huella de la clave de tu cuenta");
		expect(text).toContain("Compará esta huella con la de /vault/security");
		expect(h.confirms).toEqual(["saved"]);
	});

	test("denied con keyMismatch dice que la clave no coincidió; denied solo, que fue rechazada", async () => {
		const a = await harness({ statuses: ["denied-key"] });
		const errorA = await rejection(runLogin(["--server", TEST_SERVER], common(a, { keychain: memoryKeychain() })));
		expect(errorA.message).toContain("La clave no coincidió en la web");
		const b = await harness({ statuses: ["denied"] });
		const errorB = await rejection(runLogin(["--server", TEST_SERVER], common(b, { keychain: memoryKeychain() })));
		expect(errorB.message).toContain("rechazada");
	});

	test("una credencial previa avisa y manda su mitad de acceso sólo como Bearer de link/start", async () => {
		const h = await harness();
		const previous = (await linkedFixture()).credential;
		const keychain = memoryKeychain({ "vault.example.com": previous });
		await runLogin(["--server", TEST_SERVER], common(h, { keychain }));
		const access = parseCredential(previous)!.access;
		expect(h.startAuth[0]).toBe(`Bearer ${access}`);
		const text = h.lines.join("\n");
		expect(text).toContain("Ya hay una credencial guardada");
		expect(text).not.toContain(access);
	});

	test("un fallo al guardar manda aborted y relanza", async () => {
		const h = await harness({ statuses: ["authorized"] });
		const keychain = memoryKeychain();
		keychain.save = async () => {
			throw new Error("boom");
		};
		await rejection(runLogin(["--server", TEST_SERVER], common(h, { keychain })));
		expect(h.confirms).toEqual(["aborted"]);
	});

	test("si falla link/confirm borra lo guardado y sale con error 1", async () => {
		const h = await harness({ statuses: ["authorized"], confirmFails: true });
		const keychain = memoryKeychain();
		const error = await rejection(runLogin(["--server", TEST_SERVER], common(h, { keychain })));
		expect(error.exitCode).toBe(1);
		expect(keychain.store.size).toBe(0);
	});

	test("--github con fallo de confirmación avisa que el secret no sirve", async () => {
		const h = await harness({ statuses: ["authorized"], confirmFails: true });
		const log: { cmd: string[]; stdin?: string }[] = [];
		const error = await rejection(runLogin(["--github", "--server", TEST_SERVER], common(h, { keychain: memoryKeychain(), spawn: ghSpawn(log) })));
		expect(error.exitCode).toBe(1);
		expect(h.lines.join("\n")).toContain("no sirve");
	});

	test("keySecret queda en ceros tras el éxito y tras un error", async () => {
		const secrets: Uint8Array[] = [];
		const wrap = (real: typeof createLinkMaterial) => async (uid: string) => {
			const material = await real(uid);
			secrets.push(material.keySecret);
			return material;
		};
		const ok1 = await harness({ statuses: ["authorized"] });
		await runLogin(["--server", TEST_SERVER], common(ok1, { keychain: memoryKeychain(), createMaterial: wrap(createLinkMaterial) }));
		const bad = await harness({ statuses: ["denied"] });
		await rejection(runLogin(["--server", TEST_SERVER], common(bad, { keychain: memoryKeychain(), createMaterial: wrap(createLinkMaterial) })));
		expect(secrets.length).toBe(2);
		for (const secret of secrets) expect(secret.every((byte) => byte === 0)).toBe(true);
	});

	test("approved (server viejo) no confirma", async () => {
		const h = await harness({ statuses: ["approved"] });
		await runLogin(["--server", TEST_SERVER], common(h, { keychain: memoryKeychain() }));
		expect(h.confirms).toEqual([]);
	});
});

describe("confirmación del vínculo (saved)", () => {
	/** Reloj falso: `sleep` adelanta el tiempo y registra cada espera. */
	const fakeClock = () => {
		const clock = { t: 0, sleeps: [] as number[] };
		return { clock, now: () => clock.t, sleep: async (ms: number) => void (clock.sleeps.push(ms), (clock.t += ms)) };
	};
	const run = (h: Awaited<ReturnType<typeof harness>>, keychain: ReturnType<typeof memoryKeychain>, clock = fakeClock()) =>
		runLogin(["--server", TEST_SERVER, "--name", "mi-laptop"], {
			env: baseEnv(),
			keychain,
			fetcher: h.fetcher,
			sleep: clock.sleep,
			now: clock.now,
			out: h.out,
			spawn: noTools,
		});

	test("una respuesta perdida se reintenta y el 200 deja la credencial nueva", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: (attempt) => (attempt === 1 ? "network" : undefined) });
		const keychain = memoryKeychain();
		await run(h, keychain);
		expect(h.confirms).toEqual(["saved", "saved"]);
		expect(parseCredential(keychain.store.get("vault.example.com")!)?.machineUid).toBe(h.bodies[0].machineUid as string);
		expect(h.lines.some((line) => line.startsWith("Máquina vinculada: mi-laptop. 1 item en 2 grupos."))).toBe(true);
	});

	test("un 429 espera al menos retryAfterMs antes de reintentar", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: (attempt) => (attempt === 1 ? fail("RATE_LIMITED", 429, { retryAfterMs: 7_000 }) : undefined) });
		const clock = fakeClock();
		await run(h, memoryKeychain(), clock);
		expect(h.confirms).toEqual(["saved", "saved"]);
		expect(clock.clock.sleeps.length).toBe(1);
		expect(clock.clock.sleeps[0] >= 7_000).toBe(true);
	});

	test("5xx hasta agotar los reintentos: conserva la credencial nueva, no manda aborted y pide revisar /vault/security", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: () => fail("INTERNAL_SERVER_ERROR", 500) });
		const previous = (await linkedFixture()).credential;
		const keychain = memoryKeychain({ "vault.example.com": previous, [LAST_LOGIN_KEY]: previous });
		const clock = fakeClock();
		const error = await rejection(run(h, keychain, clock));
		expect(error.exitCode).toBe(1);
		expect(error.message).toContain("/vault/security > Máquinas");
		expect(h.confirms.length > 2).toBe(true);
		expect(h.confirms.every((outcome) => outcome === "saved")).toBe(true);
		expect(clock.clock.t <= SAVED_RETRY_WINDOW_MS).toBe(true);
		const kept = keychain.store.get("vault.example.com")!;
		expect(kept === previous).toBe(false);
		expect(parseCredential(kept)?.machineUid).toBe(h.bodies[0].machineUid as string);
		expect(keychain.store.get(LAST_LOGIN_KEY)).toBe(kept);
		expect(h.meBearers.length).toBe(0);
	});

	test("409 MACHINE_LINK_INVALID es definitivo: borra la nueva y devuelve la anterior sin consultarla", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: () => fail("MACHINE_LINK_INVALID", 409) });
		const previous = (await linkedFixture()).credential;
		const keychain = memoryKeychain({ "vault.example.com": previous, [LAST_LOGIN_KEY]: previous });
		const error = await rejection(run(h, keychain));
		expect(error.exitCode).toBe(1);
		expect(h.confirms).toEqual(["saved"]);
		expect(keychain.store.get("vault.example.com")).toBe(previous);
		expect(keychain.store.get(LAST_LOGIN_KEY)).toBe(previous);
		expect(h.lines.join("\n")).toContain("Se restauró la credencial anterior");
		expect(h.meBearers.length).toBe(0);
	});

	test("401 MACHINE_REVOKED deshace y comprueba la anterior con /me: si fue revocada pide volver a vincular", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: () => fail("MACHINE_REVOKED", 401), me: () => fail("MACHINE_REVOKED", 401) });
		const previous = (await linkedFixture()).credential;
		const keychain = memoryKeychain({ "vault.example.com": previous });
		const error = await rejection(run(h, keychain));
		expect(error.exitCode).toBe(1);
		expect(error.message).toContain("volvé a correr `wolfden login`");
		expect(h.confirms).toEqual(["saved"]);
		expect(keychain.store.get("vault.example.com")).toBe(previous);
		expect(keychain.store.has(LAST_LOGIN_KEY)).toBe(false);
		expect(h.meBearers).toEqual([`Bearer ${parseCredential(previous)!.access}`]);
		expect(h.lines.join("\n")).toContain("La credencial anterior ya no sirve");
	});

	test("401 MACHINE_AUTH_INVALID sin credencial anterior deja el llavero vacío", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: () => fail("MACHINE_AUTH_INVALID", 401) });
		const keychain = memoryKeychain();
		const error = await rejection(run(h, keychain));
		expect(error.exitCode).toBe(1);
		expect(keychain.store.size).toBe(0);
		expect(h.meBearers.length).toBe(0);
	});

	test("426: corta sin reintentar, pide actualizar y conserva la credencial nueva", async () => {
		const h = await harness({ statuses: ["authorized"], onSaved: () => fail("CLI_OUTDATED", 426, { minVersion: "1.3.0" }) });
		const keychain = memoryKeychain();
		const error = await rejection(run(h, keychain));
		expect(error.exitCode).toBe(5);
		expect(error.message).toContain("1.3.0");
		expect(h.confirms).toEqual(["saved"]);
		expect(parseCredential(keychain.store.get("vault.example.com")!)?.machineUid).toBe(h.bodies[0].machineUid as string);
		expect(h.lines.join("\n")).toContain("/vault/security > Máquinas");
	});
});
