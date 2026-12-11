import { describe, expect, test } from "bun:test";
import { TERMINAL_TEXT_MAX, escapeJsonForTerminal, hasUnsafeTerminalChars, sanitizeTerminalText } from "./sanitize.ts";

const hostile = "ok\u001b]52;c;c2VjcmV0\u0007 a\u001b[2K b\u009b31m c\rd\u001b]0;t\u001b\\ e\u0000\u007f";

describe("sanitizeTerminalText", () => {
	test("quita OSC 52, CSI, CSI de 8 bits, CR y demás controles", () => {
		const clean = sanitizeTerminalText(hostile);
		expect(clean.includes("\u001b")).toBe(false);
		expect(clean.includes("\u009b")).toBe(false);
		expect(clean.includes("\r")).toBe(false);
		expect(clean.includes("\u0007")).toBe(false);
		expect(clean.includes("c2VjcmV0")).toBe(false);
		expect(clean.startsWith("ok a b")).toBe(true);
	});

	test("conserva saltos de línea y tabs, y acota el largo", () => {
		expect(sanitizeTerminalText("a\nb\tc")).toBe("a\nb\tc");
		expect(sanitizeTerminalText("x".repeat(5000)).length).toBe(TERMINAL_TEXT_MAX);
	});

	test("quita bidi y caracteres de formato invisibles (texto en modo terminal de ls, whoami y login)", () => {
		const tricky = "Prod‮/DB⁦x⁩​‍﻿؜fin";
		expect(sanitizeTerminalText(tricky)).toBe("Prod/DBxfin");
		expect(hasUnsafeTerminalChars("a؜b")).toBe(true);
		expect(escapeJsonForTerminal('"a؜b"')).toBe('"a\\u061cb"');
		expect(sanitizeTerminalText("Base de datos ñandú")).toBe("Base de datos ñandú");
	});
});
