import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { encryptSecret, generateItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { RotationConfig, RunMaterial, RunMaterialEntry } from "@wolfden-vault/core/protocol/runs";
import { sealItemKey } from "@wolfden-vault/core/seal";
import type { MachineIdentity } from "./core/machine-keys.ts";
import { createRunKey, type RunKey } from "./runs/run-key.ts";

type Pair = { publicKeyRaw: Uint8Array; privateKey: CryptoKey; keyId: string };

async function pair(): Promise<Pair> {
	const generated = await generateUserKeyPair();
	return { ...generated, keyId: await publicKeyId(generated.publicKeyRaw) };
}

export type EntrySpec = { role: RunMaterialEntry["role"]; itemUid: string; signalIndex?: number; value: string | null; via?: "run" | "machine"; username?: string | null };

/** Arma material de corrida con cripto real: el "aprobador" es un dueño simulado que sella para la llave de corrida y para la máquina. */
export async function runMaterialFixture(input: { entries: EntrySpec[]; config: RotationConfig; pending?: string | null; keyEpoch?: number }) {
	const owner = await pair();
	const machine = await pair();
	const run: RunKey = await createRunKey();
	const identity: MachineIdentity = { privateKey: machine.privateKey, publicKeyRaw: machine.publicKeyRaw, publicKeyId: machine.keyId, ownerKeyId: owner.keyId };
	const keyEpoch = input.keyEpoch ?? 1;

	const sealFor = async (via: "run" | "machine", itemKey: Uint8Array, itemUid: string, sender: Pair = owner) => {
		const recipient = via === "run" ? { raw: run.publicKeyRaw, id: run.runKeyId } : { raw: machine.publicKeyRaw, id: machine.keyId };
		const wrap = await sealItemKey({
			senderPrivateKey: sender.privateKey,
			senderPublicRaw: sender.publicKeyRaw,
			senderKeyId: sender.keyId,
			recipientPublicRaw: recipient.raw,
			recipientKeyId: recipient.id,
			itemKey,
			itemUid,
			keyEpoch,
		});
		return { via, wrap, recipientKeyId: recipient.id, senderKeyId: sender.keyId };
	};

	const entries: RunMaterialEntry[] = [];
	let itemKeyOfItem: Uint8Array | null = null;
	for (const spec of input.entries) {
		const itemKey = generateItemKey();
		if (spec.role === "item") itemKeyOfItem = itemKey;
		entries.push({
			role: spec.role,
			signalIndex: spec.signalIndex,
			itemUid: spec.itemUid,
			keyEpoch,
			secretVersion: 1,
			ciphertext: spec.value === null ? null : await encryptSecret(itemKey, spec.value, spec.itemUid, 1),
			username: spec.username ?? null,
			copy: await sealFor(spec.via ?? "run", itemKey, spec.itemUid),
		});
	}
	const pending =
		input.pending && itemKeyOfItem
			? { ciphertext: await encryptSecret(itemKeyOfItem, input.pending, input.entries.find((spec) => spec.role === "item")?.itemUid ?? "", 2), newVersion: 2, keyEpoch }
			: null;

	const material: RunMaterial = {
		approver: { publicKey: toBase64Url(owner.publicKeyRaw), publicKeyId: owner.keyId },
		config: input.config,
		recipe: null,
		entries,
		pending,
	};
	return { identity, run, material, owner, machine, sealFor };
}

export { generateItemKey, encryptSecret };
