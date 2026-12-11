/**
 * Referencias a secrets: `wolfden://<Grupo>/<Título>[#username]` o `wolfden://<uid>[#username]`.
 * Se parte en la primera `/` (un `/` del grupo va como `%2F`) y se compara exacto, en NFC, SÓLO contra lo que la máquina ve (`GET /items`).
 * Sólo el sufijo exacto `#username` es un campo: cualquier otro `#` es parte del título (`Infra/Issue #42`).
 */
import { ITEM_UID_PATTERN } from "@wolfden-vault/core/crypto/item-secret";

import type { ApiItem } from "@wolfden-vault/core/protocol/api";

const PREFIX = "wolfden://";
const USERNAME_SUFFIX = "#username";

export type Reference = { raw: string; field: "secret" | "username" } & ({ kind: "uid"; uid: string } | { kind: "path"; group: string; title: string });

export function parseReference(value: string): Reference | null {
	if (!value.startsWith(PREFIX)) return null;
	let body = value.slice(PREFIX.length);
	let field: Reference["field"] = "secret";
	if (body.endsWith(USERNAME_SUFFIX)) {
		field = "username";
		body = body.slice(0, -USERNAME_SUFFIX.length);
	}
	if (ITEM_UID_PATTERN.test(body)) return { raw: value, field, kind: "uid", uid: body };
	const slash = body.indexOf("/");
	if (slash <= 0) return null;
	const group = body.slice(0, slash).replace(/%2F/gi, "/");
	const title = body.slice(slash + 1);
	if (!group || !title) return null;
	return { raw: value, field, kind: "path", group, title };
}

export type Resolution =
	| { ok: true; item: ApiItem; field: "secret" | "username" }
	| { ok: false; reason: "notFound" | "ambiguous" | "notDeliverable" | "noUsername"; candidates: string[]; detail?: ApiItem["reason"] };

export function resolveReferences(refs: Reference[], items: ApiItem[]): Resolution[] {
	return refs.map((ref): Resolution => {
		const matches =
			ref.kind === "uid"
				? items.filter((item) => item.uid === ref.uid)
				: items.filter((item) => item.groupTitle.normalize("NFC") === ref.group.normalize("NFC") && item.title.normalize("NFC") === ref.title.normalize("NFC"));
		if (matches.length === 0) return { ok: false, reason: "notFound", candidates: [] };
		if (matches.length > 1) return { ok: false, reason: "ambiguous", candidates: matches.map((item) => item.uid) };
		const item = matches[0];
		if (ref.field === "username") {
			if (item.username === null) return { ok: false, reason: "noUsername", candidates: [item.uid] };
			return { ok: true, item, field: "username" };
		}
		if (!item.deliverable) return { ok: false, reason: "notDeliverable", candidates: [item.uid], detail: item.reason };
		return { ok: true, item, field: "secret" };
	});
}
