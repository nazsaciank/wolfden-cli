import { describe, expect, test } from "bun:test";
import { MASK_CANARY, jobResults, maskResults, pickDispatchedRun, type RunSummary } from "./check-cli-runners";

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

describe("jobResults", () => {
	test("un resultado por runner", () => {
		const raw = JSON.stringify({ jobs: [{ name: "cli (ubuntu-latest)", conclusion: "success" }, { name: "cli (windows-latest)", conclusion: "failure" }] });
		expect(jobResults(raw).map((r) => r.status)).toEqual(["ok", "fail"]);
	});

	test("JSON roto, sin jobs o lista vacía tiran: nunca un OK vacío", () => {
		for (const raw of ["no es json", "{}", JSON.stringify({ jobs: [] })]) {
			let thrown = false;
			try {
				jobResults(raw);
			} catch {
				thrown = true;
			}
			expect(thrown).toBe(true);
		}
	});
});

describe("jobResults sin runner", () => {
	test("un job cancelado sin steps se explica como falta de capacidad", () => {
		const raw = JSON.stringify({ jobs: [{ name: "cli (macos-latest)", conclusion: "cancelled", steps: [] }] });
		const [result] = jobResults(raw);
		expect(result.status).toBe("fail");
		expect(result.detail).toContain("capacidad");
	});
	test("un job cancelado con steps conserva el motivo crudo", () => {
		const raw = JSON.stringify({ jobs: [{ name: "cli (macos-latest)", conclusion: "cancelled", steps: [{ name: "x" }] }] });
		expect(jobResults(raw)[0].detail).toBe("cancelled");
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
		expect(result.detail).toContain("C-CR-01");
	});

	test("sin *** donde se imprimió, o sin líneas del runner, es FALLA", () => {
		const onlySame = masked(UBUNTU).slice(0, 3).join("\n");
		expect(maskResults(onlySame, [UBUNTU])[0].status).toBe("fail");
		expect(maskResults(masked(UBUNTU).join("\n"), [WINDOWS])[0].status).toBe("fail");
	});
});
