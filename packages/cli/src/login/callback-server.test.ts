import { afterEach, describe, expect, test } from "bun:test";
import { startCallbackServer, type CallbackServer } from "./callback-server.ts";

const SERVER = "https://vault.example.com";
const STATE = "s".repeat(43);
const OWNER = "o".repeat(22);
let active: CallbackServer | null = null;

function start(): CallbackServer {
	active = startCallbackServer({ server: SERVER, state: STATE, machineUid: "MACHINEUID01" });
	return active;
}
const call = (port: number, path: string, init: RequestInit & { host?: string } = {}) =>
	fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual", ...init, headers: init.host ? { Host: init.host } : undefined });

afterEach(() => {
	active?.stop();
	active = null;
});

describe("startCallbackServer", () => {
	test("callback válido redirige a /link/done y resuelve", async () => {
		const server = start();
		expect(server.port).toBeGreaterThan(0);
		const response = await call(server.port, `/callback?state=${STATE}&owner=${OWNER}`);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(`${SERVER}/link/done#MACHINEUID01`);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(await server.result).toEqual({ ownerKeyId: OWNER });
	});

	test("un segundo callback válido da 410", async () => {
		const server = start();
		await call(server.port, `/callback?state=${STATE}&owner=${OWNER}`);
		expect((await call(server.port, `/callback?state=${STATE}&owner=${OWNER}`)).status).toBe(410);
	});

	test("state incorrecto da 400 y no consume", async () => {
		const server = start();
		expect((await call(server.port, `/callback?state=${"x".repeat(43)}&owner=${OWNER}`)).status).toBe(400);
		expect((await call(server.port, `/callback?state=corto&owner=${OWNER}`)).status).toBe(400);
		expect(await server.waitFor(20)).toBeNull();
		expect((await call(server.port, `/callback?state=${STATE}&owner=${OWNER}`)).status).toBe(302);
	});

	test("owner malformado da 400 sin consumir", async () => {
		const server = start();
		expect((await call(server.port, `/callback?state=${STATE}&owner=corto`)).status).toBe(400);
		expect((await call(server.port, `/callback?state=${STATE}&owner=${OWNER}`)).status).toBe(302);
	});

	test("Host distinto, método y ruta incorrectos", async () => {
		const server = start();
		const path = `/callback?state=${STATE}&owner=${OWNER}`;
		expect((await call(server.port, path, { host: `localhost:${server.port}` })).status).toBe(400);
		expect((await call(server.port, path, { host: "evil.com" })).status).toBe(400);
		expect((await call(server.port, path, { method: "POST" })).status).toBe(405);
		expect((await call(server.port, "/otra")).status).toBe(404);
		expect(await server.waitFor(20)).toBeNull();
	});

	test("waitFor devuelve null sin callback y stop es idempotente", async () => {
		const server = start();
		expect(await server.waitFor(20)).toBeNull();
		server.stop();
		server.stop();
	});
});
