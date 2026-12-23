import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as itemSecret from "@wolfden-vault/core/crypto/item-secret";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { RotationConfig, RunMaterial } from "@wolfden-vault/core/protocol/runs";
import { EXIT, MESSAGES } from "../messages.ts";
import { rejection } from "../testing/session.ts";
import { FIXTURE_RUN_UID, runMaterialFixture, type EntrySpec, type FixtureApproval } from "../run-material.test-utils.ts";
import { ITEM_KEY_PROBE, openRunMaterial } from "./open-material.ts";

const ITEM = "ITEMITEM0001";
const ADMIN = "ADMINADMIN01";
const URL_UID = "URLURLURL001";
const SECRET_UID = "SECSECSEC001";
const CONFIG: RotationConfig = {
	provider: { id: "supabase", params: { projectRef: "abcdefghijklmnopqrst" } },
	adminItemUid: ADMIN,
	signals: [{ kind: "webhook", urlItemUid: URL_UID, secretItemUid: SECRET_UID }],
};
const SPECS: EntrySpec[] = [
	{ role: "item", itemUid: ITEM, value: "valor-viejo" },
	{ role: "admin", itemUid: ADMIN, value: "admin-secret", username: "admin", via: "machine" },
	{ role: "signalUrl", itemUid: URL_UID, signalIndex: 0, value: "https://hook.example.com/x", via: "machine" },
	{ role: "signalSecret", itemUid: SECRET_UID, signalIndex: 0, value: "firma", via: "machine" },
];

const RECIPE = { type: "password", length: 32, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, requireEachClass: true } as const;

async function setup(overrides: { specs?: EntrySpec[]; pending?: string | null; approved?: FixtureApproval; legacyRunCopies?: boolean } = {}) {
	const fx = await runMaterialFixture({
		entries: overrides.specs ?? SPECS,
		config: CONFIG,
		pending: overrides.pending ?? "valor-nuevo",
		recipe: RECIPE,
		...(overrides.approved ? { approved: overrides.approved } : {}),
		...(overrides.legacyRunCopies ? { legacyRunCopies: true } : {}),
	});
	const input = () => ({
		identity: fx.identity,
		run: { uid: FIXTURE_RUN_UID, runKeyId: fx.run.runKeyId, privateKey: fx.run.privateKey, publicKeyRaw: fx.run.publicKeyRaw },
		expected: { itemUid: ITEM, adminItemUid: ADMIN, signals: CONFIG.signals },
		approval: { kind: "rotate" as const, dryRun: false, restoreRevision: null as number | null },
		material: fx.material,
	});
	return { fx, input };
}

afterEach(() => mock.restore());

async function expectMismatch(promise: Promise<unknown>) {
	const error = await rejection(promise);
	expect(error.message).toBe(MESSAGES.approverMismatch);
	expect(error.exitCode).toBe(EXIT.credential);
}

describe("openRunMaterial", () => {
	test("abre item, admin, señales y la pendiente del owner fijado", async () => {
		const { input } = await setup();
		const spy = spyOn(itemSecret, "openSealedItemKey");
		const runSpy = spyOn(itemSecret, "openRunItemKey");
		const opened = await openRunMaterial(input());
		expect(spy).toHaveBeenCalledTimes(3);
		expect(runSpy).toHaveBeenCalledTimes(1);
		spy.mockRestore();
		runSpy.mockRestore();
		expect(opened.item).toEqual({ uid: ITEM, value: "valor-viejo", secretVersion: 1, keyEpoch: 1 });
		expect(opened.admin).toEqual({ username: "admin", secret: "admin-secret" });
		expect(opened.signals).toEqual([{ index: 0, kind: "webhook", url: "https://hook.example.com/x", secret: "firma" }]);
		expect(opened.pending).toBe("valor-nuevo");
	});

	test("aprobador distinto del pin: aborta sin abrir ninguna copia", async () => {
		const { input, fx } = await setup();
		const spy = spyOn(itemSecret, "openSealedItemKey");
		const impostor = await generateUserKeyPair();
		fx.material.approver = { publicKey: toBase64Url(impostor.publicKeyRaw), publicKeyId: await publicKeyId(impostor.publicKeyRaw) };
		await expectMismatch(openRunMaterial(input()));
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	test("id del aprobador que no corresponde a su pública", async () => {
		const { input, fx } = await setup();
		const other = await generateUserKeyPair();
		fx.material.approver = { publicKey: toBase64Url(other.publicKeyRaw), publicKeyId: fx.identity.ownerKeyId };
		await expectMismatch(openRunMaterial(input()));
	});

	test("copia run con senderKeyId ajeno o recipientKeyId que no es la llave de corrida", async () => {
		const { input, fx } = await setup();
		fx.material.entries[0].copy.senderKeyId = "A".repeat(22);
		await expectMismatch(openRunMaterial(input()));
		fx.material.entries[0].copy.senderKeyId = fx.identity.ownerKeyId;
		fx.material.entries[0].copy.recipientKeyId = "B".repeat(22);
		await expectMismatch(openRunMaterial(input()));
	});

	test("copia machine con recipientKeyId que no es la máquina", async () => {
		const { input, fx } = await setup();
		fx.material.entries[1].copy.recipientKeyId = fx.run.runKeyId;
		await expectMismatch(openRunMaterial(input()));
	});

	test("entrada con itemUid inesperado o rol item duplicado", async () => {
		const { input, fx } = await setup();
		const original = fx.material.entries[1].itemUid;
		fx.material.entries[1].itemUid = "OTHEROTHER01";
		await expectMismatch(openRunMaterial(input()));
		fx.material.entries[1].itemUid = original;
		const dup: RunMaterial = { ...fx.material, entries: [...fx.material.entries, fx.material.entries[0]] };
		await expectMismatch(openRunMaterial({ ...input(), material: dup }));
	});

	test("escenario completo: un server que firma con su propia llave y se declara aprobador", async () => {
		const { input, fx } = await setup();
		const evil = await generateUserKeyPair();
		const evilId = await publicKeyId(evil.publicKeyRaw);
		const forged = await fx.sealFor("run", itemSecret.generateItemKey(), ITEM, { ...evil, keyId: evilId });
		fx.material.approver = { publicKey: toBase64Url(evil.publicKeyRaw), publicKeyId: evilId };
		fx.material.entries = [{ ...fx.material.entries[0], copy: forged }, ...fx.material.entries.slice(1)];
		let value: unknown = null;
		const error = await rejection(openRunMaterial(input()).then((opened) => (value = opened)));
		expect(error.message).toBe(MESSAGES.approverMismatch);
		expect(value).toBeNull();
	});

	test("falta una entrada esperada", async () => {
		const { input } = await setup({ specs: SPECS.slice(0, 3) });
		await expectMismatch(openRunMaterial(input()));
	});

	test("el cifrador produce una pendiente que abre la llave del item con la versión siguiente", async () => {
		const { input } = await setup({ pending: null });
		const opened = await openRunMaterial(input());
		const ciphertext = await opened.itemCipher.encryptNew("valor-nuevo-2", 2);
		const key = opened.itemCipher[ITEM_KEY_PROBE]();
		expect(await itemSecret.decryptSecret(key, ciphertext, ITEM, 2)).toBe("valor-nuevo-2");
		opened.itemCipher.dispose();
	});

	test("una versión distinta de la siguiente no cifra nada", async () => {
		const { input } = await setup({ pending: null });
		const opened = await openRunMaterial(input());
		for (const version of [1, 3]) {
			const error = await rejection(opened.itemCipher.encryptNew("x", version));
			expect(error.message).toBe(MESSAGES.pendingVersionInvalid);
			expect(error.exitCode).toBe(EXIT.usage);
		}
		opened.itemCipher.dispose();
	});

	test("dispose deja la llave en ceros y el cifrador deja de andar", async () => {
		const { input } = await setup({ pending: null });
		const opened = await openRunMaterial(input());
		const key = opened.itemCipher[ITEM_KEY_PROBE]();
		expect(key.some((byte) => byte !== 0)).toBe(true);
		opened.itemCipher.dispose();
		expect(key.every((byte) => byte === 0)).toBe(true);
		const error = await rejection(opened.itemCipher.encryptNew("x", 2));
		expect(error.message).toBe(MESSAGES.itemKeyDisposed);
	});

	test("sin abrir (aprobador ajeno) no queda ningún cifrador", async () => {
		const { input, fx } = await setup();
		fx.material.entries[0].copy.senderKeyId = "A".repeat(22);
		await expectMismatch(openRunMaterial(input()));
	});

	test("con `needs` sin admin ni señales, el material completo se rechaza y el reducido se abre", async () => {
		const { input, fx } = await setup();
		await expectMismatch(openRunMaterial({ ...input(), needs: { admin: false, signals: [] } }));
		const reduced: RunMaterial = { ...fx.material, entries: [fx.material.entries[0]] };
		const opened = await openRunMaterial({ ...input(), material: reduced, needs: { admin: false, signals: [] } });
		expect(opened.admin).toBeNull();
		expect(opened.signals).toEqual([]);
		opened.itemCipher.dispose();
	});

	test("copia del item sellada por la máquina (sin la aprobación de esta corrida) se rechaza", async () => {
		const { input } = await setup({ specs: SPECS.map((spec) => (spec.role === "item" ? { ...spec, via: "machine" as const } : spec)) });
		const spy = spyOn(itemSecret, "openSealedItemKey");
		await expectMismatch(openRunMaterial(input()));
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	describe("atado a lo aprobado", () => {
		const cases: [string, (m: RunMaterial) => void][] = [
			["parámetro del proveedor", (m) => ((m.config.provider as { params: { username?: string; projectRef: string } }).params.projectRef = "zyxwvutsrqponmlkjihg")],
			["uid de una señal", (m) => ((m.config.signals[0] as { urlItemUid: string }).urlItemUid = ITEM)],
			["largo de la receta", (m) => ((m.recipe as { length: number }).length = 8)],
			["receta en null", (m) => (m.recipe = null)],
			["versión base", (m) => (m.baseVersion = 2)],
		];
		for (const [name, mutate] of cases) {
			test(`${name} distinto de lo aprobado: sale con la credencial y no descifra nada`, async () => {
				const { input, fx } = await setup();
				const decrypt = spyOn(itemSecret, "decryptSecret");
				fx.material = structuredClone(fx.material);
				mutate(fx.material);
				await expectMismatch(openRunMaterial(input()));
				expect(decrypt).not.toHaveBeenCalled();
			});
		}

		test("la receta aprobada distinta de la entregada no abre", async () => {
			const { input } = await setup({ approved: { recipe: { ...RECIPE, length: 40 } } });
			await expectMismatch(openRunMaterial(input()));
		});

		test("tipo, ensayo o revisión pedidos por la terminal distintos de lo aprobado", async () => {
			const { input } = await setup();
			await expectMismatch(openRunMaterial({ ...input(), approval: { kind: "set", dryRun: false, restoreRevision: null } }));
			await expectMismatch(openRunMaterial({ ...input(), approval: { kind: "rotate", dryRun: true, restoreRevision: null } }));
			await expectMismatch(openRunMaterial({ ...input(), approval: { kind: "rotate", dryRun: false, restoreRevision: 2 } }));
		});

		test("una copia de la corrida sellada sin digest (como en 1.2.x) se rechaza", async () => {
			const { input } = await setup({ legacyRunCopies: true });
			await expectMismatch(openRunMaterial(input()));
		});

		test("baseVersion ausente, no entero o menor que 1", async () => {
			for (const bad of [undefined, 0, 1.5, Number.NaN]) {
				const { input, fx } = await setup();
				(fx.material as { baseVersion: unknown }).baseVersion = bad;
				await expectMismatch(openRunMaterial(input()));
			}
		});

		test("pendiente con otra versión que base + 1, o item con otra versión que la esperada, falla cerrado", async () => {
			const { input, fx } = await setup();
			fx.material.pending = fx.material.pending && { ...fx.material.pending, newVersion: 5 };
			const error = await rejection(openRunMaterial(input()));
			expect(error.message).toBe(MESSAGES.materialInconsistent);
			const other = await setup();
			const promoted = await rejection(openRunMaterial({ ...other.input(), promoted: true }));
			expect(promoted.message).toBe(MESSAGES.materialInconsistent);
		});

		test("la restauración aprobada con su revisión abre", async () => {
			const { input } = await setup({ approved: { kind: "restore", restoreRevision: 3 } });
			const opened = await openRunMaterial({ ...input(), approval: { kind: "restore", dryRun: false, restoreRevision: 3 } });
			expect(opened.item.uid).toBe(ITEM);
			opened.itemCipher.dispose();
		});
	});
});
