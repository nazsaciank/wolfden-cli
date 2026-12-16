import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NPM_VERSION } from "./npm-bootstrap";

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const WORKFLOWS = [".github/workflows/release.yml", ".github/workflows/ci.yml", ".github/workflows/cli-runners.yml"];
const release = read(".github/workflows/release.yml");
const publishScript = read("scripts/publish-packages.ts");

/** Texto de un job de nivel superior (desde `  <job>:` hasta el siguiente job). */
function job(text: string, name: string): string {
	const start = text.search(new RegExp(`^  ${name}:$`, "m"));
	if (start < 0) throw new Error(`no existe el job ${name}`);
	const rest = text.slice(start + 1);
	const next = rest.search(/^  [\w-]+:$/m);
	return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

describe("workflows", () => {
	test("toda uses: no local está pineada por SHA de 40 caracteres", () => {
		for (const file of WORKFLOWS) {
			const uses = [...read(file).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]!).filter((u) => !u.startsWith("./"));
			expect(uses.length).toBeGreaterThan(0);
			for (const u of uses) expect(u, `${file}: ${u}`).toMatch(/@[0-9a-f]{40}$/);
		}
	});

	test("release.yml arranca con permissions vacíos y se dispara sólo por tag", () => {
		expect(release).toMatch(/^permissions: \{\}$/m);
		expect(release).toMatch(/tags: \["v\*"\]/);
	});

	test("verify exige que el tag apunte a un commit de main antes de compilar", () => {
		const verify = job(release, "verify");
		expect(verify).toContain('git merge-base --is-ancestor "$GITHUB_SHA" FETCH_HEAD');
		expect(verify.indexOf("merge-base --is-ancestor")).toBeLessThan(verify.indexOf("bun install"));
	});

	test("environment: release sólo en publish", () => {
		expect(release.match(/environment: release/g)).toHaveLength(1);
		expect(job(release, "publish")).toContain("environment: release");
	});

	test("id-token: write sólo en build y publish", () => {
		expect(release.match(/id-token: write/g)).toHaveLength(2);
		expect(job(release, "build")).toContain("id-token: write");
		expect(job(release, "publish")).toContain("id-token: write");
	});

	test("publish usa publish-packages.ts, instala y compila", () => {
		const publish = job(release, "publish");
		expect(publish).toContain("scripts/publish-packages.ts");
		expect(publish).toContain("bun install --frozen-lockfile");
		expect(publish).toContain("bun run build");
	});

	test("nada de bun publish ni tokens de npm", () => {
		for (const text of [release, publishScript]) expect(text).not.toMatch(/bun publish|NPM_TOKEN|NODE_AUTH_TOKEN/);
		expect(publishScript).toContain("npm publish");
	});

	test("una sola versión de npm: la de npm:bootstrap", () => {
		const pinned = WORKFLOWS.flatMap((file) => [...read(file).matchAll(/NPM_VERSION:\s*"([^"]+)"/g)].map((m) => m[1]));
		expect(pinned.length).toBeGreaterThanOrEqual(2);
		for (const version of pinned) expect(version).toBe(NPM_VERSION);
		for (const file of WORKFLOWS) expect(read(file)).not.toMatch(/npm@[0-9]/);
	});

	test("ningún workflow usa pull_request_target", () => {
		for (const file of WORKFLOWS) expect(read(file)).not.toMatch(/^\s*pull_request_target:/m);
	});

	test("la atestación cubre SHA256SUMS y el job de hashes abre la rama setup-hashes/", () => {
		expect(release.match(/subject-checksums/g)).toHaveLength(1);
		expect(release).toContain("setup-hashes/");
		expect(release).toContain("update-setup-hashes");
	});

	test("ci.yml ensaya la publicación y lintea workflows", () => {
		const ci = read(".github/workflows/ci.yml");
		expect(ci).toContain("publish-dry-run:");
		expect(ci).toContain("publish-packages.ts --dry-run");
		expect(ci).toContain("bun run lint:workflows");
	});
});
