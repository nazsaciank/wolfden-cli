import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { decryptSecret, encryptSecret, openSealedItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { RotationConfig, RunMaterial, RunMaterialEntry } from "@wolfden-vault/core/protocol/runs";
import { CliError } from "../cli-error.ts";
import type { MachineIdentity } from "../core/machine-keys.ts";
import { EXIT, MESSAGES } from "../messages.ts";

/** Sólo para tests: expone la llave interna para comprobar que `dispose()` la pone en ceros. */
export const ITEM_KEY_PROBE = Symbol("itemKeyProbe");

/**
 * Cifra el valor nuevo con la llave del item que rota. La llave vive hasta que se cifra la pendiente (sin ella no hay pendiente que guardar) y el caller
 * tiene que llamar a `dispose()` en un `finally`: ahí se pone en ceros. El CLI nunca sella ni entrega esta llave a nadie.
 */
export type ItemCipher = {
	encryptNew(value: string, newVersion: number): Promise<string>;
	dispose(): void;
	[ITEM_KEY_PROBE]: () => Uint8Array;
};

export type OpenedRunMaterial = {
	item: { uid: string; value: string | null; secretVersion: number; keyEpoch: number };
	itemCipher: ItemCipher;
	admin: { username: string | null; secret: string } | null;
	signals: { index: number; kind: "deployHook" | "webhook"; url: string; secret: string | null }[];
	pending: string | null;
};

export type OpenRunMaterialInput = {
	identity: MachineIdentity;
	run: { uid: string; runKeyId: string; privateKey: CryptoKey; publicKeyRaw: Uint8Array };
	expected: { itemUid: string; adminItemUid: string | null; signals: RotationConfig["signals"] };
	material: RunMaterial;
	/** Lo que el server tiene que entregar según los pasos de la corrida; sin esto se espera todo lo de la configuración. */
	needs?: { admin: boolean; signals: number[] };
};

function mismatch(): CliError {
	return new CliError(MESSAGES.approverMismatch, EXIT.credential);
}

type Slots = {
	item: RunMaterialEntry | null;
	admin: RunMaterialEntry | null;
	urls: Map<number, RunMaterialEntry>;
	secrets: Map<number, RunMaterialEntry>;
};

/** Valida la forma completa del material contra lo que el CLI pidió, antes de abrir nada */
function classify(input: OpenRunMaterialInput): Slots {
	const { expected, material, identity, run } = input;
	const needsAdmin = input.needs?.admin ?? true;
	const needsSignals = input.needs?.signals ?? expected.signals.map((_, index) => index);
	const slots: Slots = { item: null, admin: null, urls: new Map(), secrets: new Map() };
	for (const entry of material.entries) {
		const { copy } = entry;
		if (copy.senderKeyId !== identity.ownerKeyId) throw mismatch();
		if (copy.via !== "run" && copy.via !== "machine") throw mismatch();
		if (copy.recipientKeyId !== (copy.via === "run" ? run.runKeyId : identity.publicKeyId)) throw mismatch();

		if (entry.role === "item") {
			// La llave del item que rota sólo vale si el dueño la selló para ESTA corrida: una copia de máquina saltearía su aprobación.
			if (copy.via !== "run") throw mismatch();
			if (slots.item || entry.itemUid !== expected.itemUid) throw mismatch();
			slots.item = entry;
		} else if (entry.role === "admin") {
			if (slots.admin || !needsAdmin || expected.adminItemUid === null || entry.itemUid !== expected.adminItemUid) throw mismatch();
			slots.admin = entry;
		} else {
			const index = entry.signalIndex;
			if (index === undefined || !Number.isInteger(index)) throw mismatch();
			const signal = expected.signals[index];
			if (!signal || !needsSignals.includes(index)) throw mismatch();
			if (entry.role === "signalUrl") {
				if (slots.urls.has(index) || entry.itemUid !== signal.urlItemUid) throw mismatch();
				slots.urls.set(index, entry);
			} else if (entry.role === "signalSecret") {
				if (slots.secrets.has(index) || signal.kind !== "webhook" || entry.itemUid !== signal.secretItemUid) throw mismatch();
				slots.secrets.set(index, entry);
			} else {
				throw mismatch();
			}
		}
	}
	return slots;
}

/**
 * Abre el material de una corrida. El aprobador y cada copia se validan contra el `ownerKeyId` fijado en la credencial (nunca contra lo que diga el server),
 * y todas las entradas contra lo que el CLI pidió, antes de abrir la primera. Cualquier violación aborta sin devolver ningún valor.
 */
export async function openRunMaterial(input: OpenRunMaterialInput): Promise<OpenedRunMaterial> {
	const { identity, run, material, expected } = input;
	const { approver } = material;

	if (approver.publicKeyId !== identity.ownerKeyId) throw mismatch();
	let approverRaw: Uint8Array;
	try {
		approverRaw = fromBase64Url(approver.publicKey);
		if ((await publicKeyId(approverRaw)) !== approver.publicKeyId) throw mismatch();
	} catch {
		throw mismatch();
	}
	if (material.config.adminItemUid !== expected.adminItemUid) throw mismatch();

	const slots = classify(input);
	if (!slots.item) throw mismatch();
	const needsAdmin = input.needs?.admin ?? true;
	const needsSignals = input.needs?.signals ?? expected.signals.map((_, index) => index);
	for (const [index, signal] of expected.signals.entries()) {
		if (!needsSignals.includes(index)) continue;
		if (!slots.urls.has(index)) throw mismatch();
		if (signal.kind === "webhook" && !slots.secrets.has(index)) throw mismatch();
	}
	if (needsAdmin && expected.adminItemUid !== null && !slots.admin) throw mismatch();

	const keys: Uint8Array[] = [];
	let rotatingKey: Uint8Array | null = null;
	const open = async (entry: RunMaterialEntry, keep = false): Promise<{ itemKey: Uint8Array; text: string | null }> => {
		const viaRun = entry.copy.via === "run";
		let itemKey: Uint8Array;
		try {
			itemKey = await openSealedItemKey({
				privateKey: viaRun ? run.privateKey : identity.privateKey,
				ownPublicRaw: viaRun ? run.publicKeyRaw : identity.publicKeyRaw,
				ownKeyId: entry.copy.recipientKeyId,
				senderPublicRaw: approverRaw,
				senderKeyId: identity.ownerKeyId,
				wrap: entry.copy.wrap,
				itemUid: entry.itemUid,
				keyEpoch: entry.keyEpoch,
			});
		} catch {
			throw mismatch();
		}
		// La llave del item que rota no se pisa acá: queda en el cifrador hasta `dispose()`.
		if (keep) rotatingKey = itemKey;
		else keys.push(itemKey);
		const text = entry.ciphertext === null ? null : await decryptSecret(itemKey, entry.ciphertext, entry.itemUid, entry.secretVersion);
		return { itemKey, text };
	};

	try {
		const itemEntry = slots.item;
		const opened = await open(itemEntry, true);
		let pending: string | null = null;
		if (material.pending) {
			if (material.pending.keyEpoch !== itemEntry.keyEpoch) throw mismatch();
			pending = await decryptSecret(opened.itemKey, material.pending.ciphertext, itemEntry.itemUid, material.pending.newVersion);
		}

		let admin: OpenedRunMaterial["admin"] = null;
		if (slots.admin) {
			const adminOpened = await open(slots.admin);
			if (adminOpened.text === null) throw mismatch();
			admin = { username: slots.admin.username, secret: adminOpened.text };
		}

		const signals: OpenedRunMaterial["signals"] = [];
		for (const [index, signal] of expected.signals.entries()) {
			if (!needsSignals.includes(index)) continue;
			const url = await open(slots.urls.get(index) as RunMaterialEntry);
			if (url.text === null) throw mismatch();
			let secret: string | null = null;
			if (signal.kind === "webhook") secret = (await open(slots.secrets.get(index) as RunMaterialEntry)).text;
			signals.push({ index, kind: signal.kind, url: url.text, secret });
		}

		const itemKey = opened.itemKey;
		let disposed = false;
		const itemCipher: ItemCipher = {
			async encryptNew(value, newVersion) {
				if (disposed) throw new CliError(MESSAGES.itemKeyDisposed, EXIT.error);
				if (newVersion !== itemEntry.secretVersion + 1) throw new CliError(MESSAGES.pendingVersionInvalid, EXIT.usage);
				return encryptSecret(itemKey, value, itemEntry.itemUid, newVersion);
			},
			dispose() {
				disposed = true;
				itemKey.fill(0);
			},
			[ITEM_KEY_PROBE]: () => itemKey,
		};
		return { item: { uid: itemEntry.itemUid, value: opened.text, secretVersion: itemEntry.secretVersion, keyEpoch: itemEntry.keyEpoch }, itemCipher, admin, signals, pending };
	} catch (error) {
		(rotatingKey as Uint8Array | null)?.fill(0);
		throw error;
	} finally {
		for (const key of keys) key.fill(0);
	}
}
