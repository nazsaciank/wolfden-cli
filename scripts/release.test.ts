import { describe, expect, test } from "bun:test";
import { OWNER_COMMIT_EMAIL } from "./check-public.ts";
import { approvalOutcome, diffAssets, gitIdentityProblems, hashesPrProblems, hostAsset, identEmail, integrityHex, mainSyncPlan, npmProvenanceProblems, npmPurl, parseSha256Sums, pickReleaseRun, setupUsesLine, tagName } from "./release.ts";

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

describe("npmProvenanceProblems", () => {
	const name = "@wolfden-vault/core";
	const version = "1.1.0";
	const commit = "d".repeat(40);
	const digest = "ab".repeat(64);
	const integrity = `sha512-${Buffer.from(digest, "hex").toString("base64")}`;
	const statement = (patch: { repository?: string; path?: string; ref?: string; gitCommit?: string; digest?: string; builder?: string; subject?: string } = {}) => ({
		_type: "https://in-toto.io/Statement/v1",
		subject: [{ name: patch.subject ?? npmPurl(name, version), digest: { sha512: patch.digest ?? digest } }],
		predicateType: "https://slsa.dev/provenance/v1",
		predicate: {
			buildDefinition: {
				buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
				externalParameters: { workflow: { ref: patch.ref ?? "refs/tags/v1.1.0", repository: patch.repository ?? "https://github.com/nazsaciank/wolfden-cli", path: patch.path ?? ".github/workflows/release.yml" } },
				resolvedDependencies: [{ uri: "git+https://github.com/nazsaciank/wolfden-cli@refs/tags/v1.1.0", digest: { gitCommit: patch.gitCommit ?? commit } }],
			},
			runDetails: { builder: { id: patch.builder ?? "https://github.com/actions/runner/github-hosted" } },
		},
	});
	/** Mismo formato que devuelve `dist.attestations.url`: la atestación de publicación de npm y la provenance SLSA en un sobre DSSE. */
	const fixture = (body: unknown) => ({
		attestations: [
			{ predicateType: "https://github.com/npm/attestation/tree/main/specs/publish/v0.1", bundle: { dsseEnvelope: { payload: "e30=", payloadType: "application/vnd.in-toto+json" } } },
			{ predicateType: "https://slsa.dev/provenance/v1", bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(body)).toString("base64"), payloadType: "application/vnd.in-toto+json" } } },
		],
	});
	const problems = (body: unknown) => npmProvenanceProblems(fixture(body), { name, version, integrity, commit });

	test("purl e integrity", () => {
		expect(npmPurl("@wolfden-vault/cli", "1.2.3")).toBe("pkg:npm/%40wolfden-vault/cli@1.2.3");
		expect(integrityHex(integrity)).toBe(digest);
		expect(integrityHex("sha1-abc")).toBe("");
	});
	test("acepta la provenance de este repo, release.yml, el tag y su commit", () => expect(problems(statement())).toEqual([]));
	test("rechaza otro repo, otro workflow, otro ref, otro commit u otro runner", () => {
		for (const patch of [
			{ repository: "https://github.com/alguien/wolfden-cli" },
			{ path: ".github/workflows/otro.yml" },
			{ ref: "refs/heads/main" },
			{ ref: "refs/tags/v1.0.0" },
			{ gitCommit: "e".repeat(40) },
			{ builder: "https://example.com/self-hosted" },
		]) expect(problems(statement(patch))).toHaveLength(1);
	});
	test("rechaza un subject que no es el tarball del registro", () => {
		expect(problems(statement({ digest: "cd".repeat(64) }))).toHaveLength(1);
		expect(problems(statement({ subject: npmPurl("@wolfden-vault/cli", version) }))).toHaveLength(1);
	});
	test("sin provenance SLSA o con payload roto falla", () => {
		expect(npmProvenanceProblems({ attestations: [] }, { name, version, integrity, commit })).toEqual(["no hay provenance SLSA v1"]);
		expect(npmProvenanceProblems({}, { name, version, integrity, commit })).toEqual(["el registro no devolvió atestaciones"]);
		expect(npmProvenanceProblems({ attestations: [{ predicateType: "https://slsa.dev/provenance/v1", bundle: { dsseEnvelope: { payload: Buffer.from("no json").toString("base64") } } }] }, { name, version, integrity, commit })).toEqual(["el payload DSSE no es JSON"]);
	});
});

describe("hashesPrProblems", () => {
	const sums = new Map([
		["wolfden-linux-x64", "a".repeat(64)],
		["wolfden-windows-x64.exe", "b".repeat(64)],
	]);
	const old = { "1.0.0": { "wolfden-linux-x64": "c".repeat(64) } };
	const base = JSON.stringify(old);
	const head = (added: Record<string, string>, rest: Record<string, Record<string, string>> = old) => JSON.stringify({ ...rest, "1.1.0": added });
	const input = { changedFiles: ["setup/versions.json"], baseText: base, headText: head(Object.fromEntries(sums)), version: "1.1.0", releaseSums: sums };

	test("acepta exactamente los hashes del Release, sin tocar nada más", () => expect(hashesPrProblems(input)).toEqual([]));
	test("ignora la entrada SHA256SUMS si viene en el mapa", () => {
		expect(hashesPrProblems({ ...input, releaseSums: new Map([...sums, ["SHA256SUMS", "d".repeat(64)]]) })).toEqual([]);
	});
	test("rechaza un hash distinto, uno de menos o uno de más", () => {
		expect(hashesPrProblems({ ...input, headText: head({ ...Object.fromEntries(sums), "wolfden-linux-x64": "0".repeat(64) }) })).toHaveLength(1);
		expect(hashesPrProblems({ ...input, headText: head({ "wolfden-linux-x64": "a".repeat(64) }) })).toHaveLength(1);
		expect(hashesPrProblems({ ...input, headText: head({ ...Object.fromEntries(sums), "wolfden-extra": "e".repeat(64) }) })).toHaveLength(1);
	});
	test("rechaza tocar otros archivos o cambiar otra versión", () => {
		expect(hashesPrProblems({ ...input, changedFiles: ["setup/versions.json", "setup/verify.sh"] })).toHaveLength(1);
		expect(hashesPrProblems({ ...input, headText: head(Object.fromEntries(sums), { "1.0.0": { "wolfden-linux-x64": "f".repeat(64) } }) })).toEqual(["el PR cambia la versión 1.0.0"]);
		expect(hashesPrProblems({ ...input, headText: head(Object.fromEntries(sums), {}) })).toEqual(["el PR cambia la versión 1.0.0"]);
	});
	test("rechaza una versión que main ya tiene y un JSON roto", () => {
		expect(hashesPrProblems({ ...input, baseText: input.headText })).toContain("main ya tiene la versión 1.1.0");
		expect(hashesPrProblems({ ...input, headText: "{" })).toEqual(["setup/versions.json no es JSON"]);
	});
});

describe("mainSyncPlan", () => {
	test("iguales: nada que hacer", () => expect(mainSyncPlan({ local: "a", remote: "a", remoteIsAncestor: true, ahead: 0 })).toBe("in-sync"));
	test("adelantado por fast-forward: push", () => expect(mainSyncPlan({ local: "b", remote: "a", remoteIsAncestor: true, ahead: 3 })).toBe("push"));
	test("divergido: frena", () => expect(mainSyncPlan({ local: "b", remote: "a", remoteIsAncestor: false, ahead: 2 })).toBe("diverged"));
});

describe("approvalOutcome", () => {
	const job = (status: string, conclusion: string | null) => [{ name: "verify", status: "completed", conclusion: "success" }, { name: "publish", status, conclusion }];
	test("en ejecución o exitoso: aprobada", () => {
		expect(approvalOutcome(job("in_progress", null))).toBe("approved");
		expect(approvalOutcome(job("completed", "success"))).toBe("approved");
	});
	test("cancelado, fallado o todavía esperando: rechazada", () => {
		expect(approvalOutcome(job("completed", "cancelled"))).toBe("rejected");
		expect(approvalOutcome(job("completed", "failure"))).toBe("rejected");
		expect(approvalOutcome(job("waiting", null))).toBe("rejected");
		expect(approvalOutcome([])).toBe("rejected");
	});
});
