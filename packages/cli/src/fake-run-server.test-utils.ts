import { fromBase64Url, toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { decryptSecret, encryptSecret, generateItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { Recipe } from "@wolfden-vault/core/crypto/recipe";
import type { MeResult } from "@wolfden-vault/core/protocol/api";
import {
	hashRunSecret,
	type PendingBody,
	type ReportBody,
	type RotationConfig,
	type RunKind,
	type RunMaterial,
	type RunMaterialEntry,
	type RunStatus,
	type RunStep,
} from "@wolfden-vault/core/protocol/runs";
import { runApprovalDigest, type RunApprovalBinding } from "@wolfden-vault/core/protocol/run-approval";
import { sealItemKey, sealRunItemKey } from "@wolfden-vault/core/seal";
import { createApiClient, type Fetcher } from "./api-client.ts";
import type { MachineIdentity } from "./core/machine-keys.ts";
import type { CliSession } from "./session.ts";
import { fail, ok, TEST_SERVER } from "./testing/session.ts";

export type FakeSignalStatus = "pending" | "ok" | "failed" | "skipped";

export type FakeRunOptions = {
	itemUid?: string;
	secretVersion?: number;
	keyEpoch?: number;
	config: RotationConfig;
	adminValue?: string;
	signalValues?: { url: string; secret?: string }[];
	recipe?: Recipe | null;
	/** Un server malicioso puede entregar la llave del item con la copia de la máquina en vez de la de la corrida. */
	itemVia?: "run" | "machine";
	approval?: "approve" | "declined" | "expired";
	/** Sondeos que siguen en `requested` antes de aprobar. */
	pollsBeforeApproval?: number;
	/** Lo que devuelve el server en `approvalUrl` (un server comprometido puede mandar cualquier cosa). */
	approvalUrl?: string;
	/** Pedidos que el server rechaza con 409 (por ejemplo, el dueño revocó la aprobación). */
	conflictOn?: ("pending" | "report" | "promote")[];
	/** Lo que el dueño aprobó cuando difiere de lo que se entrega (simula un server que cambia algo después de aprobar). */
	approved?: Partial<Pick<RunApprovalBinding, "kind" | "dryRun" | "restoreRevision" | "baseVersion" | "config" | "recipe">>;
	/** Sella las copias de la corrida como en 1.2.x, sin digest. */
	legacyRunCopies?: boolean;
	/** Cambia el material después de sellarlo (un server que entrega otra cosa que lo aprobado). */
	tamperMaterial?: (material: RunMaterial) => RunMaterial;
	/** Estado previo de una corrida abierta: el pedido de la máquina la retoma. */
	seed?: {
		pendingValue?: string;
		pendingNewVersion?: number;
		applied?: boolean;
		promoted?: boolean;
		signalStatuses?: FakeSignalStatus[];
		approvalRequired?: boolean;
		kind?: RunKind;
	};
};

export type FakeCall = { method: string; path: string; body: unknown };

export const FAKE_RUN_UID = "RUNRUNRUN001";
export const FAKE_REVISION = 7;

type Pair = { publicKeyRaw: Uint8Array; privateKey: CryptoKey; keyId: string };

async function pair(): Promise<Pair> {
	const generated = await generateUserKeyPair();
	return { ...generated, keyId: await publicKeyId(generated.publicKeyRaw) };
}

type RunState = {
	kind: RunKind;
	dryRun: boolean;
	status: RunStatus;
	publicKey: string;
	runKeyId: string;
	authHash: string;
	pending: PendingBody | null;
	applyOutcome: "applied" | "rejected" | "ambiguous" | null;
	apply: { attempts: number; final: boolean };
	check: "ok" | "rejected" | "ambiguous" | null;
	signals: { index: number; status: FakeSignalStatus }[];
	itemVersion: number;
	restoreRevision: number | null;
	revision: number | null;
	polls: number;
};

const APPLIED: ReadonlySet<RunStatus> = new Set(["applied", "promoted", "done", "done_signals_pending"]);
const PROMOTED: ReadonlySet<RunStatus> = new Set(["promoted", "done", "done_signals_pending"]);

/** Servidor de corridas en memoria con cripto real: sella el material para la llave de corrida que manda el CLI, como lo hace el vault. */
export async function createFakeRunWorld(options: FakeRunOptions) {
	const itemUid = options.itemUid ?? "ITEMITEM0001";
	const baseVersion = options.secretVersion ?? 1;
	const keyEpoch = options.keyEpoch ?? 1;
	const provider = options.config.provider;
	const owner = await pair();
	const machine = await pair();
	const identity: MachineIdentity = { privateKey: machine.privateKey, publicKeyRaw: machine.publicKeyRaw, publicKeyId: machine.keyId, ownerKeyId: owner.keyId };

	const itemKey = generateItemKey();
	const adminKey = generateItemKey();
	const signalKeys = options.config.signals.map(() => ({ url: generateItemKey(), secret: generateItemKey() }));

	const run: RunState = {
		kind: options.seed?.kind ?? "rotate",
		dryRun: false,
		status: "requested",
		publicKey: "",
		runKeyId: "",
		authHash: "",
		pending: null,
		applyOutcome: null,
		apply: { attempts: 0, final: false },
		check: null,
		signals: options.config.signals.map((_, index) => ({ index, status: options.seed?.signalStatuses?.[index] ?? "pending" })),
		itemVersion: baseVersion,
		restoreRevision: null,
		revision: null,
		polls: options.pollsBeforeApproval ?? 1,
	};
	let created = false;
	const calls: FakeCall[] = [];

	const seed = options.seed;
	if (seed?.pendingValue !== undefined) {
		run.pending = {
			ciphertext: await encryptSecret(itemKey, seed.pendingValue, itemUid, seed.pendingNewVersion ?? baseVersion + 1),
			newVersion: seed.pendingNewVersion ?? baseVersion + 1,
			keyEpoch,
			bits: null,
			weak: false,
		};
		run.status = "pending_saved";
	}
	if (seed?.applied || seed?.promoted) {
		run.applyOutcome = "applied";
		run.status = "applied";
	}
	if (seed?.promoted) {
		run.status = "promoted";
		run.itemVersion = baseVersion + 1;
		run.revision = FAKE_REVISION;
	}

	const steps = (): RunStep[] => {
		const list: RunStep[] = [
			{ step: "approval", status: run.status === "requested" ? "pending" : "ok" },
			{ step: "pending", status: run.pending || APPLIED.has(run.status) ? "ok" : "pending" },
		];
		if (provider) {
			list.push({ step: "apply", status: run.applyOutcome === "applied" || APPLIED.has(run.status) ? "ok" : run.applyOutcome === "rejected" ? "failed" : "pending" });
			list.push({ step: "check", status: run.check === "ok" ? "ok" : run.check === "rejected" ? "failed" : "pending" });
		}
		if (!run.dryRun) list.push({ step: "promote", status: PROMOTED.has(run.status) ? "ok" : "pending" });
		for (const signal of run.signals) list.push({ step: "signal", index: signal.index, status: signal.status });
		return list;
	};

	const approvalDigest = (): Promise<string> =>
		runApprovalDigest({
			runUid: FAKE_RUN_UID,
			runKeyId: run.runKeyId,
			itemUid,
			kind: run.kind,
			dryRun: run.dryRun,
			baseVersion,
			restoreRevision: run.restoreRevision,
			config: options.config,
			recipe: options.recipe ?? null,
			...options.approved,
		});

	const sealFor = async (via: "run" | "machine", key: Uint8Array, uid: string, digest?: string): Promise<RunMaterialEntry["copy"]> => {
		const recipient = via === "run" ? { raw: fromBase64Url(run.publicKey), id: run.runKeyId } : { raw: machine.publicKeyRaw, id: machine.keyId };
		const sealing = {
			senderPrivateKey: owner.privateKey,
			senderPublicRaw: owner.publicKeyRaw,
			senderKeyId: owner.keyId,
			recipientPublicRaw: recipient.raw,
			recipientKeyId: recipient.id,
			itemKey: key,
			itemUid: uid,
			keyEpoch,
		};
		const wrap = via === "run" && digest !== undefined && !options.legacyRunCopies ? await sealRunItemKey({ ...sealing, approvalDigest: digest }) : await sealItemKey(sealing);
		return { via, wrap, recipientKeyId: recipient.id, senderKeyId: owner.keyId };
	};

	const buildMaterial = async (): Promise<RunMaterial> => {
		const entries: RunMaterialEntry[] = [];
		const digest = await approvalDigest();
		entries.push({
			role: "item",
			itemUid,
			keyEpoch,
			secretVersion: run.itemVersion,
			ciphertext: null,
			username: null,
			copy: await sealFor(options.itemVia ?? "run", itemKey, itemUid, digest),
		});
		if (provider && options.config.adminItemUid && !APPLIED.has(run.status)) {
			const uid = options.config.adminItemUid;
			entries.push({
				role: "admin",
				itemUid: uid,
				keyEpoch,
				secretVersion: 1,
				ciphertext: await encryptSecret(adminKey, options.adminValue ?? "admin-secret-value", uid, 1),
				username: "admin",
				copy: await sealFor("machine", adminKey, uid),
			});
		}
		for (const signal of run.signals) {
			if (signal.status !== "pending") continue;
			const config = options.config.signals[signal.index]!;
			const keys = signalKeys[signal.index]!;
			const values = options.signalValues?.[signal.index] ?? { url: "https://hook.example.com/deploy", secret: "firma" };
			entries.push({
				role: "signalUrl",
				signalIndex: signal.index,
				itemUid: config.urlItemUid,
				keyEpoch,
				secretVersion: 1,
				ciphertext: await encryptSecret(keys.url, values.url, config.urlItemUid, 1),
				username: null,
				copy: await sealFor("machine", keys.url, config.urlItemUid),
			});
			if (config.kind === "webhook") {
				entries.push({
					role: "signalSecret",
					signalIndex: signal.index,
					itemUid: config.secretItemUid,
					keyEpoch,
					secretVersion: 1,
					ciphertext: await encryptSecret(keys.secret, values.secret ?? "firma", config.secretItemUid, 1),
					username: null,
					copy: await sealFor("machine", keys.secret, config.secretItemUid),
				});
			}
		}
		const material: RunMaterial = {
			approver: { publicKey: toBase64Url(owner.publicKeyRaw), publicKeyId: owner.keyId },
			baseVersion,
			config: options.config,
			recipe: options.recipe ?? null,
			entries,
			pending: run.pending ? { ciphertext: run.pending.ciphertext, newVersion: run.pending.newVersion, keyEpoch: run.pending.keyEpoch } : null,
		};
		return options.tamperMaterial ? options.tamperMaterial(material) : material;
	};

	const stateOf = async (withMaterial: boolean) => ({
		runUid: FAKE_RUN_UID,
		status: run.status,
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
		grantExpiresAt: null,
		steps: steps(),
		material: withMaterial ? await buildMaterial() : null,
	});

	const conflict = (kind: "pending" | "report" | "promote") => (options.conflictOn?.includes(kind) ? fail("RUN_STATE_CONFLICT", 409) : null);

	const fetcher: Fetcher = async (url, init) => {
		const parsed = new URL(url);
		const path = `${parsed.pathname.replace(/^\/api\/v1/, "")}${parsed.search}`;
		const method = init.method ?? "GET";
		const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
		calls.push({ method, path, body });

		if (method === "POST" && path === "/runs") {
			const input = body as { itemUid: string; kind: RunKind; dryRun?: boolean; restoreRevision?: number; runPublicKey: string; runKeyId: string; runAuthHash: string };
			run.publicKey = input.runPublicKey;
			run.runKeyId = input.runKeyId;
			run.authHash = input.runAuthHash;
			run.dryRun = input.dryRun === true;
			run.restoreRevision = input.restoreRevision ?? null;
			if (!seed) run.kind = input.kind;
			const resumed = created || seed !== undefined;
			created = true;
			const pendingSignals = run.signals.some((signal) => signal.status === "pending");
			const approvalRequired = seed?.approvalRequired ?? (seed ? !(run.status === "applied" || run.status === "promoted") || pendingSignals : true);
			return ok({
				runUid: FAKE_RUN_UID,
				resumed,
				...(resumed ? { resumedFrom: "2026-12-01T10:00:00.000Z" } : {}),
				status: run.status,
				approvalRequired,
				expiresAt: new Date(Date.now() + 600_000).toISOString(),
				approvalUrl: options.approvalUrl ?? `${TEST_SERVER}/run#${FAKE_RUN_UID}`,
				steps: steps(),
				provider: provider ? { id: provider.id } : null,
				recipe: { bits: null, weak: false },
			});
		}

		if (method === "GET" && path.startsWith("/runs?item=")) {
			return ok({
				runs: [
					{
						runUid: FAKE_RUN_UID,
						itemUid,
						kind: run.kind,
						dryRun: run.dryRun,
						status: run.status,
						requestedAt: "2026-12-01T10:00:00.000Z",
						closedAt: null,
						steps: steps(),
						result: run.revision === null ? null : { revision: run.revision },
					},
				],
			});
		}

		const match = /^\/runs\/([^/]+)(\/(pending|report|promote))?$/.exec(path);
		if (!match || match[1] !== FAKE_RUN_UID) return fail("NOT_FOUND", 404);
		const secret = new Headers(init.headers).get("x-wolfden-run");
		if (!secret || (await hashRunSecret(secret)) !== run.authHash) return fail("MACHINE_AUTH_INVALID", 401);

		if (method === "GET" && !match[2]) {
			if (options.approval === "declined") run.status = "declined";
			else if (options.approval === "expired") run.status = "expired";
			else if (run.status === "requested") {
				if (run.polls > 0) {
					run.polls -= 1;
					return ok(await stateOf(false));
				}
				run.status = "approved";
			}
			const delivered = run.status !== "declined" && run.status !== "expired";
			return ok(await stateOf(delivered));
		}

		if (match[3] === "pending") {
			const refused = conflict("pending");
			if (refused) return refused;
			const input = body as PendingBody;
			if (run.status !== "approved" || input.newVersion !== run.itemVersion + 1) return fail("RUN_STATE_CONFLICT", 409);
			run.pending = input;
			run.status = "pending_saved";
			return ok(await stateOf(false));
		}

		if (match[3] === "report") {
			const refused = conflict("report");
			if (refused) return refused;
			const input = body as ReportBody;
			if (input.step === "apply") {
				if (input.outcome === "started") run.apply.attempts += 1;
				else if (input.outcome === "applied") {
					run.applyOutcome = "applied";
					run.status = "applied";
				} else if (input.outcome === "rejected") {
					run.applyOutcome = "rejected";
					run.status = "failed";
				} else {
					run.applyOutcome = "ambiguous";
					run.apply.final = input.final === true;
				}
			} else if (input.step === "check") {
				run.check = input.outcome;
				if (input.outcome === "ok") run.status = "done";
				else if (input.outcome === "rejected") run.status = "failed";
			} else if (input.step === "signal") {
				const signal = run.signals.find((entry) => entry.index === input.index);
				if (!signal) return fail("INVALID_REQUEST_BODY", 400);
				signal.status = input.status;
				if (run.signals.every((entry) => entry.status !== "pending")) run.status = run.signals.some((entry) => entry.status === "failed") ? "done_signals_pending" : "done";
			}
			return ok(await stateOf(false));
		}

		if (match[3] === "promote") {
			const refused = conflict("promote");
			if (refused) return refused;
			const ready = run.status === "applied" || (run.status === "pending_saved" && !provider);
			if (!ready || !run.pending) return fail("RUN_STATE_CONFLICT", 409);
			run.status = "promoted";
			run.itemVersion = run.pending.newVersion;
			run.revision = FAKE_REVISION;
			if (run.signals.every((entry) => entry.status !== "pending")) run.status = run.signals.some((entry) => entry.status === "failed") ? "done_signals_pending" : "done";
			return ok(await stateOf(false));
		}

		return fail("NOT_FOUND", 404);
	};

	const api = createApiClient({ server: TEST_SERVER, bearer: "wfd_tok_fake", fetcher });
	const session: CliSession = { api, identity, me: { owner: { uid: "OWNEROWNER01", name: "Dueño" } } as unknown as MeResult, server: TEST_SERVER };

	return {
		session,
		calls,
		run,
		itemUid,
		/** Descifra la pendiente guardada con la llave del item del server falso (sólo para aserciones). */
		async savedPending(): Promise<string | null> {
			return run.pending ? decryptSecret(itemKey, run.pending.ciphertext, itemUid, run.pending.newVersion) : null;
		},
		paths: () => calls.map((call) => `${call.method} ${call.path}`),
	};
}
