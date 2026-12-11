/** Todo texto que viene del server y se imprime pasa por acá: un server comprometido no puede mandar secuencias de escape a la terminal. */
export const TERMINAL_TEXT_MAX = 500;

const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]?/g;
const OTHER_ESC = /\u001b[\s\S]?/g;
// C0 salvo \t y \n (así sale también \r), DEL y C1 (incluye CSI/OSC de 8 bits).
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
// Bidi y caracteres de formato invisibles: U+061C, U+200B-200F, U+202A-202E, U+2066-2069 y U+FEFF. Invierten o disfrazan lo que se ve.
const BIDI_FORMAT = "\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff";
const BIDI_FORMAT_CHARS = new RegExp(`[${BIDI_FORMAT}]`, "g");

export function sanitizeTerminalText(input: unknown, max: number = TERMINAL_TEXT_MAX): string {
	const text = typeof input === "string" ? input : String(input ?? "");
	return text
		.slice(0, max * 4)
		.replace(OSC, "")
		.replace(CSI, "")
		.replace(OTHER_ESC, "")
		.replace(CONTROLS, "")
		.replace(BIDI_FORMAT_CHARS, "")
		.slice(0, max);
}

// Los mismos controles que `sanitizeTerminalText` quita, más bidi y caracteres de formato invisibles.
const UNSAFE_FOR_TERMINAL = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${BIDI_FORMAT}]`);

/** `true` si el texto, impreso crudo en una terminal, podría ejecutar secuencias de escape o disfrazar lo que se ve. Un secret así no se puede limpiar sin corromperlo. */
export function hasUnsafeTerminalChars(text: string): boolean {
	return UNSAFE_FOR_TERMINAL.test(text);
}

const JSON_UNSAFE = new RegExp(`[\\u007f-\\u009f${BIDI_FORMAT}]`, "g");

/** Reemplaza por `\uXXXX` lo que `JSON.stringify` deja pasar: C1, bidi y formato. Sigue siendo JSON válido y sin pérdida. */
export function escapeJsonForTerminal(json: string): string {
	return json.replace(JSON_UNSAFE, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
