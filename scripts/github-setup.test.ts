import { describe, expect, test } from "bun:test";
import { summaryExitCode, type StepResult } from "./lib/checkpoint";
import { approveRepoCreation, deploymentPolicyPayload, environmentMatches, environmentPayload, planSteps, rulesetMatches, rulesetPayload, type RepoState } from "./github-setup";

const OWNER_ID = 4242;

const configured = (): RepoState => ({
	repoExists: true,
	remoteUrl: "https://github.com/nazsaciank/wolfden-cli.git",
	remoteHasHead: true,
	privateReporting: true,
	workflowPermissions: { default_workflow_permissions: "read", can_approve_pull_request_reviews: true },
	environment: { reviewerIds: [OWNER_ID], preventSelfReview: false, customPolicies: true },
	tagPolicies: ["v*"],
	ruleset: { id: 1, rules: ["update", "deletion", "non_fast_forward"], include: ["refs/tags/v*"], enforcement: "active", bypassAdmin: true },
});

describe("builders", () => {
	test("environmentPayload: el dueño revisa, sin bloquear la autoaprobación y con políticas propias", () => {
		const payload = environmentPayload(OWNER_ID);
		expect(payload.reviewers).toEqual([{ type: "User", id: OWNER_ID }]);
		expect(payload.prevent_self_review).toBe(false);
		expect(payload.deployment_branch_policy).toEqual({ protected_branches: false, custom_branch_policies: true });
	});
	test("deploymentPolicyPayload limita a tags v*", () => {
		expect(deploymentPolicyPayload()).toEqual({ name: "v*", type: "tag" });
	});
	test("rulesetPayload: tags v*, activo, sin borrar ni mover, bypass admin", () => {
		const payload = rulesetPayload();
		expect(payload.target).toBe("tag");
		expect(payload.enforcement).toBe("active");
		expect(payload.conditions.ref_name.include).toEqual(["refs/tags/v*"]);
		expect(payload.rules.map((rule) => rule.type).sort()).toEqual(["deletion", "non_fast_forward", "update"]);
		expect(payload.bypass_actors).toEqual([{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }]);
	});
});

describe("planSteps", () => {
	test("un estado ya configurado no tiene cambios (idempotencia)", () => {
		expect(planSteps(configured(), OWNER_ID)).toEqual([]);
	});
	test("sin repo: crear, origin, push y todo lo demás", () => {
		const empty: RepoState = { repoExists: false, remoteUrl: null, remoteHasHead: false, privateReporting: false, workflowPermissions: null, environment: null, tagPolicies: [], ruleset: null };
		expect(planSteps(empty, OWNER_ID)).toEqual([
			"crear repo",
			"agregar origin",
			"pushear main",
			"reporte privado de vulnerabilidades",
			"permisos de Actions",
			"environment release",
			"política de tags del environment",
			"ruleset de tags",
		]);
	});
	test("cada ajuste desviado se detecta por separado", () => {
		const bad = (patch: Partial<RepoState>) => planSteps({ ...configured(), ...patch }, OWNER_ID);
		expect(bad({ remoteHasHead: false })).toEqual(["pushear main"]);
		expect(bad({ privateReporting: false })).toEqual(["reporte privado de vulnerabilidades"]);
		expect(bad({ workflowPermissions: { default_workflow_permissions: "read", can_approve_pull_request_reviews: false } })).toEqual(["permisos de Actions"]);
		expect(bad({ environment: { reviewerIds: [], preventSelfReview: false, customPolicies: true } })).toEqual(["environment release"]);
		expect(bad({ environment: { reviewerIds: [OWNER_ID], preventSelfReview: true, customPolicies: true } })).toEqual(["environment release"]);
		expect(bad({ tagPolicies: [] })).toEqual(["política de tags del environment"]);
		expect(bad({ ruleset: null })).toEqual(["ruleset de tags"]);
	});
});

describe("matchers", () => {
	test("rulesetMatches exige reglas, patrón, enforcement y bypass admin", () => {
		const base = configured().ruleset;
		expect(rulesetMatches(base)).toBe(true);
		expect(rulesetMatches(base && { ...base, rules: ["deletion"] })).toBe(false);
		expect(rulesetMatches(base && { ...base, enforcement: "disabled" })).toBe(false);
		expect(rulesetMatches(base && { ...base, bypassAdmin: false })).toBe(false);
		expect(rulesetMatches(null)).toBe(false);
	});
	test("environmentMatches", () => {
		expect(environmentMatches(null, OWNER_ID)).toBe(false);
		expect(environmentMatches(configured().environment, OWNER_ID)).toBe(true);
	});
});

describe("approveRepoCreation", () => {
	test("una negativa (o sin terminal) es FALLA y frena", async () => {
		const results: StepResult[] = [{ name: "plan", status: "ok" }];
		await expect(approveRepoCreation(false, async () => false, results)).rejects.toThrow();
		expect(results.at(-1)?.status).toBe("fail");
		expect(summaryExitCode(results)).toBe(1);
	});
	test("un sí o --yes siguen sin registrar nada", async () => {
		const results: StepResult[] = [];
		await approveRepoCreation(false, async () => true, results);
		await approveRepoCreation(true, async () => false, results);
		expect(results).toEqual([]);
	});
});
