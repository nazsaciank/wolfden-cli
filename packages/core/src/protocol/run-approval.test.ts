import { describe, expect, test } from "bun:test";

import { CoreError } from "../crypto/errors.ts";
import type { Recipe } from "../crypto/recipe.ts";
import { encodeRunApproval, RUN_APPROVAL_LABEL, runApprovalDigest } from "./run-approval.ts";
import type { RunApprovalBinding } from "./run-approval.ts";

const RUN = "RUNrunRUN123";
const ITEM = "itemItem1234";
const ADMIN = "adminAdmin12";
const HOOK = "hookHook1234";
const URL_ITEM = "urlUrlUrl123";
const SECRET_ITEM = "secSecSec123";
const KEY_ID = "k".repeat(22);

const recipe: Recipe = { type: "password", length: 32, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, requireEachClass: true };

function binding(): RunApprovalBinding {
	return {
		runUid: RUN,
		runKeyId: KEY_ID,
		itemUid: ITEM,
		kind: "rotate",
		dryRun: false,
		baseVersion: 3,
		restoreRevision: null,
		config: {
			provider: { id: "atlas", params: { groupId: "0123456789abcdef01234567", username: "app", databaseName: "admin" } },
			adminItemUid: ADMIN,
			signals: [
				{ kind: "deployHook", urlItemUid: HOOK },
				{ kind: "webhook", urlItemUid: URL_ITEM, secretItemUid: SECRET_ITEM },
			],
		},
		recipe,
	};
}

/** Vector fijo: cambiarlo rompe la compatibilidad con navegadores y CLIs publicados. Para cambiar la codificación se sube la versión de la etiqueta. */
const FROZEN_DIGEST = "gVgAZDHliWM4vRd1S_ekFuITXtz2IWVzGFB_kfoP0JY";

async function rejects(promise: Promise<unknown> | (() => unknown)): Promise<boolean> {
	try {
		if (typeof promise === "function") promise();
		else await promise;
		return false;
	} catch (error) {
		return error instanceof CoreError && error.code === "INVALID_REQUEST_BODY";
	}
}

describe("digest de aprobación", () => {
	test("vector fijo, 43 caracteres base64url", async () => {
		const digest = await runApprovalDigest(binding());
		expect(digest).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(digest).toBe(FROZEN_DIGEST);
	});

	test("databaseName por default da el mismo digest que el explícito, y el orden de claves no importa", async () => {
		const explicit = binding();
		const implicit = binding();
		if (implicit.config.provider?.id === "atlas") {
			const { groupId, username } = implicit.config.provider.params;
			(implicit.config.provider.params as Record<string, unknown>) = { username, groupId };
		}
		expect(await runApprovalDigest(implicit)).toBe(await runApprovalDigest(explicit));
		const reordered = {
			recipe,
			config: binding().config,
			restoreRevision: null,
			baseVersion: 3,
			dryRun: false,
			kind: "rotate",
			itemUid: ITEM,
			runKeyId: KEY_ID,
			runUid: RUN,
		} as RunApprovalBinding;
		expect(await runApprovalDigest(reordered)).toBe(await runApprovalDigest(binding()));
	});

	test("cada campo aprobado cambia el digest", async () => {
		const base = await runApprovalDigest(binding());
		const variants: ((b: RunApprovalBinding) => void)[] = [
			(b) => (b.runUid = "RUNrunRUN124"),
			(b) => (b.runKeyId = "j".repeat(22)),
			(b) => (b.itemUid = "itemItem1235"),
			(b) => (b.kind = "set"),
			(b) => (b.dryRun = true),
			(b) => (b.baseVersion = 4),
			(b) => (b.restoreRevision = 2),
			(b) => {
				if (b.config.provider?.id === "atlas") b.config.provider.params.username = "otro";
			},
			(b) => {
				if (b.config.provider?.id === "atlas") b.config.provider.params.groupId = "ffffffffffffffffffffffff";
			},
			(b) => (b.config.adminItemUid = "adminAdmin13"),
			(b) => (b.config.signals[0] = { kind: "deployHook", urlItemUid: "hookHook1235" }),
			(b) => b.config.signals.reverse(),
			(b) => (b.recipe = { ...recipe, length: 33 }),
			(b) => (b.recipe = null),
		];
		const seen = new Set([base]);
		for (const mutate of variants) {
			const copy = structuredClone(binding());
			mutate(copy);
			const digest = await runApprovalDigest(copy);
			expect(seen.has(digest)).toBe(false);
			seen.add(digest);
		}
	});

	test("un binding inválido tira CoreError", async () => {
		const cases: ((b: RunApprovalBinding) => void)[] = [
			(b) => (b.runUid = "a.b"),
			(b) => (b.itemUid = "a/b"),
			(b) => (b.runKeyId = "k".repeat(21)),
			(b) => (b.baseVersion = 0),
			(b) => (b.baseVersion = 1.5),
			(b) => (b.restoreRevision = 1.5),
			(b) => (b.kind = "otro" as never),
			(b) => ((b.config as Record<string, unknown>).extra = 1),
			(b) => ((b.config as unknown as { adminItemUid: null }).adminItemUid = null),
			(b) => ((b.recipe as Record<string, unknown>).extra = 1),
			(b) => (b.dryRun = "no" as never),
		];
		for (const mutate of cases) {
			const copy = structuredClone(binding());
			mutate(copy);
			expect(await rejects(runApprovalDigest(copy))).toBe(true);
		}
		expect(await rejects(() => encodeRunApproval(null as never))).toBe(true);
	});

	test("la codificación empieza con la etiqueta y es determinista", () => {
		const text = encodeRunApproval(binding());
		expect(text.startsWith(`${RUN_APPROVAL_LABEL}\n`)).toBe(true);
		expect(encodeRunApproval(binding())).toBe(text);
		expect(RUN_APPROVAL_LABEL).toBe("wolfden-vault/v1/run-approval");
	});
});
