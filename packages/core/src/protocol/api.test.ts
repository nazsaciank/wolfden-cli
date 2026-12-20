import { describe, expect, test } from "bun:test";

import { LinkConfirmBody } from "./api.ts";
import type { LinkConfirmResult, LinkInitResult, LinkStatusGranted, LinkStatusResult } from "./api.ts";

describe("LinkConfirmBody", () => {
	test("acepta saved y aborted", () => {
		expect(LinkConfirmBody.safeParse({ outcome: "saved" }).success).toBe(true);
		expect(LinkConfirmBody.safeParse({ outcome: "aborted" }).success).toBe(true);
	});

	test("rechaza otro resultado, el vacío y claves extra", () => {
		expect(LinkConfirmBody.safeParse({ outcome: "ok" }).success).toBe(false);
		expect(LinkConfirmBody.safeParse({}).success).toBe(false);
		expect(LinkConfirmBody.safeParse({ outcome: "saved", extra: 1 }).success).toBe(false);
	});
});

describe("tipos del vínculo", () => {
	test("cada rama de LinkStatusResult compila", () => {
		const granted: LinkStatusGranted = {
			status: "authorized",
			machine: { uid: "m", name: "n", kind: "laptop", expiresAt: "2030-01-01T00:00:00.000Z" },
			owner: { uid: "o", name: "n", publicKey: "k", publicKeyId: "i" },
		};
		const all: LinkStatusResult[] = [{ status: "pending" }, { status: "expired" }, { status: "denied" }, { status: "denied", reason: "keyMismatch" }, granted, { ...granted, status: "approved" }];
		const init: LinkInitResult = { machineUid: "m", linkToken: "t", expiresAt: "x" };
		const confirmed: LinkConfirmResult[] = [{ outcome: "aborted" }, { outcome: "saved", machine: granted.machine, itemCount: 1, groupCount: 1 }];
		expect(all.length + confirmed.length).toBe(8);
		expect(init.browserLogin).toBeUndefined();
	});
});
