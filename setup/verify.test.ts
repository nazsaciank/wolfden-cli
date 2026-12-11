import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "verify.sh");
const ASSET = "wolfden-linux-x64";
let dir = "";
let binary = "";
let versions = "";
let hash = "";

const verify = async (version: string, asset: string, file = binary) => {
	const proc = Bun.spawn(["bash", SCRIPT, file, version, asset, versions], { stdout: "pipe", stderr: "pipe" });
	const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
	return { code, stderr };
};

beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "wolfden-verify-"));
	binary = join(dir, ASSET);
	await writeFile(binary, "binario falso");
	hash = createHash("sha256").update("binario falso").digest("hex");
	versions = join(dir, "versions.json");
	await writeFile(versions, JSON.stringify({ "1.1.0": { [ASSET]: hash, "wolfden-darwin-x64": "0".repeat(64) } }));
});

afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("verify.sh", () => {
	test("sale 0 cuando el hash coincide", async () => {
		expect((await verify("1.1.0", ASSET)).code).toBe(0);
	});

	test("falla con mensaje claro cuando el hash difiere", async () => {
		const res = await verify("1.1.0", "wolfden-darwin-x64");
		expect(res.code).not.toBe(0);
		expect(res.stderr).toContain("no coincide");
	});

	test("falla cuando la versión no está", async () => {
		const res = await verify("9.9.9", ASSET);
		expect(res.code).not.toBe(0);
		expect(res.stderr).toContain("no está en versions.json");
	});

	test("falla cuando el asset no está", async () => {
		const res = await verify("1.1.0", "wolfden-linux-arm64");
		expect(res.code).not.toBe(0);
		expect(res.stderr).toContain("asset");
	});

	test("un versions.json vacío no deja instalar nada", async () => {
		await writeFile(versions, "{}");
		expect((await verify("1.1.0", ASSET)).code).not.toBe(0);
	});
});
