import { describe, expect, test } from "bun:test";
import { EXIT_MACOS_NO_RUNNER, MASK_CANARY, classifyRunners, maskResults, parseJobs, parseOnly, pickDispatchedRun, type Job, type RunSummary } from "./check-cli-runners";

const HEAD = "a".repeat(40);
const SINCE = Date.parse("2026-12-09T15:00:00Z");

const run = (overrides: Partial<RunSummary>): RunSummary => ({ databaseId: 1, createdAt: "2026-12-09T15:00:05Z", headSha: HEAD, event: "workflow_dispatch", ...overrides });

describe("pickDispatchedRun", () => {
	test("elige el run nuevo de este commit y de workflow_dispatch", () => {
		const runs = [run({ databaseId: 9 }), run({ databaseId: 8, createdAt: "2026-12-09T14:00:00Z" })];
		expect(pickDispatchedRun(runs, { since: SINCE, headSha: HEAD, known: new Set([8]) })?.databaseId).toBe(9);
	});

	test("nunca toma un run previo: conocido, viejo, de otro commit o de otro evento", () => {
		const runs = [
			run({ databaseId: 1 }),
			run({ databaseId: 2, createdAt: "2026-12-09T14:00:00Z" }),
			run({ databaseId: 3, headSha: "b".repeat(40) }),
			run({ databaseId: 4, event: "push" }),
		];
		expect(pickDispatchedRun(runs, { since: SINCE, headSha: HEAD, known: new Set([1]) })).toBeNull();
	});
});

const job = (runner: string, overrides: Partial<Job> = {}): Job => ({
	name: `cli (${runner})`,
	status: "completed",
	conclusion: "success",
	startedAt: "2026-12-09T15:01:00Z",
	steps: [{ name: "Set up job", conclusion: "success" }],
	...overrides,
});
const UBU = "ubuntu-latest";
const WIN = "windows-latest";
const MAC = "macos-latest";
const noRunner = (): Job => job(MAC, { status: "queued", conclusion: null, startedAt: null, steps: [] });
const exit = (jobs: Job[]) => classifyRunners(jobs).exitCode;

describe("parseJobs", () => {
	test("JSON roto, sin jobs o lista vacía tiran: nunca un OK vacío", () => {
		for (const raw of ["no es json", "{}", JSON.stringify({ jobs: [] })]) expect(() => parseJobs(raw)).toThrow();
	});
	test("devuelve los jobs", () => {
		expect(parseJobs(JSON.stringify({ jobs: [{ name: "cli (x)", conclusion: "success" }] }))).toHaveLength(1);
	});
});

describe("classifyRunners", () => {
	test("los tres success -> 0", () => {
		expect(exit([job(UBU), job(WIN), job(MAC)])).toBe(0);
	});
	test("ubuntu failure + macOS sin runner -> 1 y el resumen muestra ambas", () => {
		const out = classifyRunners([job(UBU, { conclusion: "failure" }), job(WIN), noRunner()]);
		expect(out.exitCode).toBe(1);
		expect(out.results.map((r) => r.status)).toEqual(["fail", "ok", "warn"]);
	});
	test("windows cancelled, skipped o sin conclusión -> 1", () => {
		for (const conclusion of ["cancelled", "skipped", "neutral", null]) expect(exit([job(UBU), job(WIN, { conclusion }), job(MAC)])).toBe(1);
	});
	test("ubuntu in_progress al vencer la espera -> 1", () => {
		expect(exit([job(UBU, { status: "in_progress", conclusion: null }), job(WIN), job(MAC)])).toBe(1);
	});
	test("ubuntu queued al vencer la espera -> 1", () => {
		expect(exit([job(UBU, { status: "queued", conclusion: null, startedAt: null, steps: [] }), job(WIN), job(MAC)])).toBe(1);
	});
	test("macOS que ejecutó y terminó con failure o timed_out -> 1", () => {
		for (const conclusion of ["failure", "timed_out", "cancelled"]) expect(exit([job(UBU), job(WIN), job(MAC, { conclusion })])).toBe(1);
	});
	test("macOS en curso al vencer la espera -> 1, con o sin steps todavía", () => {
		expect(exit([job(UBU), job(WIN), job(MAC, { status: "in_progress", conclusion: null })])).toBe(1);
		expect(exit([job(UBU), job(WIN), job(MAC, { status: "in_progress", conclusion: null, steps: [] })])).toBe(1);
	});
	test("macOS queued con ubuntu y windows success -> 10", () => {
		expect(exit([job(UBU), job(WIN), noRunner()])).toBe(EXIT_MACOS_NO_RUNNER);
		expect(EXIT_MACOS_NO_RUNNER).toBe(10);
	});
	test("macOS cancelado sin haber ejecutado -> 10", () => {
		expect(exit([job(UBU), job(WIN), job(MAC, { status: "completed", conclusion: "cancelled", startedAt: null, steps: [] })])).toBe(10);
	});
	test("macOS que GitHub canceló sin runner (fecha de inicio puesta, sin steps) -> 10", () => {
		// Forma real del job: "The job was not acquired by Runner of type hosted even after multiple attempts".
		const notAcquired = job(MAC, { status: "completed", conclusion: "cancelled", startedAt: "2026-12-14T22:27:47Z", steps: [] });
		expect(exit([job(UBU), job(WIN), notAcquired])).toBe(10);
	});
	test("--only macos-latest: sin runner -> 10; ejecutó y falló -> 1; success -> 0", () => {
		const onlyMac = (jobs: Job[]) => classifyRunners(jobs, [MAC]).exitCode;
		expect(onlyMac([noRunner()])).toBe(10);
		expect(onlyMac([job(MAC, { conclusion: "failure" })])).toBe(1);
		expect(onlyMac([job(MAC)])).toBe(0);
	});
	test("sin jobs nunca es OK", () => {
		expect(exit([])).toBe(1);
		expect(classifyRunners([], [MAC]).exitCode).toBe(1);
	});
	test("falta un runner esperado -> 1 aunque los demás den success", () => {
		const out = classifyRunners([job(UBU), job(WIN)]);
		expect(out.exitCode).toBe(1);
		expect(out.results).toContainEqual({ name: `runner ${MAC}`, status: "fail", detail: "el run no tiene este job" });
	});
});

describe("parseOnly", () => {
	test("sólo acepta macos-latest", () => {
		expect(parseOnly([])).toBeNull();
		expect(parseOnly(["--only", "macos-latest"])).toBe("macos-latest");
		expect(() => parseOnly(["--only", "windows-latest"])).toThrow();
	});
});

describe("maskResults", () => {
	const UBUNTU = "cli (ubuntu-latest)";
	const WINDOWS = "cli (windows-latest)";
	const header = (job: string) => [
		`${job}\tMáscara por stderr (canario)\t2026-12-09T15:01:00.0Z ##[group]Run cat > mask-canary.ts <<'TS'`,
		`${job}\tMáscara por stderr (canario)\t2026-12-09T15:01:00.1Z console.log(\`canary-same-step: \${canary}\`);`,
	];
	const masked = (job: string) => [
		...header(job),
		`${job}\tMáscara por stderr (canario)\t2026-12-09T15:01:02.0Z canary-same-step: ***`,
		`${job}\tCanario en un step posterior\t2026-12-09T15:01:03.0Z canary-later-step: ***`,
	];

	test("OK por runner cuando el canario sale tapado en los dos steps", () => {
		const log = [...masked(UBUNTU), ...masked(WINDOWS)].join("\n");
		expect(maskResults(log, [UBUNTU, WINDOWS]).map((r) => r.status)).toEqual(["ok", "ok"]);
	});

	test("el canario en claro es FALLA (las máscaras por stderr no funcionan)", () => {
		const leaked = [...header(UBUNTU), `${UBUNTU}\tMáscara por stderr (canario)\t2026-12-09T15:01:02.0Z canary-same-step: ${MASK_CANARY}`, `${UBUNTU}\tCanario en un step posterior\tx canary-later-step: ***`];
		const [result] = maskResults(leaked.join("\r\n"), [UBUNTU]);
		expect(result.status).toBe("fail");
		expect(result.detail).toContain("core/actions-mask.ts");
	});

	test("sin *** donde se imprimió, o sin líneas del runner, es FALLA", () => {
		const onlySame = masked(UBUNTU).slice(0, 3).join("\n");
		expect(maskResults(onlySame, [UBUNTU])[0].status).toBe("fail");
		expect(maskResults(masked(UBUNTU).join("\n"), [WINDOWS])[0].status).toBe("fail");
	});
});
