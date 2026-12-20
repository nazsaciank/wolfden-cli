import { describe, expect, test } from "bun:test";
import { baseEnv } from "../testing/session.ts";
import { browserCommand, openBrowser } from "./open-browser.ts";

const URL_ = "https://vault.x/link#ABCD2345.key";

describe("browserCommand", () => {
	test("por plataforma", () => {
		expect(browserCommand("darwin", URL_)).toEqual(["open", URL_]);
		expect(browserCommand("win32", URL_)).toEqual(["rundll32", "url.dll,FileProtocolHandler", URL_]);
		expect(browserCommand("linux", URL_, { wsl: true })).toEqual(["wslview", URL_]);
		expect(browserCommand("linux", URL_, { browser: "firefox" })).toEqual(["firefox", URL_]);
		expect(browserCommand("linux", URL_)).toEqual(["xdg-open", URL_]);
	});
	test("BROWSER con espacios o %s se ignora", () => {
		expect(browserCommand("linux", URL_, { browser: "firefox %s" })).toEqual(["xdg-open", URL_]);
		expect(browserCommand("linux", URL_, { browser: "sh -c x" })).toEqual(["xdg-open", URL_]);
	});
});

describe("openBrowser", () => {
	const env = baseEnv();
	test("ok con salida 0", async () => {
		const calls: string[][] = [];
		const result = await openBrowser(URL_, {
			env,
			platform: "darwin",
			spawn: async (cmd) => {
				calls.push(cmd);
				return { code: 0, stdout: "", stderr: "" };
			},
		});
		expect(result.ok).toBe(true);
		expect(calls[0]).toEqual(["open", URL_]);
	});
	test("no tira si el spawn falla o sale distinto de 0", async () => {
		expect((await openBrowser(URL_, { env, platform: "darwin", spawn: async () => Promise.reject(new Error("x")) })).ok).toBe(false);
		expect((await openBrowser(URL_, { env, platform: "darwin", spawn: async () => ({ code: 1, stdout: "", stderr: "" }) })).ok).toBe(false);
	});
});
