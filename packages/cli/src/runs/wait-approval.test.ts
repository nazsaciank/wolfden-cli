import { describe, expect, test } from "bun:test";
import type { RunMaterial, RunStateResult, RunStatus } from "@wolfden-vault/core/protocol/runs";
import { EXIT, MESSAGES } from "../messages.ts";
import { rejection } from "../testing/session.ts";
import { waitForApproval } from "./wait-approval.ts";

const MATERIAL = { entries: [] } as unknown as RunMaterial;

function state(status: RunStatus, material: RunMaterial | null = null): RunStateResult {
	return { runUid: "RUNUID123456", status, expiresAt: "2027-01-01T00:00:00.000Z", grantExpiresAt: null, steps: [], material };
}

function harness(states: RunStateResult[]) {
	const calls: { secret: string }[] = [];
	const sleeps: number[] = [];
	let clock = 0;
	return {
		calls,
		sleeps,
		input: {
			api: {
				runGet: async (_uid: string, secret: string) => {
					calls.push({ secret });
					return states[Math.min(calls.length - 1, states.length - 1)];
				},
			},
			runUid: "RUNUID123456",
			secret: "wfd_run_x",
			now: () => clock,
			sleep: async (ms: number) => {
				sleeps.push(ms);
				clock += ms;
			},
		},
	};
}

describe("waitForApproval", () => {
	test("devuelve en el tercer sondeo, esperando 2 s entre uno y otro", async () => {
		const h = harness([state("requested"), state("requested"), state("approved", MATERIAL)]);
		const result = await waitForApproval(h.input);
		expect(result.status).toBe("approved");
		expect(h.calls).toHaveLength(3);
		expect(h.sleeps).toEqual([2000, 2000]);
	});

	test("declined corta con el mensaje de rechazo", async () => {
		const error = await rejection(waitForApproval(harness([state("requested"), state("declined")]).input));
		expect(error.message).toBe(MESSAGES.runDeclined);
		expect(error.exitCode).toBe(EXIT.error);
	});

	test("expired del server corta con runExpired", async () => {
		const error = await rejection(waitForApproval(harness([state("expired")]).input));
		expect(error.message).toBe(MESSAGES.runExpired);
	});

	test("superados 10 minutos corta con runExpired", async () => {
		const h = harness([state("requested")]);
		const error = await rejection(waitForApproval(h.input));
		expect(error.message).toBe(MESSAGES.runExpired);
		expect(h.sleeps.reduce((a, b) => a + b, 0)).toBe(10 * 60_000);
	});

	test("aprobada sin material es un conflicto", async () => {
		const error = await rejection(waitForApproval(harness([state("approved")]).input));
		expect(error.message).toBe(MESSAGES.runStateConflict);
	});
});
