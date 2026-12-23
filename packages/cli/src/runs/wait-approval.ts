import type { RunStateResult } from "@wolfden-vault/core/protocol/runs";
import { RUN_APPROVAL_WAIT_MS, RUN_POLL_INTERVAL_MS } from "@wolfden-vault/core/protocol/constants";
import type { ApiClient } from "../api-client.ts";
import { CliError } from "../cli-error.ts";
import { EXIT, MESSAGES } from "../messages.ts";

export type WaitForApprovalInput = {
	api: Pick<ApiClient, "runGet">;
	runUid: string;
	secret: string;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	onTick?: (state: RunStateResult) => void;
};

/** Sondea la corrida hasta que el dueño la aprueba; rechazo o vencimiento cortan con un mensaje claro. */
export async function waitForApproval(input: WaitForApprovalInput): Promise<RunStateResult> {
	const now = input.now ?? Date.now;
	const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const deadline = now() + RUN_APPROVAL_WAIT_MS;
	for (;;) {
		const state = await input.api.runGet(input.runUid, input.secret);
		input.onTick?.(state);
		if (state.status === "declined") throw new CliError(MESSAGES.runDeclined, EXIT.error);
		if (state.status === "expired") throw new CliError(MESSAGES.runExpired, EXIT.error);
		if (state.status !== "requested") {
			if (!state.material) throw new CliError(MESSAGES.runStateConflict, EXIT.error);
			return state;
		}
		if (now() >= deadline) throw new CliError(MESSAGES.runExpired, EXIT.error);
		await sleep(RUN_POLL_INTERVAL_MS);
	}
}
