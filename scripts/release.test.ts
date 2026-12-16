import { describe, expect, test } from "bun:test";
import { OWNER_COMMIT_EMAIL } from "./check-public.ts";
import { diffAssets, gitIdentityProblems, hostAsset, identEmail, parseSha256Sums, pickReleaseRun, setupUsesLine, tagName } from "./release.ts";

const hash = "a".repeat(64);

describe("tagName", () => {
	test("antepone v", () => expect(tagName("1.1.0")).toBe("v1.1.0"));
});

describe("parseSha256Sums", () => {
	test("devuelve el mapa archivo -> hash", () => {
		const map = parseSha256Sums(`${hash}  wolfden-linux-x64\n${"b".repeat(64)}  wolfden-windows-x64.exe\n`);
		expect(map.get("wolfden-linux-x64")).toBe(hash);
		expect(map.size).toBe(2);
	});
	test("rechaza líneas mal formadas y archivos vacíos", () => {
		expect(() => parseSha256Sums(`${hash} wolfden-linux-x64`)).toThrow();
		expect(() => parseSha256Sums("zzz  archivo")).toThrow();
		expect(() => parseSha256Sums("\n")).toThrow();
	});
});

describe("pickReleaseRun", () => {
	const runs = [
		{ databaseId: 1, headSha: "abc", headBranch: "v1.1.0", event: "push" },
		{ databaseId: 3, headSha: "abc", headBranch: "v1.1.0", event: "push" },
		{ databaseId: 4, headSha: "def", headBranch: "v1.1.0", event: "push" },
		{ databaseId: 5, headSha: "abc", headBranch: "v1.2.0", event: "push" },
		{ databaseId: 6, headSha: "abc", headBranch: "v1.1.0", event: "workflow_dispatch" },
	];
	test("elige la más nueva del tag y el commit", () => expect(pickReleaseRun(runs, "v1.1.0", "abc")?.databaseId).toBe(3));
	test("descarta otros commits", () => expect(pickReleaseRun(runs, "v1.1.0", "zzz")).toBeUndefined());
});

describe("hostAsset", () => {
	test("mapea plataforma y arquitectura", () => {
		expect(hostAsset("darwin", "arm64")).toBe("wolfden-darwin-arm64");
		expect(hostAsset("linux", "x64")).toBe("wolfden-linux-x64");
		expect(hostAsset("win32", "x64")).toBe("wolfden-windows-x64.exe");
		expect(hostAsset("freebsd", "x64")).toBeUndefined();
	});
});

describe("diffAssets / setupUsesLine", () => {
	test("detecta faltantes y sobrantes", () => expect(diffAssets(["a", "x"], ["a", "b"])).toEqual({ missing: ["b"], extra: ["x"] }));
	test("línea de la action", () => expect(setupUsesLine("deadbeef")).toBe("uses: nazsaciank/wolfden-cli/setup@deadbeef"));
});

describe("gitIdentityProblems", () => {
	const ident = (email: string) => `Alguien <${email}> 1797450796 -0300`;
	test("extrae el mail de una identidad de git var", () => {
		expect(identEmail(ident("a@example.com"))).toBe("a@example.com");
		expect(identEmail("sin mail")).toBe("");
	});
	test("acepta sólo el mail público en autor y committer", () => {
		expect(gitIdentityProblems({ GIT_AUTHOR_IDENT: ident(OWNER_COMMIT_EMAIL), GIT_COMMITTER_IDENT: ident(OWNER_COMMIT_EMAIL) })).toEqual([]);
		const problems = gitIdentityProblems({ GIT_AUTHOR_IDENT: ident(OWNER_COMMIT_EMAIL), GIT_COMMITTER_IDENT: ident("otro@example.com") });
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain("GIT_COMMITTER_IDENT");
		expect(gitIdentityProblems({ GIT_AUTHOR_IDENT: "Alguien <> 1 +0000" })).toHaveLength(1);
	});
});
