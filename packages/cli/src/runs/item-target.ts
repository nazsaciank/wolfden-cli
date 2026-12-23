import { ITEM_UID_PATTERN } from "@wolfden-vault/core/crypto/item-secret";
import { CliError } from "../cli-error.ts";
import { parseReference, resolveReferences } from "../core/reference.ts";
import { sanitizeTerminalText } from "../core/sanitize.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import type { CliSession } from "../session.ts";

/** Resuelve el item que indicó la persona: un uid directo, o una referencia contra lo que esta máquina ve. */
export async function resolveItemTarget(raw: string, session: Pick<CliSession, "api">): Promise<string> {
	if (ITEM_UID_PATTERN.test(raw)) return raw;
	const reference = parseReference(raw);
	if (!reference) throw new CliError(MESSAGES.itemReferenceInvalid, EXIT.usage);
	const { items } = await session.api.items();
	const [resolution] = resolveReferences([{ ...reference, field: "secret" }], items);
	if (resolution.ok) return resolution.item.uid;
	if (resolution.reason === "ambiguous") {
		throw new CliError(MESSAGES.itemReferenceAmbiguous(resolution.candidates.map((uid) => sanitizeTerminalText(uid, 64))), EXIT.reference);
	}
	if (resolution.reason === "notDeliverable") return resolution.candidates[0];
	throw new CliError(MESSAGES.itemNotVisible, EXIT.reference);
}
