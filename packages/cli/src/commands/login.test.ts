import { describe, expect, test } from "bun:test";
import { CLI_VERSION } from "../version.ts";
import { parseCredential, parseKeyHalf } from "@wolfden-vault/core/protocol/credential";
import { LINK_CODE_TTL_MS, LINK_POLL_INTERVAL_MS } from "@wolfden-vault/core/protocol/constants";
import type { LinkStatusResult } from "@wolfden-vault/core/protocol/api";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { SpawnFn } from "../github.ts";
import { LAST_LOGIN_KEY } from "../session.ts";
import { TEST_SERVER, baseEnv, fail, memoryKeychain, ok, rejection } from "../testing/session.ts";
import { runLogin } from "./login.ts";

async function makeOwner() {
	const pair = await generateUserKeyPair();
	return { uid: "OWNEROWNER01", name: "Dueño", publicKey: toBase64Url(pair.publicKeyRaw), publicKeyId: await publicKeyId(pair.publicKeyRaw) };
}

type Scenario = {
	statuses?: ("pending" | "approved" | "denied" | "expired")[];
	startFailures?: number;
	machineUidOverride?: string;
};

async function harness(scenario: Scenario = {}) {
	const owner = await makeOwner();
	const bodies: Record<string, unknown>[] = [];
	const bearers: (string | undefined)[] = [];
	let polls = 0;
	let starts = 0;
	const statuses = scenario.statuses ?? ["pending", "approved"];
	let inits = 0;
	const fetcher = async (url: string, init: RequestInit) => {
		if (url.endsWith("/link/init")) {
			const machineUid = `INITUID${String(++inits).padStart(5, "0")}`;
			return ok({ machineUid, linkToken: `tok-${machineUid}`, expiresAt: "2099-01-01T00:00:00.000Z" });
		}
		if (url.endsWith("/link/start")) {
			starts++;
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
			status === "approved"
				? {
						status: "approved",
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
	return { owner, bodies, bearers, fetcher, lines, out: (line: string) => lines.push(line), sleep: async () => {}, polls: () => polls };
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
