import { describe, expect, test } from "bun:test";
import { checkPrecondition, parseFlags, summaryExitCode, waitFor, type StepResult } from "./checkpoint";

describe("parseFlags", () => {
	test("lee dry-run y url", () => {
		expect(parseFlags(["--dry-run", "--url", "https://x"])).toMatchObject({ dryRun: true, url: "https://x", yes: false });
		expect(parseFlags(["--yes", "--host-only"])).toMatchObject({ dryRun: false, yes: true, rest: ["--host-only"] });
	});
});

describe("checkPrecondition", () => {
	test("en dry-run un fallo es aviso y no re-tira", async () => {
		const results: StepResult[] = [];
		await checkPrecondition("rama", async () => Promise.reject(new Error("x")), { dryRun: true, results });
		expect(results[0].status).toBe("warn");
	});
	test("en corrida real un fallo es FALLA y re-tira", async () => {
		const results: StepResult[] = [];
		let thrown = false;
		await checkPrecondition("rama", async () => Promise.reject(new Error("x")), { dryRun: false, results }).catch(() => (thrown = true));
		expect(thrown).toBe(true);
		expect(results[0].status).toBe("fail");
	});
});

describe("summaryExitCode", () => {
	test("0 con ok/warn y 1 con fail", () => {
		expect(summaryExitCode([{ name: "a", status: "ok" }, { name: "b", status: "warn" }])).toBe(0);
		expect(summaryExitCode([{ name: "a", status: "fail" }])).toBe(1);
	});
});

describe("waitFor", () => {
	test("devuelve true apenas el check da true", async () => {
		let calls = 0;
		const ok = await waitFor(async () => ++calls === 3, { timeoutMs: 1000, intervalMs: 10, now: () => 0, sleep: async () => {} });
		expect(ok).toBe(true);
	});
	test("devuelve false al vencer el timeout", async () => {
		let t = 0;
		const ok = await waitFor(async () => false, { timeoutMs: 50, intervalMs: 10, now: () => t, sleep: async (ms) => void (t += ms) });
		expect(ok).toBe(false);
	});
});
