import { spawn } from "node:child_process";
import { checkPrecondition, confirm, hasCommand, parseFlags, printSummary, recordUnexpectedError, runStep, sh, type StepResult } from "./lib/checkpoint";

/**
 * Alta y configuración del repo público en un comando: `bun run github:setup`. Cada paso lee primero el estado y sólo escribe lo que falta
 * (idempotente); después de cada escritura un GET confirma el valor. Con `--dry-run` sólo hace lecturas y muestra el plan de cambios.
 * Crear el repo pide confirmación `y/N` (o `--yes`).
 */

export const OWNER = "nazsaciank";
export const REPO = `${OWNER}/wolfden-cli`;
export const REMOTE_URL = `https://github.com/${REPO}.git`;
export const DESCRIPTION = "CLI y núcleo criptográfico de Wolfden Vault";
export const ENVIRONMENT = "release";
export const TAG_PATTERN = "v*";
export const RULESET_NAME = "release-tags";
/** Rol "Admin" del repositorio en la API de rulesets. */
const ADMIN_ROLE_ID = 5;

export function environmentPayload(ownerId: number) {
	return {
		reviewers: [{ type: "User", id: ownerId }],
		prevent_self_review: false,
		deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
	};
}

export function deploymentPolicyPayload() {
	return { name: TAG_PATTERN, type: "tag" };
}

export function rulesetPayload() {
	return {
		name: RULESET_NAME,
		target: "tag",
		enforcement: "active",
		conditions: { ref_name: { include: [`refs/tags/${TAG_PATTERN}`], exclude: [] as string[] } },
		rules: [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "update" }],
		bypass_actors: [{ actor_id: ADMIN_ROLE_ID, actor_type: "RepositoryRole", bypass_mode: "always" }],
	};
}

export const workflowPermissionsPayload = () => ({ default_workflow_permissions: "read", can_approve_pull_request_reviews: true });

export type RepoState = {
	repoExists: boolean;
	remoteUrl: string | null;
	remoteHasHead: boolean;
	privateReporting: boolean;
	workflowPermissions: { default_workflow_permissions?: string; can_approve_pull_request_reviews?: boolean } | null;
	environment: { reviewerIds: number[]; preventSelfReview: boolean; customPolicies: boolean } | null;
	tagPolicies: string[];
	ruleset: { id: number; rules: string[]; include: string[]; enforcement: string; bypassAdmin: boolean } | null;
};

export type Step = "crear repo" | "agregar origin" | "pushear main" | "reporte privado de vulnerabilidades" | "permisos de Actions" | "environment release" | "política de tags del environment" | "ruleset de tags";

export function environmentMatches(env: RepoState["environment"], ownerId: number): boolean {
	return env !== null && env.reviewerIds.includes(ownerId) && env.preventSelfReview === false && env.customPolicies === true;
}

export function rulesetMatches(ruleset: RepoState["ruleset"]): boolean {
	if (!ruleset) return false;
	const payload = rulesetPayload();
	const wanted = payload.rules.map((rule) => rule.type).sort().join(",");
	return ruleset.enforcement === "active" && ruleset.rules.slice().sort().join(",") === wanted && ruleset.include.join(",") === payload.conditions.ref_name.include.join(",") && ruleset.bypassAdmin;
}

/** Pasos que faltan para llegar al estado deseado. Sobre un estado ya configurado devuelve una lista vacía. */
export function planSteps(state: RepoState, ownerId: number): Step[] {
	const steps: Step[] = [];
	if (!state.repoExists) steps.push("crear repo");
	if (state.remoteUrl === null) steps.push("agregar origin");
	if (!state.repoExists || state.remoteUrl === null || !state.remoteHasHead) steps.push("pushear main");
	if (!state.privateReporting) steps.push("reporte privado de vulnerabilidades");
	const perms = state.workflowPermissions;
	if (!perms || perms.default_workflow_permissions !== "read" || perms.can_approve_pull_request_reviews !== true) steps.push("permisos de Actions");
	if (!environmentMatches(state.environment, ownerId)) steps.push("environment release");
	if (!state.tagPolicies.includes(TAG_PATTERN)) steps.push("política de tags del environment");
	if (!rulesetMatches(state.ruleset)) steps.push("ruleset de tags");
	return steps;
}

/** Llamada a la API de GitHub con el cuerpo por stdin (nunca por argv). */
function ghApi(method: string, path: string, body?: unknown): Promise<string> {
	return new Promise((resolve, reject) => {
		const args = ["api", "-X", method, path, ...(body === undefined ? [] : ["--input", "-"])];
		const child = spawn("gh", args, { stdio: ["pipe", "pipe", "pipe"] });
		let out = "";
		let err = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.stderr.on("data", (chunk) => (err += chunk));
		child.on("error", reject);
		child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error((err || out).trim().split("\n")[0] || `gh api ${method} ${path} falló`))));
		child.stdin.end(body === undefined ? undefined : JSON.stringify(body));
	});
}

const getJson = async <T>(path: string): Promise<T | null> => {
	try {
		return JSON.parse(await ghApi("GET", path)) as T;
	} catch {
		return null;
	}
};

async function readState(): Promise<RepoState> {
	const repo = await getJson<{ id: number }>(`repos/${REPO}`);
	const remoteUrl = await sh(["git", "remote", "get-url", "origin"]).catch(() => null);
	let remoteHasHead = false;
	if (remoteUrl) {
		const head = await sh(["git", "rev-parse", "HEAD"]);
		remoteHasHead = (await sh(["git", "ls-remote", "origin", "refs/heads/main"]).catch(() => "")).startsWith(head);
	}
	const exists = repo !== null;
	const pvr = exists ? await getJson<{ enabled?: boolean }>(`repos/${REPO}/private-vulnerability-reporting`) : null;
	const perms = exists ? await getJson<NonNullable<RepoState["workflowPermissions"]>>(`repos/${REPO}/actions/permissions/workflow`) : null;
	const env = exists ? await getJson<{ protection_rules?: { type: string; prevent_self_review?: boolean; reviewers?: { reviewer?: { id: number } }[] }[]; deployment_branch_policy?: { custom_branch_policies?: boolean } | null }>(`repos/${REPO}/environments/${ENVIRONMENT}`) : null;
	const policies = env ? await getJson<{ branch_policies?: { name: string; type?: string }[] }>(`repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies`) : null;
	const rulesets = exists ? await getJson<{ id: number; name: string }[]>(`repos/${REPO}/rulesets?includes_parents=false`) : null;
	const found = rulesets?.find((candidate) => candidate.name === RULESET_NAME);
	const detail = found
		? await getJson<{ id: number; enforcement: string; rules: { type: string }[]; conditions?: { ref_name?: { include?: string[] } }; bypass_actors?: { actor_id: number; actor_type: string }[] }>(`repos/${REPO}/rulesets/${found.id}`)
		: null;
	const required = env?.protection_rules?.find((rule) => rule.type === "required_reviewers");
	return {
		repoExists: exists,
		remoteUrl,
		remoteHasHead,
		privateReporting: pvr?.enabled === true,
		workflowPermissions: perms,
		environment: env
			? {
					reviewerIds: (required?.reviewers ?? []).flatMap((entry) => (entry.reviewer ? [entry.reviewer.id] : [])),
					preventSelfReview: required?.prevent_self_review ?? false,
					customPolicies: env.deployment_branch_policy?.custom_branch_policies === true,
				}
			: null,
		tagPolicies: (policies?.branch_policies ?? []).filter((policy) => policy.type === "tag").map((policy) => policy.name),
		ruleset: detail
			? {
					id: detail.id,
					rules: detail.rules.map((rule) => rule.type),
					include: detail.conditions?.ref_name?.include ?? [],
					enforcement: detail.enforcement,
					bypassAdmin: (detail.bypass_actors ?? []).some((actor) => actor.actor_type === "RepositoryRole" && actor.actor_id === ADMIN_ROLE_ID),
				}
			: null,
	};
}

/** Crear el repo público exige `--yes` o un sí explícito. Una negativa, o no tener terminal, es FALLA: el resto del checkpoint no corre. */
export async function approveRepoCreation(yes: boolean, ask: (question: string) => Promise<boolean>, results: StepResult[]): Promise<void> {
	if (yes || (await ask(`¿Crear el repo PÚBLICO ${REPO}?`))) return;
	results.push({ name: "crear repo", status: "fail", detail: "no confirmaste la creación del repo (sin terminal interactiva se toma como no: usá --yes)" });
	throw new Error("no confirmaste la creación del repo");
}

const must = (ok: boolean, what: string) => {
	if (!ok) throw new Error(`la verificación posterior no confirma: ${what}`);
};

async function main(): Promise<void> {
	const { dryRun, yes } = parseFlags(process.argv.slice(2));
	const results: StepResult[] = [];
	const ctx = { dryRun, results };
	let ownerId = 0;

	try {
		await checkPrecondition("gh instalado", async () => {
			if (!(await hasCommand("gh"))) throw new Error("instalá GitHub CLI (gh)");
		}, ctx);
		await checkPrecondition(`gh logueado como ${OWNER}`, async () => {
			const login = await sh(["gh", "api", "user", "-q", ".login"]);
			if (login !== OWNER) throw new Error(`la sesión de gh es ${login}: corré \`gh auth login\` con ${OWNER}`);
			ownerId = Number(await sh(["gh", "api", "user", "-q", ".id"]));
			return login;
		}, ctx);
		await checkPrecondition("rama main", async () => {
			const branch = await sh(["git", "rev-parse", "--abbrev-ref", "HEAD"]);
			if (branch !== "main") throw new Error(`estás en ${branch}: pasate a main`);
		}, ctx);
		await checkPrecondition("árbol limpio", async () => {
			if (await sh(["git", "status", "--porcelain"])) throw new Error("hay cambios sin commitear");
		}, ctx);
		await checkPrecondition("check:public --history", async () => {
			await sh(["bun", "run", "check:public", "--history"]);
		}, ctx);

		const state = await readState();
		const steps = planSteps(state, ownerId);
		results.push({ name: "plan", status: "ok", detail: steps.length === 0 ? "sin cambios: ya está configurado" : steps.join(", ") });
		if (dryRun) {
			for (const step of steps) results.push({ name: `(dry-run) ${step}`, status: "warn", detail: "no se ejecuta" });
			return;
		}
		const todo = new Set(steps);

		if (todo.has("crear repo")) {
			await approveRepoCreation(yes, confirm, results);
			await runStep("crear repo", async () => {
				await sh(["gh", "repo", "create", REPO, "--public", "--description", DESCRIPTION]);
				await ghApi("PATCH", `repos/${REPO}`, { has_wiki: false });
				must((await getJson(`repos/${REPO}`)) !== null, "el repo existe");
			}, results);
		}
		if (todo.has("agregar origin")) {
			await runStep("agregar origin", async () => {
				await sh(["git", "remote", "add", "origin", REMOTE_URL]);
				must((await sh(["git", "remote", "get-url", "origin"])) === REMOTE_URL, "origin");
			}, results);
		} else if (state.remoteUrl !== REMOTE_URL) {
			results.push({ name: "origin", status: "fail", detail: `apunta a ${state.remoteUrl}, no a ${REMOTE_URL}` });
			throw new Error("origin apunta a otra URL");
		}
		if (todo.has("pushear main")) {
			await runStep("pushear main", async () => {
				await sh(["git", "push", "origin", "main"]);
				const head = await sh(["git", "rev-parse", "HEAD"]);
				must((await sh(["git", "ls-remote", "origin", "refs/heads/main"])).startsWith(head), "main en origin");
			}, results);
		}
		if (todo.has("reporte privado de vulnerabilidades")) {
			await runStep("reporte privado de vulnerabilidades", async () => {
				await ghApi("PUT", `repos/${REPO}/private-vulnerability-reporting`);
				must((await getJson<{ enabled?: boolean }>(`repos/${REPO}/private-vulnerability-reporting`))?.enabled === true, "private vulnerability reporting");
			}, results);
		}
		if (todo.has("permisos de Actions")) {
			await runStep("permisos de Actions", async () => {
				await ghApi("PUT", `repos/${REPO}/actions/permissions/workflow`, workflowPermissionsPayload());
				const perms = await getJson<NonNullable<RepoState["workflowPermissions"]>>(`repos/${REPO}/actions/permissions/workflow`);
				must(perms?.default_workflow_permissions === "read" && perms.can_approve_pull_request_reviews === true, "permisos de workflow");
			}, results);
		}
		if (todo.has("environment release")) {
			await runStep("environment release", async () => {
				await ghApi("PUT", `repos/${REPO}/environments/${ENVIRONMENT}`, environmentPayload(ownerId));
				const after = (await readState()).environment;
				must(environmentMatches(after, ownerId), "revisor, prevent_self_review y política de despliegue");
			}, results);
		}
		if (todo.has("política de tags del environment")) {
			await runStep("política de tags del environment", async () => {
				await ghApi("POST", `repos/${REPO}/environments/${ENVIRONMENT}/deployment-branch-policies`, deploymentPolicyPayload());
				must((await readState()).tagPolicies.includes(TAG_PATTERN), "política de tags v*");
			}, results);
		}
		if (todo.has("ruleset de tags")) {
			await runStep("ruleset de tags", async () => {
				if (state.ruleset) await ghApi("PUT", `repos/${REPO}/rulesets/${state.ruleset.id}`, rulesetPayload());
				else await ghApi("POST", `repos/${REPO}/rulesets`, rulesetPayload());
				must(rulesetMatches((await readState()).ruleset), "ruleset release-tags");
			}, results);
		}
		if (steps.length === 0) results.push({ name: "estado final", status: "ok", detail: "nada para cambiar" });
	} catch (error) {
		recordUnexpectedError(results, error);
	} finally {
		printSummary(results);
	}
}

if (import.meta.main) await main();
