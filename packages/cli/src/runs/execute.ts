import { ITEM_UID_PATTERN } from "@wolfden-vault/core/crypto/item-secret";
import { fingerprint } from "@wolfden-vault/core/crypto/keypair";
import { generateFromRecipe, isWeakRecipe, RecipeSchema, recipeBits, resolveRecipe } from "@wolfden-vault/core/crypto/recipe";
import { KeyIdSchema } from "@wolfden-vault/core/crypto/schemas";
import { RotationConfigSchema, type ProviderConfigSchema, type RunKind, type RunMaterial, type RunStateResult, type RunStep } from "@wolfden-vault/core/protocol/runs";
import { ApiError, type Fetcher } from "../api-client.ts";
import { CliError } from "../cli-error.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import type { CliEnv } from "../env.ts";
import type { Writer } from "../fetch-secrets.ts";
import type { SpawnFn } from "../github.ts";
import { shouldUseBrowser } from "../login/environment.ts";
import { openBrowser } from "../login/open-browser.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { getProvider } from "../providers/registry.ts";
import type { AdminCredential, ProviderOutcome } from "../providers/adapter.ts";
import { describeApiError, type CliSession } from "../session.ts";
import type { Resolver } from "../signals/guard.ts";
import { sendDeployHook, sendWebhook } from "../signals/send.ts";
import { openRunMaterial, type OpenedRunMaterial } from "./open-material.ts";
import { createRunKey } from "./run-key.ts";
import { formatRunSummary, type RunResultKind } from "./summary.ts";
import { waitForApproval } from "./wait-approval.ts";

export type RunPlan = {
	itemUid: string;
	kind: RunKind;
	dryRun: boolean;
	restoreRevision?: number;
	skipSignals: boolean;
	noBrowser: boolean;
	/** Acepta una receta débil aunque haya proveedor (por defecto se corta). */
	allowWeakRecipe?: boolean;
	/** Sólo `set`: lee el valor (stdin) cuando ya hay aprobación y no hay una pendiente guardada. */
	readValue?: () => Promise<string>;
};

export type RunOutcome = { exit: number; runUid: string };

export type ExecuteDeps = {
	stdout: Writer;
	stderr: Writer;
	env: CliEnv;
	platform: NodeJS.Platform;
	spawn: SpawnFn;
	openBrowser?: (url: string) => Promise<{ ok: boolean }>;
	providerFetcher: Fetcher;
	signalFetcher: Fetcher;
	resolver?: Resolver;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
};

const REASON_PATTERN = /^[a-z0-9_.-]{1,64}$/;

function reportReason(reason: string | undefined): { reason: string } | Record<string, never> {
	return reason !== undefined && REASON_PATTERN.test(reason) ? { reason } : {};
}

/**
 * El link de aprobación se arma siempre con el server de la credencial. El `approvalUrl` que devuelve el server se ignora: un server comprometido
 * no puede mandar al dueño a aprobar (y probar su identidad) en otro host.
 */
export function buildApprovalUrl(server: string, runUid: string, runKeyId: string, itemUid: string): string {
	if (!ITEM_UID_PATTERN.test(runUid) || !KeyIdSchema.safeParse(runKeyId).success || !ITEM_UID_PATTERN.test(itemUid))
		throw new CliError(MESSAGES.runApprovalLinkInvalid, EXIT.error);
	const url = new URL("/run", server);
	return `${url.origin}${url.pathname}#${runUid}.${runKeyId}.${itemUid}`;
}

/** Un 409 en una corrida ya creada es definitivo (por ejemplo, el dueño revocó la aprobación): se corta sin reintentar y se manda a la web. */
async function call<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (error instanceof ApiError && error.code === "RUN_STATE_CONFLICT") throw new CliError(MESSAGES.runConflictWeb, EXIT.error);
		throw describeApiError(error);
	}
}

type Step = RunStep["step"];

function stepStatus(steps: RunStep[], step: Step, index?: number): RunStep["status"] | undefined {
	return steps.find((entry) => entry.step === step && (index === undefined || entry.index === index))?.status;
}

function pendingSignalIndexes(steps: RunStep[]): number[] {
	return steps.filter((entry) => entry.step === "signal" && entry.status === "pending" && Number.isInteger(entry.index)).map((entry) => entry.index as number);
}

async function report(session: CliSession, runUid: string, secret: string, body: Parameters<CliSession["api"]["runReport"]>[2], state: { steps: RunStep[] }): Promise<void> {
	const next = await call(() => session.api.runReport(runUid, secret, body));
	state.steps = next.steps;
}

/**
 * Ejecuta una corrida en la máquina, de punta a punta o retomándola desde donde la dejó el server (sus `steps`).
 * Ningún valor (nuevo, actual, credencial de admin, URL o secreto de señal) llega a un `Writer`, a un reporte ni a un mensaje.
 */
export async function executeRun(session: CliSession, plan: RunPlan, deps: ExecuteDeps): Promise<RunOutcome> {
	const out = (text: string) => deps.stdout.write(`${text}\n`);
	const note = (text: string) => deps.stderr.write(`${text}\n`);

	const run = await createRunKey();
	const created = await call(() =>
		session.api.runCreate({
			itemUid: plan.itemUid,
			kind: plan.kind,
			dryRun: plan.dryRun,
			...(plan.restoreRevision === undefined ? {} : { restoreRevision: plan.restoreRevision }),
			runPublicKey: run.publicKey,
			runKeyId: run.runKeyId,
			runAuthHash: run.authHash,
		}),
	);
	const runUid = created.runUid;
	const state: { steps: RunStep[] } = { steps: created.steps };
	if (created.resumed) note(MESSAGES.runResumed(sanitizeTerminalText(created.resumedFrom ?? "", 40) || "?"));

	let material: RunMaterial | null = null;
	if (created.approvalRequired) {
		const link = buildApprovalUrl(session.server, runUid, run.runKeyId, plan.itemUid);
		note(MESSAGES.waitingApproval(link));
		if (shouldUseBrowser({ env: deps.env, platform: deps.platform, noBrowser: plan.noBrowser })) {
			const open = deps.openBrowser ?? ((url: string) => openBrowser(url, { spawn: deps.spawn, platform: deps.platform, env: deps.env }));
			await open(link).catch(() => ({ ok: false }));
		} else {
			note(MESSAGES.waitingApprovalRemote(await fingerprint(run.publicKeyRaw)));
		}
		const approved: RunStateResult = await call(() =>
			waitForApproval({ api: session.api, runUid, secret: run.secret, ...(deps.now ? { now: deps.now } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) }),
		);
		state.steps = approved.steps;
		material = approved.material;
		if (!material) throw new CliError(MESSAGES.runStateConflict, EXIT.error);
	}

	const finish = (result: RunResultKind, exit: number, extra: { version?: number | null; bits?: number | null; weak?: boolean } = {}): RunOutcome => {
		out(
			formatRunSummary({
				kind: plan.kind,
				dryRun: plan.dryRun,
				steps: state.steps,
				result,
				version: extra.version ?? null,
				bits: extra.bits ?? created.recipe.bits,
				weak: extra.weak ?? created.recipe.weak,
				...(created.resumedFrom ? { resumedFrom: created.resumedFrom } : {}),
			}),
		);
		return { exit, runUid };
	};

	let opened: OpenedRunMaterial | null = null;
	let config: RotationConfigSchema | null = null;
	if (material) {
		const parsed = RotationConfigSchema.safeParse(material.config);
		if (!parsed.success) throw new CliError(MESSAGES.rotationConfigInvalid, EXIT.error);
		config = parsed.data;
		// Sólo el nombre del proveedor y la cantidad de señales: nunca URLs, parámetros ni credenciales.
		note(MESSAGES.runTarget(config.provider?.id ?? "sin proveedor", config.signals.length));
		const provider = config.provider;
		opened = await openRunMaterial({
			identity: session.identity,
			run: { uid: runUid, runKeyId: run.runKeyId, privateKey: run.privateKey, publicKeyRaw: run.publicKeyRaw },
			expected: { itemUid: plan.itemUid, adminItemUid: config.adminItemUid, signals: config.signals },
			promoted: stepStatus(state.steps, "promote") === "ok",
			approval: { kind: plan.kind, dryRun: plan.dryRun, restoreRevision: plan.restoreRevision ?? null },
			material,
			// Lo que el server entrega depende de los pasos: sin aplicar hace falta la credencial de admin, y sólo las señales que siguen pendientes.
			needs: { admin: provider !== null && stepStatus(state.steps, "apply") !== "ok", signals: pendingSignalIndexes(state.steps) },
		});
	}

	if (plan.dryRun) {
		if (!opened || !config?.provider || !opened.admin) throw new CliError(MESSAGES.runProviderMissing, EXIT.error);
		try {
			const checked = await guardedProvider(() =>
				callProvider(config.provider as ProviderConfigSchema, "check", { admin: opened.admin as AdminCredential, fetcher: deps.providerFetcher }),
			);
			const outcome = checked.outcome === "applied" ? "ok" : checked.outcome === "rejected" ? "rejected" : "ambiguous";
			await report(session, runUid, run.secret, { step: "check", outcome, ...reportReason(checked.reason) }, state);
			if (outcome === "ok") return finish("checked", EXIT.ok);
			return finish("checkFailed", EXIT.error);
		} finally {
			opened.itemCipher.dispose();
		}
	}

	let version: number | null = null;
	let bits: number | null = null;
	let weak = false;
	let value: string | null = null;

	if (opened && material && config) {
		try {
			const promoted = stepStatus(state.steps, "promote") === "ok";
			if (opened.pending !== null) {
				// con una pendiente ya guardada se reaplica ESA; nunca se genera otra.
				// Antes de promover, la pendiente tiene que ser exactamente la versión siguiente de lo que el server dijo que hay.
				if (!promoted && material.pending && material.pending.newVersion !== opened.item.secretVersion + 1) throw new CliError(MESSAGES.materialInconsistent, EXIT.error);
				value = opened.pending;
				version = material.pending?.newVersion ?? null;
			} else if (stepStatus(state.steps, "pending") !== "ok") {
				if (plan.kind === "restore") throw new CliError(MESSAGES.runNoPending, EXIT.error);
				// La versión que el dueño aprobó como base tiene que ser la del item que se abrió: si no, no se cifra ninguna pendiente.
				if (opened.item.secretVersion !== material.baseVersion) throw new CliError(MESSAGES.materialInconsistent, EXIT.error);
				let recipeBitsValue: number | null = null;
				if (plan.kind === "set") {
					if (!plan.readValue) throw new CliError(MESSAGES.runNoPending, EXIT.error);
					value = await plan.readValue();
				} else {
					const parsedRecipe = RecipeSchema.nullable().safeParse(material.recipe);
					if (!parsedRecipe.success) throw new CliError(MESSAGES.recipeInvalid, EXIT.error);
					const recipe = resolveRecipe(parsedRecipe.data, config.provider !== null);
					if (config.provider !== null && isWeakRecipe(recipe) && !plan.allowWeakRecipe) throw new CliError(MESSAGES.recipeWeak, EXIT.error);
					value = await generateFromRecipe(recipe);
					recipeBitsValue = Math.round(recipeBits(recipe));
					weak = isWeakRecipe(recipe);
				}
				bits = recipeBitsValue;
				const newVersion = material.baseVersion + 1;
				// la pendiente cifrada se guarda en el server ANTES de la primera llamada al proveedor. Si falla, el proveedor nunca recibe un pedido.
				const ciphertext = await opened.itemCipher.encryptNew(value, newVersion);
				const saved = await call(() => session.api.runPending(runUid, run.secret, { ciphertext, newVersion, keyEpoch: opened.item.keyEpoch, bits: recipeBitsValue, weak }));
				state.steps = saved.steps;
				version = newVersion;
			}
		} finally {
			opened.itemCipher.dispose();
		}
	}

	// Con provider, sin `applied` todavía: aplicar la pendiente.
	if (config?.provider && stepStatus(state.steps, "apply") !== "ok") {
		if (!opened || value === null) throw new CliError(MESSAGES.runNoPending, EXIT.error);
		if (!opened.admin) throw new CliError(MESSAGES.approverMismatch, EXIT.credential);
		const provider = config.provider;
		const admin = opened.admin;
		await report(session, runUid, run.secret, { step: "apply", outcome: "started" }, state);
		const applied = await guardedProvider(() => callProvider(provider, "apply", { admin, password: value as string, fetcher: deps.providerFetcher }));
		if (applied.outcome === "applied") {
			await report(session, runUid, run.secret, { step: "apply", outcome: "applied" }, state);
		} else if (applied.outcome === "rejected") {
			await report(session, runUid, run.secret, { step: "apply", outcome: "rejected", ...reportReason(applied.reason) }, state);
			return finish("rejected", EXIT.error, { version, bits, weak });
		} else {
			// Ambiguo o limitado y agotado: el proveedor pudo haber tomado el valor. La pendiente queda guardada para reaplicarla.
			await report(session, runUid, run.secret, { step: "apply", outcome: "ambiguous", final: true, ...reportReason(applied.reason) }, state);
			return finish("pendingApply", EXIT.pending, { version, bits, weak });
		}
	}
	value = null;

	// con el valor aplicado se promueve siempre, aunque después falle algo de las señales.
	if (stepStatus(state.steps, "promote") !== "ok") {
		const promoted = await call(() => session.api.runPromote(runUid, run.secret));
		state.steps = promoted.steps;
	}

	const signalIndexes = pendingSignalIndexes(state.steps);
	let failed = false;
	let revision: number | null | undefined;
	for (const index of signalIndexes) {
		const config_ = config?.signals[index];
		const signal = opened?.signals.find((entry) => entry.index === index);
		if (!config_ || !signal) throw new CliError(MESSAGES.materialInconsistent, EXIT.error);
		if (plan.skipSignals) {
			await report(session, runUid, run.secret, { step: "signal", index, status: "skipped" }, state);
			continue;
		}
		let outcome: { status: "ok" | "failed"; reason?: string };
		if (signal.kind === "deployHook") {
			outcome = await sendDeployHook({
				url: signal.url,
				fetcher: deps.signalFetcher,
				...(deps.resolver ? { resolver: deps.resolver } : {}),
				...(deps.sleep ? { sleep: deps.sleep } : {}),
			});
		} else {
			if (revision === undefined) {
				const list = await call(() => session.api.runsList(plan.itemUid));
				revision = list.runs.find((entry) => entry.runUid === runUid)?.result?.revision ?? null;
			}
			if (revision === null || signal.secret === null) outcome = { status: "failed", reason: "no_revision" };
			else {
				outcome = await sendWebhook({
					url: signal.url,
					secret: signal.secret,
					runUid,
					itemUid: plan.itemUid,
					revision,
					fetcher: deps.signalFetcher,
					...(deps.resolver ? { resolver: deps.resolver } : {}),
					...(deps.sleep ? { sleep: deps.sleep } : {}),
				});
			}
		}
		if (outcome.status === "failed") failed = true;
		await report(session, runUid, run.secret, { step: "signal", index, status: outcome.status, ...reportReason(outcome.reason) }, state);
	}

	return failed ? finish("signalsPending", EXIT.signalsPending, { version, bits, weak }) : finish("done", EXIT.ok, { version, bits, weak });
}

function callProvider(provider: ProviderConfigSchema, mode: "apply" | "check", input: { admin: AdminCredential; password?: string; fetcher: Fetcher }): Promise<ProviderOutcome> {
	const { admin, fetcher, password } = input;
	if (provider.id === "atlas") {
		const adapter = getProvider("atlas");
		return mode === "apply" ? adapter.apply({ params: provider.params, admin, password: password ?? "", fetcher }) : adapter.check({ params: provider.params, admin, fetcher });
	}
	const adapter = getProvider("supabase");
	return mode === "apply" ? adapter.apply({ params: provider.params, admin, password: password ?? "", fetcher }) : adapter.check({ params: provider.params, admin, fetcher });
}

/** Un fallo inesperado del adaptador se trata como ambiguo: el proveedor pudo haber recibido el pedido. */
async function guardedProvider(operation: () => Promise<ProviderOutcome>): Promise<ProviderOutcome> {
	try {
		return await operation();
	} catch {
		return { outcome: "ambiguous", reason: "unexpected" };
	}
}
