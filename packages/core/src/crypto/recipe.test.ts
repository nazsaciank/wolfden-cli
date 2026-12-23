import { describe, expect, test } from "bun:test";
import {
	DATABASE_PASSWORD_RECIPE,
	LEGACY_RECIPE,
	MIN_RECIPE_BITS,
	RecipeSchema,
	generateFromRecipe,
	isWeakRecipe,
	randomIndex,
	recipeBits,
	resolveRecipe,
	type Recipe,
	type RandomFill,
} from "./recipe.ts";
import { EFF_LARGE_WORDLIST } from "./wordlist-eff.ts";

function lcg(seed: number): RandomFill {
	let state = seed;
	return (buffer) => {
		for (let i = 0; i < buffer.length; i++) {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			buffer[i] = state;
		}
		return buffer;
	};
}

type PasswordRecipe = Extract<Recipe, { type: "password" }>;
const legacy = LEGACY_RECIPE as PasswordRecipe;
const password = (overrides: Partial<PasswordRecipe> = {}): Recipe => ({ ...legacy, ...overrides });

describe("recipeBits", () => {
	test("la receta de base de datos ronda los 190,5 bits y no es débil", () => {
		expect(recipeBits(DATABASE_PASSWORD_RECIPE)).toBeCloseTo(32 * Math.log2(62), 6);
		expect(recipeBits(DATABASE_PASSWORD_RECIPE)).toBeCloseTo(190.5, 1);
		expect(isWeakRecipe(DATABASE_PASSWORD_RECIPE)).toBe(false);
	});

	test("un pin de 6 dígitos es débil pero igual se genera", async () => {
		const recipe: Recipe = { type: "pin", length: 6 };
		expect(recipeBits(recipe)).toBeCloseTo(19.93, 1);
		expect(isWeakRecipe(recipe)).toBe(true);
		expect(await generateFromRecipe(recipe)).toMatch(/^[0-9]{6}$/);
	});

	test("hex, base64url, uuid y frase", () => {
		expect(recipeBits({ type: "hex", bytes: 32 })).toBe(256);
		expect(recipeBits({ type: "base64url", bytes: 32 })).toBe(256);
		expect(recipeBits({ type: "uuid" })).toBe(122);
		expect(recipeBits({ type: "phrase", words: 6, separator: "-", capitalize: false })).toBeCloseTo(6 * Math.log2(7776), 6);
	});

	test("el piso es de 64 bits", () => {
		expect(MIN_RECIPE_BITS).toBe(64);
		expect(isWeakRecipe({ type: "hex", bytes: 8 })).toBe(false);
		expect(isWeakRecipe({ type: "hex", bytes: 7 })).toBe(true);
	});

	test("excluir ambiguos baja el alfabeto efectivo", () => {
		const base = recipeBits(password({ symbols: false }));
		const without = recipeBits(password({ symbols: false, excludeAmbiguous: true }));
		expect(without).toBeCloseTo(20 * Math.log2(62 - 6), 6);
		expect(without).toBeLessThan(base);
	});
});

describe("generateFromRecipe", () => {
	test("hex de 32 bytes da 64 caracteres", async () => {
		expect(await generateFromRecipe({ type: "hex", bytes: 32 })).toMatch(/^[0-9a-f]{64}$/);
	});

	test("base64url de 32 bytes da 43 caracteres", async () => {
		expect(await generateFromRecipe({ type: "base64url", bytes: 32 })).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	test("uuid es un v4 canónico", async () => {
		for (let i = 0; i < 50; i++) expect(await generateFromRecipe({ type: "uuid" })).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	});

	test("frase de seis palabras de la lista unidas por el separador", async () => {
		const phrase = await generateFromRecipe({ type: "phrase", words: 6, separator: "-", capitalize: false });
		const words = phrase.split("-");
		expect(words.length).toBeGreaterThanOrEqual(6);
		const list = new Set(EFF_LARGE_WORDLIST);
		const deterministic = await generateFromRecipe({ type: "phrase", words: 6, separator: " ", capitalize: false }, lcg(7));
		for (const word of deterministic.split(" ")) expect(list.has(word)).toBe(true);
		expect(deterministic.split(" ").length).toBe(6);
	});

	test("capitalize sube la primera letra de cada palabra", async () => {
		const phrase = await generateFromRecipe({ type: "phrase", words: 4, separator: " ", capitalize: true }, lcg(3));
		for (const word of phrase.split(" ")) expect(word[0]).toBe(word[0].toUpperCase());
	});

	test("excludeAmbiguous nunca emite 0 O o 1 l I |", async () => {
		const recipe = password({ length: 64, excludeAmbiguous: true });
		for (let i = 0; i < 100; i++) expect(await generateFromRecipe(recipe)).not.toMatch(/[0Oo1lI|]/);
	});

	test("requireEachClass incluye una de cada clase habilitada", async () => {
		const recipe = password({ length: 4, symbols: true });
		for (let i = 0; i < 200; i++) {
			const value = await generateFromRecipe(recipe);
			expect(value).toMatch(/[A-Z]/);
			expect(value).toMatch(/[a-z]/);
			expect(value).toMatch(/[0-9]/);
			expect(value).toMatch(/[!@#$%&*\-_=+?]/);
		}
	});

	test("LEGACY_RECIPE reproduce el generador anterior para el mismo fill", async () => {
		expect(LEGACY_RECIPE).toMatchObject({
			type: "password",
			length: 20,
			upper: true,
			lower: true,
			digits: true,
			symbols: true,
			excludeAmbiguous: false,
			requireEachClass: true,
		});
		expect(await generateFromRecipe(LEGACY_RECIPE, lcg(12345))).toBe("m@dM4TmZl+?CYrbHV*q0");
	});

	test("DATABASE_PASSWORD_RECIPE da 32 alfanuméricos", async () => {
		expect(await generateFromRecipe(DATABASE_PASSWORD_RECIPE)).toMatch(/^[A-Za-z0-9]{32}$/);
	});

	test("un alfabeto vacío falla", async () => {
		await expect(generateFromRecipe(password({ upper: false, lower: false, digits: false, symbols: true, symbolSet: "|", excludeAmbiguous: true }))).rejects.toThrow();
	});
});

describe("randomIndex", () => {
	test("descarta el valor en la zona de rechazo", () => {
		const values = [0xffffffff, 5];
		let calls = 0;
		const fill: RandomFill = (buffer) => {
			buffer[0] = values[calls++];
			return buffer;
		};
		expect(randomIndex(74, fill)).toBe(5);
		expect(calls).toBe(2);
	});
});

describe("resolveRecipe", () => {
	test("usa la del item, luego la de base de datos con proveedor y por último la anterior", () => {
		const own: Recipe = { type: "hex", bytes: 16 };
		expect(resolveRecipe(own, true)).toBe(own);
		expect(resolveRecipe(null, true)).toBe(DATABASE_PASSWORD_RECIPE);
		expect(resolveRecipe(undefined, false)).toBe(LEGACY_RECIPE);
	});
});

describe("RecipeSchema", () => {
	const ok = (value: unknown) => RecipeSchema.safeParse(value).success;

	test("acepta las recetas predefinidas", () => {
		expect(ok(LEGACY_RECIPE)).toBe(true);
		expect(ok(DATABASE_PASSWORD_RECIPE)).toBe(true);
		expect(ok({ type: "uuid" })).toBe(true);
		expect(ok({ type: "phrase", words: 6, separator: "-", capitalize: true })).toBe(true);
	});

	test("rechaza password sin clases o con largo fuera de rango", () => {
		expect(ok({ ...LEGACY_RECIPE, upper: false, lower: false, digits: false, symbols: false })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, length: 0 })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, length: 257 })).toBe(false);
	});

	test("rechaza bytes, words y pin fuera de rango", () => {
		expect(ok({ type: "hex", bytes: 0 })).toBe(false);
		expect(ok({ type: "hex", bytes: 257 })).toBe(false);
		expect(ok({ type: "base64url", bytes: 257 })).toBe(false);
		expect(ok({ type: "phrase", words: 0, separator: "-", capitalize: false })).toBe(false);
		expect(ok({ type: "phrase", words: 21, separator: "-", capitalize: false })).toBe(false);
		expect(ok({ type: "pin", length: 3 })).toBe(false);
	});

	test("rechaza symbolSet con espacio, comillas o más de 40 caracteres", () => {
		expect(ok({ ...LEGACY_RECIPE, symbolSet: "a b" })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, symbolSet: "a'b" })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, symbolSet: 'a"b' })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, symbolSet: "!".repeat(41) })).toBe(false);
		expect(ok({ ...LEGACY_RECIPE, symbolSet: "!@#" })).toBe(true);
	});

	test("rechaza claves extra y el mensaje es un id estable", () => {
		expect(ok({ type: "uuid", extra: 1 })).toBe(false);
		const result = RecipeSchema.safeParse({ type: "hex", bytes: 0 });
		expect(result.success).toBe(false);
		if (!result.success) expect(result.error.issues.every((issue) => issue.message === "recipe.invalid")).toBe(true);
	});
});
