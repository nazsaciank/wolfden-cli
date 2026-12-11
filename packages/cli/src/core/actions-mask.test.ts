import { describe, expect, test } from "bun:test";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { emitRunnerMasks, escapeCommandData } from "./actions-mask.ts";

describe("escapeCommandData", () => {
	test("escapa %, CR y LF como @actions/core", () => {
		expect(escapeCommandData("postgres://u:p%25ss@host/db")).toBe("postgres://u:p%2525ss@host/db");
		expect(escapeCommandData("a\rb\nc%")).toBe("a%0Db%0Ac%25");
	});
});

describe("emitRunnerMasks", () => {
	test("una máscara por línea, partiendo en CRLF, LF y CR suelto, sin líneas vacías", () => {
		const err = memoryWriter();
		emitRunnerMasks(["uno\r\ndos\rtres\n\ncuatro%0A", ""], err.writer);
		expect(err.text()).toBe("::add-mask::uno\n::add-mask::dos\n::add-mask::tres\n::add-mask::cuatro%250A\n");
	});
});
