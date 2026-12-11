import type { ApiItem, ItemsResult, MeResult, RevealResult, RevealedItem } from "@wolfden-vault/core/protocol/api";
import { toBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { encryptSecret, generateItemKey } from "@wolfden-vault/core/crypto/item-secret";
import { sealItemKey } from "@wolfden-vault/core/seal";
import { generateUserKeyPair, publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import type { ApiClient } from "../api-client.ts";
import type { MachineIdentity } from "../core/machine-keys.ts";
import type { Writer } from "../fetch-secrets.ts";
import type { CliSession } from "../session.ts";

export type FakeItem = { uid: string; group: string; title: string; username?: string | null; secret: string; reason?: ApiItem["reason"]; failCode?: string };

/** Sesión simulada con criptografía real: el CLI descifra de verdad lo que "entrega" el server falso. */
/** `listed` limita lo que devuelve `GET /items` (para simular una lista truncada); el reveal sigue entregando cualquier item del fake. */
export async function fakeSession(fakeItems: FakeItem[], options: { truncated?: boolean; listed?: string[] } = {}) {
	const machine = await generateUserKeyPair();
	const machineId = await publicKeyId(machine.publicKeyRaw);
	const owner = await generateUserKeyPair();
	const ownerId = await publicKeyId(owner.publicKeyRaw);
	const identity: MachineIdentity = { privateKey: machine.privateKey, publicKeyRaw: machine.publicKeyRaw, publicKeyId: machineId, ownerKeyId: ownerId };

	const delivered = new Map<string, RevealedItem>();
	for (const item of fakeItems) {
		const itemKey = generateItemKey();
		const wrap = await sealItemKey({
			senderPrivateKey: owner.privateKey,
			senderPublicRaw: owner.publicKeyRaw,
			senderKeyId: ownerId,
			recipientPublicRaw: machine.publicKeyRaw,
			recipientKeyId: machineId,
			itemKey,
			itemUid: item.uid,
			keyEpoch: 1,
		});
		delivered.set(item.uid, {
			ok: true,
			itemUid: item.uid,
			secretVersion: 1,
			keyEpoch: 1,
			ciphertext: await encryptSecret(itemKey, item.secret, item.uid, 1),
			copy: { recipientKeyId: machineId, senderKeyId: ownerId, senderUid: "OWNEROWNER01", senderPublicKey: toBase64Url(owner.publicKeyRaw), wrap },
		});
	}

	const calls = { items: 0, reveal: [] as string[][] };
	const list: ApiItem[] = fakeItems
		.filter((item) => !options.listed || options.listed.includes(item.uid))
		.map((item) => ({
			uid: item.uid,
			title: item.title,
			username: item.username ?? null,
			groupUid: `G${item.group}`,
			groupTitle: item.group,
			state: item.reason ? "pending" : "ready",
			deliverable: !item.reason,
			reason: item.reason ?? null,
		}));

	const api = {
		items: async (): Promise<ItemsResult> => {
			calls.items += 1;
			return { items: list, truncated: options.truncated ?? false };
		},
		reveal: async (uids: string[]): Promise<RevealResult> => {
			calls.reveal.push(uids);
			return {
				items: uids.map((uid) => {
					const fake = fakeItems.find((item) => item.uid === uid);
					if (fake?.failCode) return { ok: false as const, itemUid: uid, code: fake.failCode, message: "x" };
					return delivered.get(uid) ?? { ok: false as const, itemUid: uid, code: "VAULT_ITEM_NOT_FOUND", message: "x" };
				}),
			};
		},
	} as unknown as ApiClient;

	const session: CliSession = { api, identity, me: { owner: { uid: "OWNEROWNER01", name: "Dueño" } } as unknown as MeResult, server: "https://vault.example.com" };
	return { session, calls, delivered };
}

export function memoryWriter() {
	const chunks: string[] = [];
	const writer: Writer = {
		write(chunk) {
			chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
			return true;
		},
	};
	return { writer, text: () => chunks.join("") };
}
