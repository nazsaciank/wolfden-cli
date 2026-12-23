import { describe, expect, test } from "bun:test";
import { fakeSession } from "../fake-session.test-utils.ts";
import { EXIT, MESSAGES } from "../messages.ts";
import { resolveItemTarget } from "./item-target.ts";

describe("resolveItemTarget", () => {
	test("un uid válido no consulta /items", async () => {
		const fake = await fakeSession([]);
		expect(await resolveItemTarget("AbCdEfGhIjKl", fake.session)).toBe("AbCdEfGhIjKl");
		expect(fake.calls.items).toBe(0);
	});

	test("una referencia visible da su uid y una no visible pide copiar el comando", async () => {
		const fake = await fakeSession([{ uid: "AbCdEfGhIjKl", group: "Infra", title: "DB", secret: "s" }]);
		expect(await resolveItemTarget("wolfden://Infra/DB", fake.session)).toBe("AbCdEfGhIjKl");
		const error = await resolveItemTarget("wolfden://Infra/Otro", fake.session).catch((e) => e);
		expect(error.message).toBe(MESSAGES.itemNotVisible);
		expect(error.exitCode).toBe(EXIT.reference);
	});

	test("una referencia ambigua lista los candidatos limpios", async () => {
		const fake = await fakeSession([
			{ uid: "AbCdEfGhIjK1", group: "G", title: "T", secret: "a" },
			{ uid: "AbCdEfGhIjK2", group: "G", title: "T", secret: "b" },
		]);
		const error = await resolveItemTarget("wolfden://G/T", fake.session).catch((e) => e);
		expect(error.exitCode).toBe(EXIT.reference);
		expect(error.message).toContain("AbCdEfGhIjK1, AbCdEfGhIjK2");
	});

	test("algo que no es uid ni referencia es error de uso", async () => {
		const fake = await fakeSession([]);
		const error = await resolveItemTarget("basura", fake.session).catch((e) => e);
		expect(error.exitCode).toBe(EXIT.usage);
		expect(fake.calls.items).toBe(0);
	});

	test("una referencia con uid no consulta /items", async () => {
		const fake = await fakeSession([]);
		expect(await resolveItemTarget("wolfden://AbCdEfGhIjKl", fake.session)).toBe("AbCdEfGhIjKl");
		expect(fake.calls.items).toBe(0);
	});

	test("con la lista truncada una referencia por nombre falla cerrado", async () => {
		const fake = await fakeSession(
			[
				{ uid: "AbCdEfGhIjK1", group: "G", title: "T", secret: "a" },
				{ uid: "AbCdEfGhIjK2", group: "G", title: "T", secret: "b" },
			],
			{ truncated: true, listed: ["AbCdEfGhIjK1"] },
		);
		const error = await resolveItemTarget("wolfden://G/T", fake.session).catch((e) => e);
		expect(error.message).toBe(MESSAGES.itemListTruncated);
		expect(error.exitCode).toBe(EXIT.reference);
	});

	test("varios candidatos no entregables es ambiguo; uno solo se acepta", async () => {
		const two = await fakeSession([
			{ uid: "AbCdEfGhIjK1", group: "G", title: "T", secret: "a", reason: "keyPending" },
			{ uid: "AbCdEfGhIjK2", group: "G", title: "T", secret: "b", reason: "keyPending" },
		]);
		const error = await resolveItemTarget("wolfden://G/T", two.session).catch((e) => e);
		expect(error.exitCode).toBe(EXIT.reference);
		expect(error.message).toContain("AbCdEfGhIjK2");
		const one = await fakeSession([{ uid: "AbCdEfGhIjK1", group: "G", title: "T", secret: "a", reason: "keyPending" }]);
		expect(await resolveItemTarget("wolfden://G/T", one.session)).toBe("AbCdEfGhIjK1");
	});
});
