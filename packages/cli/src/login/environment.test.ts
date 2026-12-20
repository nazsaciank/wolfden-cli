import { describe, expect, test } from "bun:test";
import { baseEnv } from "../testing/session.ts";
import { shouldUseBrowser } from "./environment.ts";

const use = (env: Parameters<typeof baseEnv>[0], platform: NodeJS.Platform, noBrowser = false) => shouldUseBrowser({ env: baseEnv(env), platform, noBrowser });

describe("shouldUseBrowser", () => {
	test("--no-browser lo apaga", () => expect(use({}, "darwin", true)).toBe(false));
	test("SSH lo apaga", () => {
		expect(use({ sshConnection: true }, "darwin")).toBe(false);
		expect(use({ sshTty: true }, "darwin")).toBe(false);
	});
	test("linux sin display ni wayland lo apaga", () => expect(use({}, "linux")).toBe(false));
	test("linux con display o wayland lo permite", () => {
		expect(use({ display: true }, "linux")).toBe(true);
		expect(use({ waylandDisplay: true }, "linux")).toBe(true);
	});
	test("darwin y win32 lo permiten", () => {
		expect(use({}, "darwin")).toBe(true);
		expect(use({}, "win32")).toBe(true);
	});
	test("GitHub Actions lo apaga", () => expect(use({ githubActions: true }, "darwin")).toBe(false));
});
