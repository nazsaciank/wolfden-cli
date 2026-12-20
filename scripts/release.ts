import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_VERSION } from "../packages/cli/src/version.ts";
import { expectedAssets, fileName, TARGETS } from "./build-binaries.ts";
import { OWNER_COMMIT_EMAIL } from "./check-public.ts";
import { checkPrecondition, confirm, hasCommand, parseFlags, printSummary, recordUnexpectedError, runStep, sh, waitFor, type StepResult } from "./lib/checkpoint.ts";

/**
 * Release por tag en un comando: `bun run release`. Verifica precondiciones, crea y pushea el tag anotado `v<ver>`, espera el workflow, pide
 * (siempre, sin `--yes`) aprobar el environment `release`, verifica lo publicado (npm con atestación, assets, sha256, atestación de GitHub) y
 * ofrece mergear el PR de hashes de la action `setup`. `--dry-run` sólo lee: no crea tag, no pushea, no aprueba, no mergea.
 */

export const REPO = "nazsaciank/wolfden-cli";
export const OWNER_LOGIN = "nazsaciank";
export const WORKFLOW = "release.yml";
export const PACKAGE_NAMES = ["@wolfden-vault/core", "@wolfden-vault/cli"] as const;

export const tagName = (version: string) => `v${version}`;

/** Mapa archivo -> sha256 de un `SHA256SUMS` (`<hash>  <archivo>`). Una línea mal formada tira. */
export function parseSha256Sums(text: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
		if (!match) throw new Error(`línea inválida en SHA256SUMS: '${line}'`);
		map.set(match[2], match[1]);
	}
	if (map.size === 0) throw new Error("SHA256SUMS vacío");
	return map;
}

export interface WorkflowRun {
	databaseId: number;
	headSha: string;
	headBranch?: string;
	event?: string;
	status?: string;
	conclusion?: string | null;
}

/** La corrida de release del tag con el commit local; la más nueva si hay reintentos. Descarta otros commits, otros tags y otros eventos. */
export function pickReleaseRun(runs: WorkflowRun[], tag: string, sha: string): WorkflowRun | undefined {
	return runs
		.filter((run) => run.headSha === sha && (run.headBranch === undefined || run.headBranch === tag) && (run.event === undefined || run.event === "push"))
		.sort((a, b) => b.databaseId - a.databaseId)[0];
}

export type MainSyncPlan = "in-sync" | "push" | "diverged";

/** Qué hacer con `main` frente a `origin/main`: nada, empujar por fast-forward o frenar si divergió. */
export function mainSyncPlan(input: { local: string; remote: string; remoteIsAncestor: boolean; ahead: number }): MainSyncPlan {
	if (input.local === input.remote) return "in-sync";
	return input.remoteIsAncestor && input.ahead > 0 ? "push" : "diverged";
}

export interface JobState {
	name: string;
	status: string;
	conclusion: string | null;
}

/** Resultado de la aprobación del environment: el job `publish` tiene que haber salido de `waiting` hacia ejecución o éxito. */
export function approvalOutcome(jobs: JobState[]): "approved" | "rejected" {
	const publish = jobs.find((job) => job.name === "publish");
	if (!publish) return "rejected";
	if (publish.status === "in_progress") return "approved";
	return publish.status === "completed" && publish.conclusion === "success" ? "approved" : "rejected";
}

/** Asset del binario para una plataforma de Node (`darwin`, `linux`, `win32`) y arquitectura. */
export function hostAsset(os: string, cpu: string): string | undefined {
	const osName = os === "win32" ? "windows" : os;
	const normalized = cpu === "arm64" ? "arm64" : "x64";
	const target = TARGETS.find((t) => t.os === osName && t.arch === normalized);
	return target ? fileName(target) : undefined;
}

/** Diferencia entre los assets publicados y los esperados. */
export function diffAssets(actual: string[], expected: string[]): { missing: string[]; extra: string[] } {
	return { missing: expected.filter((name) => !actual.includes(name)), extra: actual.filter((name) => !expected.includes(name)) };
}

export const setupUsesLine = (sha: string) => `uses: ${REPO}/setup@${sha}`;

export const VERSIONS_FILE = "setup/versions.json";

/**
 * Problemas del PR de hashes, el ancla de la action `setup`: tiene que tocar sólo `setup/versions.json`, agregar la versión con exactamente
 * los hashes del `SHA256SUMS` del Release y dejar igual todas las demás versiones. Puro: recibe lo que se leyó del commit fijado.
 */
export function hashesPrProblems(input: { changedFiles: string[]; baseText: string; headText: string; version: string; releaseSums: Map<string, string> }): string[] {
	const problems: string[] = [];
	if (input.changedFiles.length !== 1 || input.changedFiles[0] !== VERSIONS_FILE) problems.push(`el PR toca ${input.changedFiles.join(", ") || "nada"}, sólo puede tocar ${VERSIONS_FILE}`);
	let base: Record<string, Record<string, string>>;
	let head: Record<string, Record<string, string>>;
	try {
		base = JSON.parse(input.baseText) as Record<string, Record<string, string>>;
		head = JSON.parse(input.headText) as Record<string, Record<string, string>>;
	} catch {
		return [...problems, `${VERSIONS_FILE} no es JSON`];
	}
	if (base[input.version]) problems.push(`main ya tiene la versión ${input.version}`);
	const expected = Object.fromEntries([...input.releaseSums].filter(([file]) => file !== "SHA256SUMS").sort(([a], [b]) => a.localeCompare(b)));
	const added = head[input.version];
	const sortedAdded = added ? Object.fromEntries(Object.entries(added).sort(([a], [b]) => a.localeCompare(b))) : undefined;
	if (JSON.stringify(sortedAdded) !== JSON.stringify(expected)) problems.push(`los hashes de ${input.version} no son los del SHA256SUMS del Release`);
	for (const version of new Set([...Object.keys(base), ...Object.keys(head)])) {
		if (version === input.version) continue;
		if (JSON.stringify(base[version]) !== JSON.stringify(head[version])) problems.push(`el PR cambia la versión ${version}`);
	}
	return problems;
}

export const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
export const GITHUB_HOSTED_BUILDER = "https://github.com/actions/runner/github-hosted";

export interface NpmProvenanceExpectation {
	name: string;
	version: string;
	/** `dist.integrity` del registro (`sha512-<base64>`). */
	integrity: string;
	/** Commit al que apunta el tag. */
	commit: string;
}

/** purl de npm que usa la provenance: el `@` del scope va escapado (`pkg:npm/%40scope/name@1.2.3`). */
export const npmPurl = (name: string, version: string) => `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;

/** `sha512-<base64>` -> hex, como lo guarda el subject de la provenance. Cualquier otro algoritmo devuelve "". */
export function integrityHex(integrity: string): string {
	const match = /^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity.trim());
	return match ? Buffer.from(match[1], "base64").toString("hex") : "";
}

type Json = Record<string, unknown>;
const field = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((current, key) => (current && typeof current === "object" ? (current as Json)[key] : undefined), value);

/**
 * Problemas de la provenance SLSA de un paquete publicado (el JSON de `dist.attestations.url`): tiene que salir de este repo, de
 * `release.yml`, del tag de la versión y de su commit, en un runner de GitHub, y su subject tiene que ser el tarball que sirve el registro.
 * Lee el contenido del sobre DSSE; la firma la valida npm al aceptar la publicación por OIDC. Puro: sin red.
 */
export function npmProvenanceProblems(bundle: unknown, expected: NpmProvenanceExpectation): string[] {
	const attestations = field(bundle, "attestations");
	if (!Array.isArray(attestations)) return ["el registro no devolvió atestaciones"];
	const provenance = attestations.find((entry) => field(entry, "predicateType") === SLSA_PROVENANCE_V1);
	if (!provenance) return ["no hay provenance SLSA v1"];
	const payload = field(provenance, "bundle", "dsseEnvelope", "payload");
	if (typeof payload !== "string") return ["la provenance no tiene payload DSSE"];
	let statement: unknown;
	try {
		statement = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
	} catch {
		return ["el payload DSSE no es JSON"];
	}
	const problems: string[] = [];
	const check = (what: string, actual: unknown, wanted: string) => {
		if (actual !== wanted) problems.push(`${what} es '${String(actual)}', se esperaba '${wanted}'`);
	};
	check("predicateType", field(statement, "predicateType"), SLSA_PROVENANCE_V1);
	const wantedDigest = integrityHex(expected.integrity);
	if (!wantedDigest) problems.push(`dist.integrity '${expected.integrity}' no es sha512`);
	const subjects = field(statement, "subject");
	const purl = npmPurl(expected.name, expected.version);
	const subject = Array.isArray(subjects) ? subjects.find((entry) => field(entry, "name") === purl) : undefined;
	if (!subject) problems.push(`el subject no es ${purl}`);
	else check("digest del subject", field(subject, "digest", "sha512"), wantedDigest);
	const workflow = field(statement, "predicate", "buildDefinition", "externalParameters", "workflow");
	check("repositorio", field(workflow, "repository"), `https://github.com/${REPO}`);
	check("workflow", field(workflow, "path"), `.github/workflows/${WORKFLOW}`);
	check("ref", field(workflow, "ref"), `refs/tags/${tagName(expected.version)}`);
	const dependencies = field(statement, "predicate", "buildDefinition", "resolvedDependencies");
	const source = Array.isArray(dependencies) ? dependencies.find((entry) => typeof field(entry, "digest", "gitCommit") === "string") : undefined;
	check("commit", field(source, "digest", "gitCommit"), expected.commit);
	check("builder", field(statement, "predicate", "runDetails", "builder", "id"), GITHUB_HOSTED_BUILDER);
	return problems;
}

/** Mail de una identidad de `git var` (`Nombre <mail> fecha zona`). */
export function identEmail(ident: string): string {
	return /<([^>]*)>/.exec(ident)?.[1] ?? "";
}

/**
 * Identidades efectivas de git (respetan `GIT_*`, la config local y la global). La del committer firma el tag anotado y el merge de hashes:
 * cualquier mail que no sea el público queda para siempre en un tag referenciado por el Release y la provenance.
 */
export function gitIdentityProblems(idents: Record<string, string>): string[] {
	return Object.entries(idents).flatMap(([kind, ident]) => {
		const email = identEmail(ident);
		return email === OWNER_COMMIT_EMAIL ? [] : [`${kind} usa '${email || "sin mail"}', se esperaba ${OWNER_COMMIT_EMAIL}`];
	});
}

const gh = (...args: string[]) => sh(["gh", ...args]);
const git = (...args: string[]) => sh(["git", ...args]);

async function assertPublicIdentity(): Promise<string> {
	const problems = gitIdentityProblems({ GIT_AUTHOR_IDENT: await git("var", "GIT_AUTHOR_IDENT"), GIT_COMMITTER_IDENT: await git("var", "GIT_COMMITTER_IDENT") });
	if (problems.length > 0) throw new Error(`${problems.join("; ")} (corré \`git config user.email ${OWNER_COMMIT_EMAIL}\` en este repo y revisá las variables GIT_*)`);
	return OWNER_COMMIT_EMAIL;
}

async function listRuns(): Promise<WorkflowRun[]> {
	const out = await gh("run", "list", "--repo", REPO, "--workflow", WORKFLOW, "--limit", "20", "--json", "databaseId,headSha,headBranch,event,status,conclusion");
	return JSON.parse(out) as WorkflowRun[];
}

async function runJobs(id: number): Promise<{ name: string; status: string; conclusion: string | null }[]> {
	const out = await gh("run", "view", String(id), "--repo", REPO, "--json", "jobs");
	return (JSON.parse(out) as { jobs: { name: string; status: string; conclusion: string | null }[] }).jobs;
}

async function pending(id: number): Promise<{ id: number; name: string }[]> {
	const out = await gh("api", `repos/${REPO}/actions/runs/${id}/pending_deployments`);
	return (JSON.parse(out) as { environment: { id: number; name: string } }[]).map((entry) => entry.environment);
}

/** Las dos versiones ya están en npm. Un error de red cuenta como no publicada: el release no se retoma sobre una suposición. */
async function publishedOnNpm(version: string): Promise<boolean> {
	for (const name of PACKAGE_NAMES) {
		if ((await sh(["npm", "view", `${name}@${version}`, "version"]).catch(() => "")) !== version) return false;
	}
	return true;
}

const sha256 = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");

/** `SHA256SUMS` publicado en el Release del tag. */
async function releaseSums(tag: string): Promise<Map<string, string>> {
	const dir = await mkdtemp(join(tmpdir(), "wolfden-release-"));
	try {
		await gh("release", "download", tag, "--repo", REPO, "--pattern", "SHA256SUMS", "--dir", dir);
		return parseSha256Sums(await readFile(join(dir, "SHA256SUMS"), "utf8"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const { dryRun } = parseFlags(process.argv.slice(2));
	const results: StepResult[] = [];
	const ctx = { dryRun, results };
	const version = CLI_VERSION;
	const tag = tagName(version);
	const skipped = (name: string) => results.push({ name: `(dry-run) ${name}`, status: "warn", detail: "no se ejecuta" });
	let sha = "";

	try {
		await checkPrecondition("gh instalado y logueado", async () => {
			if (!(await hasCommand("gh"))) throw new Error("instalá la CLI de GitHub (gh)");
			const login = await gh("api", "user", "--jq", ".login");
			if (login !== OWNER_LOGIN) throw new Error(`gh está logueado como '${login}', se esperaba '${OWNER_LOGIN}'`);
			return login;
		}, ctx);
		await checkPrecondition("rama main", async () => {
			const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
			if (branch !== "main") throw new Error(`estás en '${branch}', pasá a main`);
		}, ctx);
		await checkPrecondition("árbol limpio", async () => {
			if (await git("status", "--porcelain")) throw new Error("hay cambios sin commitear");
		}, ctx);
		// Antes de crear o pushear nada: el tag anotado se firma con la identidad del committer.
		await checkPrecondition("identidad pública de git", assertPublicIdentity, ctx);
		await checkPrecondition("main sincronizado con origin/main", async () => {
			await git("fetch", "origin", "main");
			const [local, remote] = [await git("rev-parse", "main"), await git("rev-parse", "origin/main")];
			const remoteIsAncestor = await git("merge-base", "--is-ancestor", "origin/main", "main").then(() => true, () => false);
			const ahead = Number(await git("rev-list", "--count", "origin/main..main"));
			const plan = mainSyncPlan({ local, remote, remoteIsAncestor, ahead });
			if (plan === "diverged") throw new Error("main divergió de origin/main: resolvelo a mano");
			if (plan === "in-sync") return "al día";
			if (dryRun) {
				results.push({ name: "(dry-run) push de main", status: "warn", detail: `se pushearía main (${ahead} commits)` });
				return "adelantado";
			}
			if (!(await confirm(`main tiene ${ahead} commits que origin no tiene. ¿Pushear main por fast-forward?`))) throw new Error("no confirmaste el push de main");
			await git("push", "origin", "main");
			return `${ahead} commits pusheados`;
		}, ctx);
		sha = await git("rev-parse", "HEAD");
		await checkPrecondition(`version:check ${tag}`, async () => void (await sh(["bun", "run", "version:check", tag])), ctx);
		await checkPrecondition("build", async () => void (await sh(["bun", "run", "build"])), ctx);
		await checkPrecondition("tests", async () => void (await sh(["bun", "run", "test"])), ctx);
		await checkPrecondition("check:public --history", async () => void (await sh(["bun", "run", "check:public", "--history"])), ctx);

		// 1. tag anotado, idempotente
		const localTag = await git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`).catch(() => "");
		const remoteTag = (await git("ls-remote", "origin", `refs/tags/${tag}^{}`).catch(() => "")).split(/\s+/)[0] ?? "";
		// Un tag en un commit anterior de main sólo se acepta si esa versión ya está publicada: se retoma desde la verificación (por ejemplo,
		// tras arreglar un script del release). Nunca se mueve un tag ni se vuelve a disparar el workflow.
		let alreadyReleased = false;
		for (const [where, existing] of [["local", localTag], ["remoto", remoteTag]] as const) {
			if (!existing || existing === sha) continue;
			const ancestor = await git("merge-base", "--is-ancestor", existing, sha).then(() => true, () => false);
			if (ancestor && (await publishedOnNpm(version))) {
				alreadyReleased = true;
				continue;
			}
			results.push({ name: `tag ${tag} ${where}`, status: "fail", detail: `ya existe apuntando a ${existing.slice(0, 7)}, no a ${sha.slice(0, 7)}` });
			throw new Error("tag en otro commit");
		}
		if (alreadyReleased) results.push({ name: `tag ${tag}`, status: "warn", detail: "ya publicado desde un commit anterior de main: se retoma en la verificación" });
		else if (localTag) results.push({ name: `tag ${tag}`, status: "warn", detail: "ya existe en este commit: se reutiliza" });
		else if (dryRun) skipped(`git tag -a ${tag}`);
		else await runStep(`tag anotado ${tag}`, async () => void (await git("tag", "-a", tag, "-m", `wolfden ${version}`)), results);

		// 2. push del tag
		if (alreadyReleased) {
			// nada: el tag y la publicación ya existen
		} else if (remoteTag) results.push({ name: `push ${tag}`, status: "warn", detail: "el tag ya está en origin" });
		else if (dryRun) skipped(`git push origin ${tag}`);
		else await runStep(`push ${tag}`, async () => void (await git("push", "origin", tag)), results);

		// 3. workflow y aprobación
		if (alreadyReleased) {
			// el workflow ya terminó y publicó: se pasa a la verificación
		} else if (dryRun) {
			skipped(`esperar la corrida de ${WORKFLOW} y pedir aprobación del environment release`);
		} else {
			let run: WorkflowRun | undefined;
			await runStep(`corrida de ${WORKFLOW}`, async () => {
				const found = await waitFor(async () => !!(run = pickReleaseRun(await listRuns(), tag, sha)), { timeoutMs: 5 * 60_000, intervalMs: 5_000 });
				if (!found || !run) throw new Error(`no apareció la corrida de ${WORKFLOW} para ${tag}`);
				return `#${run.databaseId}`;
			}, results);
			const id = (run as unknown as WorkflowRun).databaseId;
			if ((await listRuns().then((runs) => runs.find((r) => r.databaseId === id)))?.status !== "completed") {
				await runStep("esperar la aprobación pendiente", async () => {
					const ready = await waitFor(async () => {
						const current = (await listRuns()).find((r) => r.databaseId === id);
						if (current?.status === "completed") return true;
						return (await pending(id)).length > 0;
					}, { timeoutMs: 30 * 60_000, intervalMs: 10_000 });
					if (!ready) throw new Error("el workflow no llegó a pedir aprobación (¿falló verify o build?)");
				}, results);
			}
			const waiting = await pending(id);
			if (waiting.length > 0) {
				const jobs = await runJobs(id);
				for (const job of jobs) console.log(`  job ${job.name}: ${job.conclusion ?? job.status}`);
				console.log("\nAprobá en el navegador o acá. La configuración de trusted publishing de npm vence a los 2 días de configurada.");
				console.log(`https://github.com/${REPO}/actions/runs/${id}`);
				const approved = await confirm(`¿Aprobar la publicación de ${tag} en npm y Releases?`);
				// Aprobado en el navegador mientras esperaba la respuesta: ya no queda nada pendiente y se sigue. Que no haya nada pendiente
				// también pasa si se rechazó o canceló: se mira el estado real del job.
				const stillWaiting = await pending(id);
				if (stillWaiting.length === 0) {
					if (approvalOutcome(await runJobs(id)) === "approved") {
						results.push({ name: "aprobación del environment release", status: "ok", detail: "ya aprobada (en el navegador)" });
					} else {
						results.push({ name: "aprobación del environment release", status: "fail", detail: "rechazada o cancelada" });
						throw new Error("aprobación rechazada o cancelada");
					}
				} else if (!approved) {
					results.push({ name: "aprobación del environment release", status: "fail", detail: "no aprobaste: nada se publicó (relanzá `bun run release` para retomar)" });
					throw new Error("sin aprobación");
				} else {
					await runStep("aprobar environment release", async () => {
						await gh("api", "-X", "POST", `repos/${REPO}/actions/runs/${id}/pending_deployments`, "-f", "state=approved", "-f", `comment=release ${tag}`, ...stillWaiting.flatMap((env) => ["-F", `environment_ids[]=${env.id}`]));
					}, results);
				}
			}
			await runStep("conclusión del workflow", async () => {
				let conclusion: string | null | undefined;
				const done = await waitFor(async () => {
					const current = (await listRuns()).find((r) => r.databaseId === id);
					conclusion = current?.conclusion;
					return current?.status === "completed";
				}, { timeoutMs: 30 * 60_000, intervalMs: 15_000 });
				if (!done) throw new Error("el workflow no terminó a tiempo");
				if (conclusion !== "success") throw new Error(`el workflow terminó en '${conclusion}': https://github.com/${REPO}/actions/runs/${id}`);
			}, results);
		}

		// 5. verificación post-publicación
		if (dryRun) {
			skipped(`verificar npm (${PACKAGE_NAMES.join(", ")}@${version} con provenance de ${REPO}, ${WORKFLOW} y ${tag}), assets, sha256 y gh attestation verify --signer-workflow`);
		} else {
			for (const name of PACKAGE_NAMES) {
				await runStep(`npm ${name}@${version} con provenance de este repo`, async () => {
					// Recién publicada, la versión tarda en verse en el registro (E404 por la caché de npm): se reintenta unos minutos.
					let published = "";
					await waitFor(async () => {
						published = await sh(["npm", "view", `${name}@${version}`, "version"]).catch(() => "");
						return published === version;
					}, { timeoutMs: 5 * 60_000, intervalMs: 15_000 });
					if (published !== version) throw new Error(`npm no muestra ${version} después de 5 minutos (devolvió '${published || "E404"}')`);
					const dist = JSON.parse(await sh(["npm", "view", `${name}@${version}`, "dist", "--json"])) as { integrity?: string; attestations?: { url?: string } };
					const url = dist.attestations?.url ?? "";
					if (!url.startsWith("https://registry.npmjs.org/")) throw new Error(`sin dist.attestations.url del registro (devolvió '${url || "nada"}')`);
					const response = await fetch(url);
					if (!response.ok) throw new Error(`GET de la provenance devolvió ${response.status}`);
					const commit = await git("rev-parse", `refs/tags/${tag}^{commit}`);
					const problems = npmProvenanceProblems(await response.json(), { name, version, integrity: dist.integrity ?? "", commit });
					if (problems.length > 0) throw new Error(`provenance: ${problems.join("; ")}`);
					return `provenance de ${REPO}, ${WORKFLOW} y ${tag} (${commit.slice(0, 7)})`;
				}, results);
			}
			await runStep("assets del Release", async () => {
				const out = JSON.parse(await gh("release", "view", tag, "--repo", REPO, "--json", "assets")) as { assets: { name: string }[] };
				const { missing, extra } = diffAssets(out.assets.map((a) => a.name), expectedAssets(version));
				if (missing.length || extra.length) throw new Error(`faltan: ${missing.join(", ") || "-"}; sobran: ${extra.join(", ") || "-"}`);
				return `${out.assets.length} assets`;
			}, results);
			await runStep("sha256 y atestación del binario del host", async () => {
				const asset = hostAsset(platform(), arch());
				if (!asset) throw new Error(`sin binario para ${platform()}/${arch()}`);
				const dir = await mkdtemp(join(tmpdir(), "wolfden-release-"));
				try {
					await gh("release", "download", tag, "--repo", REPO, "--pattern", asset, "--pattern", "SHA256SUMS", "--dir", dir);
					const expected = parseSha256Sums(await readFile(join(dir, "SHA256SUMS"), "utf8")).get(asset);
					const actual = await sha256(join(dir, asset));
					if (!expected || expected !== actual) throw new Error(`sha256 de ${asset} no coincide con SHA256SUMS`);
					await gh("attestation", "verify", join(dir, asset), "--repo", REPO, "--signer-workflow", `${REPO}/.github/workflows/${WORKFLOW}`);
					return asset;
				} finally {
					await rm(dir, { recursive: true, force: true });
				}
			}, results);
		}

		// 6. PR de hashes
		const branch = `setup-hashes/${tag}`;
		if (dryRun) {
			skipped(`verificar el PR ${branch} contra SHA256SUMS del Release, mostrar su diff, pedir confirmación, mergear su SHA en local y pushear main`);
		} else {
			type OpenPr = { number: number; url: string; headRefOid: string };
			let pr: OpenPr | undefined;
			const merged = JSON.parse(await gh("pr", "list", "--repo", REPO, "--head", branch, "--state", "merged", "--json", "number")) as unknown[];
			if (merged.length > 0) {
				results.push({ name: `PR ${branch}`, status: "warn", detail: "ya estaba mergeado" });
			} else {
				await runStep(`PR ${branch}`, async () => {
					const found = await waitFor(async () => {
						const list = JSON.parse(await gh("pr", "list", "--repo", REPO, "--head", branch, "--state", "open", "--json", "number,url,headRefOid")) as OpenPr[];
						pr = list[0];
						return !!pr;
					}, { timeoutMs: 5 * 60_000, intervalMs: 10_000 });
					if (!found || !pr) throw new Error(`no apareció el PR ${branch}`);
					return pr.url;
				}, results);
				const opened = pr as unknown as OpenPr;
				// Todo lo que sigue (verificación, diff mostrado y merge) usa este SHA, no el nombre de la rama: si la rama se mueve después, lo que
				// se mergea sigue siendo exactamente lo que se verificó y se mostró.
				const prHead = opened.headRefOid;
				await runStep("hashes del PR contra el Release", async () => {
					if (!/^[0-9a-f]{40}$/.test(prHead)) throw new Error(`headRefOid inválido: '${prHead}'`);
					await git("fetch", "--no-tags", "origin", `refs/heads/${branch}`);
					const fetched = await git("rev-parse", "FETCH_HEAD");
					if (fetched !== prHead) throw new Error(`la rama ${branch} está en ${fetched.slice(0, 7)} y el PR en ${prHead.slice(0, 7)}: relanzá cuando se estabilice`);
					const problems = hashesPrProblems({
						changedFiles: (await git("diff", "--name-only", `main...${prHead}`)).split("\n").filter(Boolean),
						baseText: await git("show", `main:${VERSIONS_FILE}`),
						headText: await git("show", `${prHead}:${VERSIONS_FILE}`),
						version,
						releaseSums: await releaseSums(tag),
					});
					if (problems.length > 0) throw new Error(problems.join("; "));
					return `${prHead.slice(0, 7)} coincide con SHA256SUMS de ${tag}`;
				}, results);
				console.log(await git("diff", `main...${prHead}`));
				const accepted = await confirm(`¿Mergear los hashes de ${tag} (${prHead.slice(0, 7)})?`);
				const state = (await gh("pr", "view", String(opened.number), "--repo", REPO, "--json", "state", "--jq", ".state")).trim();
				if (state === "MERGED") {
					results.push({ name: "merge de hashes", status: "ok", detail: "ya mergeado (en el navegador)" });
				} else if (!accepted) {
					results.push({ name: "merge de hashes", status: "fail", detail: `no mergeaste: revisá ${opened.url} y relanzá` });
					throw new Error("sin merge");
				} else {
					// Merge local con la identidad del repo, nunca en GitHub: un merge hecho allá puede firmarse con el mail privado de la cuenta, y
					// `--author-email` exige un mail verificado en GitHub. GitHub marca el PR como mergeado al ver su commit en main.
					await runStep("merge de hashes", async () => {
						await assertPublicIdentity();
						await git("merge", "--no-ff", "-m", `setup: hashes de ${tag}`, prHead);
						await git("push", "origin", "main");
						await git("push", "origin", "--delete", branch);
						return `merge local de ${prHead.slice(0, 7)} pusheado a main`;
					}, results);
				}
			}
			await runStep("actualizar main", async () => {
				await git("pull", "--ff-only", "origin", "main");
				// Sin la rama del PR en las referencias remotas, `check:public --history` vuelve a barrer sólo lo publicado en main.
				await git("fetch", "--prune", "origin");
			}, results);
			const head = await git("rev-parse", "HEAD");
			console.log(`\nFijá esta línea en los workflows de los consumidores:\n  ${setupUsesLine(head)}`);
			results.push({ name: "línea para fijar", status: "ok", detail: setupUsesLine(head) });
		}
	} catch (error) {
		recordUnexpectedError(results, error);
	} finally {
		printSummary(results);
	}
}

if (import.meta.main) await main();
