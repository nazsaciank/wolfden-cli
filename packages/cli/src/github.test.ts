import { describe, expect, test } from "bun:test";
import { parseGitRemote, resolveRepoIds, setRepoSecret, type SpawnFn } from "./github.ts";
import { jsonResponse, rejection } from "./testing/session.ts";

const noGh: SpawnFn = async () => {
	throw new Error("ENOENT");
};

describe("parseGitRemote", () => {
	test("ssh y https, con y sin .git", () => {
		expect(parseGitRemote("git@github.com:o/r.git")).toBe("o/r");
		expect(parseGitRemote("https://github.com/o/r")).toBe("o/r");
		expect(parseGitRemote("https://github.com/o/r.git")).toBe("o/r");
		expect(parseGitRemote("https://github.com/o/mi.repo.git\n")).toBe("o/mi.repo");
	});

	test("otro host da null", () => {
		expect(parseGitRemote("git@gitlab.com:o/r.git")).toBeNull();
		expect(parseGitRemote("https://example.com/o/r")).toBeNull();
	});
});

describe("resolveRepoIds", () => {
	test("con --repo-id y --owner-id no consulta nada", async () => {
		const ids = await resolveRepoIds("o/r", { spawn: noGh, fetcher: async () => jsonResponse({}, 500), ids: { repositoryId: "10", repositoryOwnerId: "20" } });
		expect(ids).toEqual({ repositoryId: "10", repositoryOwnerId: "20" });
	});

	test("ids explícitos incompletos o no numéricos son error de uso", async () => {
		expect((await rejection(resolveRepoIds("o/r", { spawn: noGh, ids: { repositoryId: "10", repositoryOwnerId: null } }))).exitCode).toBe(2);
		expect((await rejection(resolveRepoIds("o/r", { spawn: noGh, ids: { repositoryId: "x1", repositoryOwnerId: "2" } }))).exitCode).toBe(2);
	});

	test("con gh usa `gh api repos/o/r`", async () => {
		const calls: string[][] = [];
		const spawn: SpawnFn = async (cmd) => {
			calls.push(cmd);
			if (cmd[1] === "--version") return { code: 0, stdout: "gh 2", stderr: "" };
			return { code: 0, stdout: JSON.stringify({ id: 111, owner: { id: 222 } }), stderr: "" };
		};
		const ids = await resolveRepoIds("o/r", { spawn, fetcher: async () => jsonResponse({}, 500) });
		expect(ids).toEqual({ repositoryId: "111", repositoryOwnerId: "222" });
		expect(calls[1]).toEqual(["gh", "api", "repos/o/r"]);
	});

	test("sin gh y repo público usa la API pública", async () => {
		const urls: string[] = [];
		const ids = await resolveRepoIds("o/r", {
			spawn: noGh,
			fetcher: async (url) => {
				urls.push(url);
				return jsonResponse({ id: 5, owner: { id: 6 } });
			},
		});
		expect(ids).toEqual({ repositoryId: "5", repositoryOwnerId: "6" });
		expect(urls[0]).toBe("https://api.github.com/repos/o/r");
	});

	test("repo privado sin gh falla con instrucciones (no adivina ids)", async () => {
		const error = await rejection(resolveRepoIds("o/r", { spawn: noGh, fetcher: async () => jsonResponse({ message: "Not Found" }, 404) }));
		expect(error.message).toContain("gh");
		expect(error.message).toContain("--repo-id");
		expect(error.message).toContain("--owner-id");
	});
});

describe("setRepoSecret", () => {
	test("el valor viaja por stdin, nunca en argv", async () => {
		const seen: { cmd: string[]; stdin?: string }[] = [];
		const ok = await setRepoSecret("o/r", "WOLFDEN_KEY", "wfd_key_valor", {
			spawn: async (cmd, options) => {
				seen.push({ cmd, stdin: options?.stdin });
				return { code: 0, stdout: "", stderr: "" };
			},
		});
		expect(ok).toBe(true);
		expect(seen[0].cmd).toEqual(["gh", "secret", "set", "WOLFDEN_KEY", "--repo", "o/r"]);
		expect(seen[0].stdin).toBe("wfd_key_valor");
		expect(seen[0].cmd.join(" ").includes("wfd_key_valor")).toBe(false);
	});

	test("gh que falla devuelve false", async () => {
		expect(await setRepoSecret("o/r", "X", "v", { spawn: async () => ({ code: 1, stdout: "", stderr: "no" }) })).toBe(false);
	});
});
