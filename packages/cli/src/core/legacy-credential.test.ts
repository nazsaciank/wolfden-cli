import { describe, expect, test } from "bun:test";
import { parseCredential, parseKeyHalf } from "@wolfden-vault/core/protocol/credential";
import { openMachinePrivateKey } from "./machine-keys.ts";

// Credencial generada por la versión 1.0.0 del CLI para un servidor ficticio; no regenerar: prueba que una credencial vieja sigue abriendo.
const FIXTURE = {
	credential:
		"wfd_cred_eyJ2IjoxLCJzZXJ2ZXIiOiJodHRwczovL3ZhdWx0LmV4YW1wbGUudGVzdCIsIm1hY2hpbmVVaWQiOiIyYk41NFVkbThWc1oiLCJvd25lclVpZCI6IkxlZ2FjeU93bmVyMSIsImFjY2VzcyI6IndmZF9hY2NfdUx1bU9RakViSDJsOGtWYU5fR2VhVS0zb0tUNlV1enhtaUxRbjhBdmZVMCIsImtleSI6IndmZF9rZXlfMmJONTRVZG04VnNaLmdGRlpSNzhXdmg0b0JaYjJjUDdyckEuRGJ2QXEyZU1ScTZ4QTViNmRmdVdzNzlaQ1pNOEpKaEViU01wSXdyVDJ4dy5LRXVHIn0",
	machineUid: "2bN54Udm8VsZ",
	publicKey: "BC1cvT5EyYzAEHU26oHje-xCaq052X73qSa6ufl3bLBjoOE_P5t2G1XSBdDnKaN1HqkeaSgrokO_btJGSUyUS10",
	publicKeyId: "40qa8JKMWJlKVl0_tbdOfg",
	privateKeyEnc:
		"v1.i0TEFDqkvKFSv6B7.vSfyidaC0uG8diPI1-WPh21w7HTHCUK4cK-k2Zt5zJ5qHEfzL_hZ2WMRc9xoTD4mChTbmXAfCTdoqLCE9x48Pe0TYBGSYMMjshvQyMZwB97DdYCftCXnmsr_AE8AApU4uxRo2f-OHHQjWiMzOQcunUqJx36XqF9GznZPns_mcXW_SoY1SiSEG_HbDuW33J1xKgWq9z9YmvyXRw",
	authHash: "e17e1730a7c2fa7436428d18feda19ed2a8f8376ef01d3940b1481d6b908fe56",
	ownerKeyId: "gFFZR78Wvh4oBZb2cP7rrA",
} as const;

describe("credencial del CLI 1.0.0", () => {
	test("parsea como v1 con el mismo machineUid", () => {
		const parsed = parseCredential(FIXTURE.credential);
		expect(parsed?.v).toBe(1);
		expect(parsed?.machineUid).toBe(FIXTURE.machineUid);
	});

	test("la mitad de llave abre la privada y conserva el pin del dueño", async () => {
		const parsed = parseCredential(FIXTURE.credential)!;
		expect(await parseKeyHalf(parsed.key)).not.toBeNull();
		const identity = await openMachinePrivateKey({ keyHalf: parsed.key, publicKey: FIXTURE.publicKey, publicKeyId: FIXTURE.publicKeyId, privateKeyEnc: FIXTURE.privateKeyEnc });
		expect(identity.ownerKeyId).toBe(FIXTURE.ownerKeyId);
		expect(identity.publicKeyId).toBe(FIXTURE.publicKeyId);
	});
});
