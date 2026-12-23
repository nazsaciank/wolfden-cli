import z from "zod";
import { CoreError } from "./errors.ts";
import { toBase64Url } from "./encoding.ts";

export type RandomFill = (buffer: Uint32Array) => Uint32Array;

const defaultFill: RandomFill = (buffer) => globalThis.crypto.getRandomValues(buffer);

const invalid = "recipe.invalid";

export const MIN_RECIPE_BITS = 64;
export const AMBIGUOUS_CHARS = "0Oo1lI|";
export const DEFAULT_SYMBOLS = "!@#$%&*-_=+?";
const WORDLIST_SIZE = 7776;

const CLASS_CHARSETS = {
	upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
	lower: "abcdefghijklmnopqrstuvwxyz",
	digits: "0123456789",
} as const;

const SYMBOL_SET_PATTERN = /^[\x21\x23-\x26\x28-\x5f\x61-\x7e]{1,40}$/;
const SEPARATOR_PATTERN = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{0,3}$/u;

const PasswordRecipe = z
	.strictObject(
		{
			type: z.literal("password", invalid),
			length: z.number(invalid).int(invalid).min(4, invalid).max(256, invalid),
			upper: z.boolean(invalid),
			lower: z.boolean(invalid),
			digits: z.boolean(invalid),
			symbols: z.boolean(invalid),
			symbolSet: z.string(invalid).regex(SYMBOL_SET_PATTERN, invalid).optional(),
			excludeAmbiguous: z.boolean(invalid),
			requireEachClass: z.boolean(invalid),
		},
		invalid,
	)
	.refine((recipe) => recipe.upper || recipe.lower || recipe.digits || recipe.symbols, invalid);

const bytesField = z.number(invalid).int(invalid).min(1, invalid).max(256, invalid);

export const RecipeSchema = z.discriminatedUnion(
	"type",
	[
		PasswordRecipe,
		z.strictObject({ type: z.literal("hex", invalid), bytes: bytesField }, invalid),
		z.strictObject({ type: z.literal("base64url", invalid), bytes: bytesField }, invalid),
		z.strictObject({ type: z.literal("uuid", invalid) }, invalid),
		z.strictObject({ type: z.literal("pin", invalid), length: z.number(invalid).int(invalid).min(4, invalid).max(64, invalid) }, invalid),
		z.strictObject(
			{
				type: z.literal("phrase", invalid),
				words: z.number(invalid).int(invalid).min(1, invalid).max(20, invalid),
				separator: z.string(invalid).regex(SEPARATOR_PATTERN, invalid),
				capitalize: z.boolean(invalid),
			},
			invalid,
		),
	],
	invalid,
);
export type Recipe = z.infer<typeof RecipeSchema>;
export type RecipeInput = z.input<typeof RecipeSchema>;

export const LEGACY_RECIPE: Recipe = { type: "password", length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, requireEachClass: true };

export const DATABASE_PASSWORD_RECIPE: Recipe = {
	type: "password",
	length: 32,
	upper: true,
	lower: true,
	digits: true,
	symbols: false,
	excludeAmbiguous: false,
	requireEachClass: true,
};

/** Entero uniforme en `[0, max)`: descarta los valores que sesgarían el módulo. */
export function randomIndex(max: number, fill: RandomFill = defaultFill): number {
	const limit = 2 ** 32 - (2 ** 32 % max);
	const buffer = new Uint32Array(1);
	let value: number;
	do {
		value = fill(buffer)[0];
	} while (value >= limit);
	return value % max;
}

function passwordClasses(recipe: Extract<Recipe, { type: "password" }>): string[] {
	const sets: string[] = [];
	if (recipe.upper) sets.push(CLASS_CHARSETS.upper);
	if (recipe.lower) sets.push(CLASS_CHARSETS.lower);
	if (recipe.digits) sets.push(CLASS_CHARSETS.digits);
	if (recipe.symbols) sets.push(recipe.symbolSet ?? DEFAULT_SYMBOLS);
	return sets.map((set) => [...new Set(set)].filter((char) => !(recipe.excludeAmbiguous && AMBIGUOUS_CHARS.includes(char))).join("")).filter((set) => set.length > 0);
}

/** La frase se calcula sin sumar el separador ni las mayúsculas: subestimar la entropía es el lado seguro. */
export function recipeBits(recipe: Recipe): number {
	switch (recipe.type) {
		case "password": {
			const alphabet = new Set(passwordClasses(recipe).join(""));
			return alphabet.size > 1 ? recipe.length * Math.log2(alphabet.size) : 0;
		}
		case "hex":
		case "base64url":
			return recipe.bytes * 8;
		case "uuid":
			return 122;
		case "pin":
			return recipe.length * Math.log2(10);
		case "phrase":
			return recipe.words * Math.log2(WORDLIST_SIZE);
	}
}

export function isWeakRecipe(recipe: Recipe): boolean {
	return recipeBits(recipe) < MIN_RECIPE_BITS;
}

export function resolveRecipe(itemRecipe: Recipe | null | undefined, hasProvider: boolean): Recipe {
	return itemRecipe ?? (hasProvider ? DATABASE_PASSWORD_RECIPE : LEGACY_RECIPE);
}

function randomBytesFrom(length: number, fill: RandomFill): Uint8Array {
	const words = fill(new Uint32Array(Math.ceil(length / 4)));
	const bytes = new Uint8Array(length);
	for (let i = 0; i < length; i++) bytes[i] = (words[i >> 2] >>> ((i & 3) * 8)) & 0xff;
	return bytes;
}

function generatePassword(recipe: Extract<Recipe, { type: "password" }>, fill: RandomFill): string {
	const classes = passwordClasses(recipe);
	const all = [...new Set(classes.join(""))];
	if (classes.length === 0 || all.length < 2) throw new CoreError("INVALID_REQUEST_BODY", 400);
	const chars = recipe.requireEachClass ? classes.map((set) => set[randomIndex(set.length, fill)]) : [];
	while (chars.length < recipe.length) chars.push(all[randomIndex(all.length, fill)]);
	for (let i = chars.length - 1; i > 0; i--) {
		const j = randomIndex(i + 1, fill);
		[chars[i], chars[j]] = [chars[j], chars[i]];
	}
	return chars.join("");
}

/** Genera un valor según la receta. Corre en el cliente: el server nunca ve el secret. */
export async function generateFromRecipe(recipe: Recipe, fill: RandomFill = defaultFill): Promise<string> {
	switch (recipe.type) {
		case "password":
			return generatePassword(recipe, fill);
		case "hex":
			return [...randomBytesFrom(recipe.bytes, fill)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		case "base64url":
			return toBase64Url(randomBytesFrom(recipe.bytes, fill));
		case "uuid": {
			const bytes = randomBytesFrom(16, fill);
			bytes[6] = (bytes[6] & 0x0f) | 0x40;
			bytes[8] = (bytes[8] & 0x3f) | 0x80;
			const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
			return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		}
		case "pin": {
			let out = "";
			for (let i = 0; i < recipe.length; i++) out += randomIndex(10, fill);
			return out;
		}
		case "phrase": {
			const { EFF_LARGE_WORDLIST } = await import("./wordlist-eff.ts");
			const words: string[] = [];
			for (let i = 0; i < recipe.words; i++) {
				const word = EFF_LARGE_WORDLIST[randomIndex(EFF_LARGE_WORDLIST.length, fill)];
				words.push(recipe.capitalize ? word[0].toUpperCase() + word.slice(1) : word);
			}
			return words.join(recipe.separator);
		}
	}
}
