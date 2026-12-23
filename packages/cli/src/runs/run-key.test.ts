import { describe, expect, test } from "bun:test";
import { publicKeyId } from "@wolfden-vault/core/crypto/keypair";
import { fromBase64Url } from "@wolfden-vault/core/crypto/encoding";
import { hashRunSecret } from "@wolfden-vault/core/protocol/runs";
import { createRunKey } from "./run-key.ts";

describe("createRunKey", () => {
	test("genera par, id de 22 caracteres, secreto wfd_run_ y su hash", async () => {
		const key = await createRunKey();
		expect(key.runKeyId).toHaveLength(22);
		expect(await publicKeyId(fromBase64Url(key.publicKey))).toBe(key.runKeyId);
		expect(key.secret.startsWith("wfd_run_")).toBe(true);
		expect(await hashRunSecret(key.secret)).toBe(key.authHash);
	});
});
