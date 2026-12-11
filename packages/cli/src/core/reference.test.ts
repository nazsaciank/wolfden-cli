import { describe, expect, test } from "bun:test";

import type { ApiItem } from "@wolfden-vault/core/protocol/api";

import { parseReference, resolveReferences } from "./reference.ts";

function subset(actual: unknown, expected: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.keys(expected).map((key) => [key, (actual as Record<string, unknown>)[key]]));
}

function item(overrides: Partial<ApiItem>): ApiItem {
	return { uid: "abcdefghijkl", title: "DB", username: "root", groupUid: "gggggggggggg", groupTitle: "Infra", state: "ready", deliverable: true, reason: null, ...overrides };
}

describe("parseReference", () => {
	test("uid", () => {
		expect(parseReference("wolfden://abcdefghijkl")).toEqual({ raw: "wolfden://abcdefghijkl", field: "secret", kind: "uid", uid: "abcdefghijkl" });
	});

	test("grupo y título, partiendo en la primera /", () => {
		expect(subset(parseReference("wolfden://Infra/DB/primaria"), { kind: "path", group: "Infra", title: "DB/primaria", field: "secret" })).toEqual({
			kind: "path",
			group: "Infra",
			title: "DB/primaria",
			field: "secret",
		});
	});

	test("%2F en el grupo", () => {
		expect(subset(parseReference("wolfden://Mi%2FGrupo/X"), { kind: "path", group: "Mi/Grupo", title: "X" })).toEqual({ kind: "path", group: "Mi/Grupo", title: "X" });
	});

	test("#username es el único sufijo de campo: otro # queda en el título", () => {
		expect(subset(parseReference("wolfden://Infra/DB#username"), { title: "DB", field: "username" })).toEqual({ title: "DB", field: "username" });
		expect(subset(parseReference("wolfden://Prod/Token C#"), { title: "Token C#", field: "secret" })).toEqual({ title: "Token C#", field: "secret" });
		expect(subset(parseReference("wolfden://Infra/Issue #42"), { title: "Issue #42", field: "secret" })).toEqual({ title: "Issue #42", field: "secret" });
		expect(subset(parseReference("wolfden://Infra/Issue #42#username"), { title: "Issue #42", field: "username" })).toEqual({ title: "Issue #42", field: "username" });
		expect(parseReference("wolfden://abcdefghijkl#otra")).toBeNull();
	});

	test("sin prefijo o vacío", () => {
		expect(parseReference("Infra/DB")).toBeNull();
		expect(parseReference("wolfden://")).toBeNull();
		expect(parseReference("wolfden://Infra/")).toBeNull();
	});
});

describe("resolveReferences", () => {
	test("un match exacto", () => {
		const ref = parseReference("wolfden://Infra/DB")!;
		const [result] = resolveReferences([ref], [item({}), item({ uid: "zzzzzzzzzzzz", title: "Otro" })]);
		expect(subset(result, { ok: true, field: "secret" })).toEqual({ ok: true, field: "secret" });
	});

	test("NFC y NFD coinciden", () => {
		const ref = parseReference("wolfden://Infra/Conexión")!;
		const [result] = resolveReferences([ref], [item({ title: "Conexión" })]);
		expect(result.ok).toBe(true);
	});

	test("ambigua lista los uids", () => {
		const ref = parseReference("wolfden://Infra/DB")!;
		const [result] = resolveReferences([ref], [item({}), item({ uid: "mmmmmmmmmmmm" })]);
		expect(subset(result, { ok: false, reason: "ambiguous", candidates: ["abcdefghijkl", "mmmmmmmmmmmm"] })).toEqual({
			ok: false,
			reason: "ambiguous",
			candidates: ["abcdefghijkl", "mmmmmmmmmmmm"],
		});
	});

	test("notFound", () => {
		const ref = parseReference("wolfden://Infra/Nada")!;
		expect(subset(resolveReferences([ref], [item({})])[0], { ok: false, reason: "notFound" })).toEqual({ ok: false, reason: "notFound" });
	});

	test("no entregable lleva el motivo", () => {
		const ref = parseReference("wolfden://abcdefghijkl")!;
		expect(
			subset(resolveReferences([ref], [item({ deliverable: false, reason: "confirmOnReveal" })])[0], { ok: false, reason: "notDeliverable", detail: "confirmOnReveal" }),
		).toEqual({ ok: false, reason: "notDeliverable", detail: "confirmOnReveal" });
	});

	test("#username sin username es noUsername", () => {
		const ref = parseReference("wolfden://Infra/DB#username")!;
		expect(subset(resolveReferences([ref], [item({ username: null })])[0], { ok: false, reason: "noUsername" })).toEqual({ ok: false, reason: "noUsername" });
		expect(subset(resolveReferences([ref], [item({})])[0], { ok: true, field: "username" })).toEqual({ ok: true, field: "username" });
	});
});
