import { describe, expect, test } from "bun:test";
import { fakeSession, type FakeItem } from "../fake-session.test-utils.ts";
import { memoryWriter } from "../testing/fetch-secrets.ts";
import { fetchSecrets, formatFailures } from "../fetch-secrets.ts";
import { parseReference } from "../core/reference.ts";
import { runLs } from "./ls.ts";
import { runRead } from "./read.ts";

const ITEMS: FakeItem[] = [
	{ uid: "AAAAAAAAAAAA", group: "Prod", title: "DB", username: "admin", secret: "s3cr3t-db-value" },
	{ uid: "BBBBBBBBBBBB", group: "Prod", title: "Dup", secret: "dup-one-value" },
	{ uid: "CCCCCCCCCCCC", group: "Prod", title: "Dup", secret: "dup-two-value" },
	{ uid: "DDDDDDDDDDDD", group: "Prod", title: "Confirma", secret: "x", reason: "confirmOnReveal" },
	{ uid: "EEEEEEEEEEEE", group: "Prod", title: "Ctl", username: "ad\u001b]52;c;eHh4\u0007min\u009b", secret: "valor\u001b[2Kx\u202e" },
];

async function setup(isTTY: boolean) {
	const fake = await fakeSession(ITEMS);
	const out = memoryWriter();
	const err = memoryWriter();
	return { fake, out, err, deps: { session: fake.session, stdout: out.writer, stderr: err.writer, isTTY, cwd: "/tmp", githubActions: false } };
}

describe("fetchSecrets", () => {
	test("una sola llamada a /items, sin reveal si nada es entregable, y #username sin reveal", async () => {
		const { session, calls } = await fakeSession(ITEMS);
		const refs = ["wolfden://Prod/Nope", "wolfden://Prod/Dup", "wolfden://Prod/Confirma", "wolfden://Prod/DB#username"].map((raw) => parseReference(raw)!);
		const results = await fetchSecrets(session, refs);
		expect(calls.items).toBe(1);
		expect(calls.reveal.length).toBe(0);
		expect(results.map((r) => (r.ok ? "ok" : r.reason))).toEqual(["notFound", "ambiguous", "confirmOnReveal", "ok"]);
		expect(results[3].ok && results[3].value).toBe("admin");
	});

	test("con la lista truncada, una referencia por Grupo/Título falla cerrada (código 4) aunque coincida con un item visible", async () => {
		const { session, calls } = await fakeSession(ITEMS, { truncated: true, listed: ["AAAAAAAAAAAA"] });
		const error = await fetchSecrets(session, [parseReference("wolfden://Prod/DB")!]).catch((caught: unknown) => caught as { exitCode: number; message: string });
		expect((error as { exitCode: number }).exitCode).toBe(4);
		expect((error as { message: string }).message).toContain("truncada");
		expect((error as { message: string }).message).toContain("wolfden://Prod/DB");
		expect(calls.reveal.length).toBe(0);
	});

	test("con la lista truncada, un uid que no vino en la lista se pide directo; un #username de ese uid falla cerrado", async () => {
		const { session, calls } = await fakeSession(ITEMS, { truncated: true, listed: ["AAAAAAAAAAAA"] });
		const results = await fetchSecrets(session, [parseReference("wolfden://BBBBBBBBBBBB")!, parseReference("wolfden://AAAAAAAAAAAA")!]);
		expect(results.map((r) => r.ok && r.value)).toEqual(["dup-one-value", "s3cr3t-db-value"]);
		expect(calls.reveal).toEqual([["AAAAAAAAAAAA", "BBBBBBBBBBBB"]]);

		const error = await fetchSecrets(session, [parseReference("wolfden://BBBBBBBBBBBB#username")!]).catch((caught: unknown) => caught as { exitCode: number });
		expect((error as { exitCode: number }).exitCode).toBe(4);
	});

	test("un código o un motivo desconocido del server (incluso `constructor`) es 'no se puede entregar', nunca undefined", async () => {
		const { session } = await fakeSession([
			{ uid: "AAAAAAAAAAAA", group: "G", title: "A", secret: "aaaa-secret", failCode: "constructor" },
			{ uid: "BBBBBBBBBBBB", group: "G", title: "B", secret: "bbbb-secret", failCode: "__proto__" },
			{ uid: "CCCCCCCCCCCC", group: "G", title: "C", secret: "cccc-secret", reason: "futuro" as unknown as FakeItem["reason"] },
		]);
		const results = await fetchSecrets(session, ["wolfden://G/A", "wolfden://G/B", "wolfden://G/C"].map((raw) => parseReference(raw)!));
		expect(results.map((r) => !r.ok && r.reason)).toEqual(["unavailable", "unavailable", "unavailable"]);
		expect(formatFailures(results).join("\n")).not.toContain("undefined");

		const out = memoryWriter();
		await runLs([], { session, stdout: out.writer, stderr: memoryWriter().writer, isTTY: false, cwd: "/tmp" });
		expect(out.text()).toContain("C\tCCCCCCCCCCCC\tno entregable");
		expect(out.text()).not.toContain("undefined");
	});

	test("#username de un item sin usuario dice que existe sin usuario, no que no existe", async () => {
		const { session } = await fakeSession([{ uid: "AAAAAAAAAAAA", group: "G", title: "A", username: null, secret: "aaaa-secret" }]);
		const results = await fetchSecrets(session, [parseReference("wolfden://G/A#username")!]);
		expect(!results[0].ok && results[0].reason).toBe("noUsername");
		expect(formatFailures(results)[0]).toContain("no tiene usuario");
	});

	test("lotes de 25 y valor descifrado", async () => {
		const many: FakeItem[] = Array.from({ length: 30 }, (_, i) => ({ uid: `ITEM${String(i).padStart(8, "0")}`, group: "G", title: `T${i}`, secret: `valor-${i}-secreto` }));
		const { session, calls } = await fakeSession(many);
		const refs = many.map((item) => parseReference(`wolfden://${item.uid}`)!);
		const results = await fetchSecrets(session, refs);
		expect(calls.reveal.map((batch) => batch.length)).toEqual([25, 5]);
		expect(results.every((r, i) => r.ok && r.value === `valor-${i}-secreto`)).toBe(true);
	});

	test("un fallo por item del server se mapea al motivo y un uid cambiado en la respuesta no se acepta", async () => {
		const { session, delivered } = await fakeSession([
			{ uid: "AAAAAAAAAAAA", group: "G", title: "A", secret: "aaaa-secret" },
			{ uid: "BBBBBBBBBBBB", group: "G", title: "B", secret: "bbbb-secret", failCode: "ITEM_KEY_PENDING" },
		]);
		const original = session.api.reveal.bind(session.api);
		session.api.reveal = async (uids: string[]) => {
			const result = await original(uids);
			// El server entrega el item B etiquetado como A.
			const b = delivered.get("BBBBBBBBBBBB")!;
			return { items: result.items.map((item) => (item.itemUid === "AAAAAAAAAAAA" ? { ...b, itemUid: "AAAAAAAAAAAA" } : item)) };
		};
		const results = await fetchSecrets(session, [parseReference("wolfden://G/A")!, parseReference("wolfden://G/B")!]);
		expect(results[0].ok).toBe(false);
		expect(!results[0].ok && results[0].reason).toBe("decrypt");
		expect(!results[1].ok && results[1].reason).toBe("keyPending");
	});
});

describe("read", () => {
	test("en una terminal sin --reveal no imprime y sale 2", async () => {
		const { out, err, deps, fake } = await setup(true);
		expect(await runRead(["wolfden://Prod/DB"], deps)).toBe(2);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("--reveal");
		expect(fake.calls.items).toBe(0);
	});

	test("con --reveal imprime el valor", async () => {
		const { out, deps } = await setup(true);
		expect(await runRead(["wolfden://Prod/DB", "--reveal"], deps)).toBe(0);
		expect(out.text()).toBe("s3cr3t-db-value\n");
	});

	test("sin terminal imprime el valor exacto, sin salto extra", async () => {
		const { out, deps } = await setup(false);
		expect(await runRead(["wolfden://Prod/DB"], deps)).toBe(0);
		expect(out.text()).toBe("s3cr3t-db-value");
	});

	test("en GitHub Actions registra la máscara por stderr y el valor sale limpio por stdout", async () => {
		const { deps, out, err } = await setup(false);
		expect(await runRead(["wolfden://Prod/DB"], { ...deps, githubActions: true })).toBe(0);
		expect(err.text()).toBe("::add-mask::s3cr3t-db-value\n");
		expect(out.text()).toBe("s3cr3t-db-value");
	});

	test("referencia ambigua: código 4 con candidatos y sin valores", async () => {
		const { out, err, deps } = await setup(false);
		expect(await runRead(["wolfden://Prod/Dup"], deps)).toBe(4);
		expect(out.text()).toBe("");
		expect(err.text()).toContain("BBBBBBBBBBBB");
		expect(err.text()).toContain("CCCCCCCCCCCC");
	});

	test("sanitiza el texto que viene del server en los errores", async () => {
		const { out, err, deps } = await setup(false);
		deps.session.api.items = async () => ({ items: [], truncated: false });
		expect(await runRead(["wolfden://Prod/DB"], deps)).toBe(4);
		expect(out.text()).toBe("");
		expect(err.text()).not.toContain("\u001b");
	});
});

describe("read en terminal con caracteres de control", () => {
	test("un secret con ESC o bidi no se imprime: código 2 y mensaje; sin terminal sale exacto", async () => {
		const tty = await setup(true);
		expect(await runRead(["wolfden://Prod/Ctl", "--reveal"], tty.deps)).toBe(2);
		expect(tty.out.text()).toBe("");
		expect(tty.err.text()).toContain("archivo o pipe");
		const piped = await setup(false);
		expect(await runRead(["wolfden://Prod/Ctl"], piped.deps)).toBe(0);
		expect(piped.out.text()).toBe("valor\u001b[2Kx\u202e");
	});

	test("#username con --reveal en terminal se sanitiza", async () => {
		const tty = await setup(true);
		expect(await runRead(["wolfden://Prod/Ctl#username", "--reveal"], tty.deps)).toBe(0);
		expect(tty.out.text()).toBe("admin\n");
	});
});

describe("ls", () => {
	test("--json escapa C1, bidi y formato y sigue siendo JSON válido", async () => {
		const fake = await fakeSession([{ uid: "AAAAAAAAAAAA", group: "G\u009b31m", title: "T\u202eevil\u200b\ufeff", secret: "valor-secreto" }]);
		const out = memoryWriter();
		await runLs(["--json"], { session: fake.session, stdout: out.writer, stderr: memoryWriter().writer, isTTY: false, cwd: "/tmp" });
		expect(out.text()).not.toMatch(/[\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
		expect(out.text()).toContain("\\u009b");
		const parsed = JSON.parse(out.text());
		expect(parsed[0].groupTitle).toBe("G\u009b31m");
		expect(parsed[0].title).toBe("T\u202eevil\u200b\ufeff");
	});

	test("sanitiza títulos y grupos del server", async () => {
		const fake = await fakeSession([{ uid: "AAAAAAAAAAAA", group: "Pr\u001b]52;c;eHh4\u0007od\u202e", title: "T\u001b[2Kx\u2066\ufeff", secret: "valor-secreto" }]);
		const out = memoryWriter();
		const code = await runLs([], { session: fake.session, stdout: out.writer, stderr: memoryWriter().writer, isTTY: true, cwd: "/tmp" });
		expect(code).toBe(0);
		expect(out.text()).not.toMatch(/[\u001b\u202e\u2066\ufeff]/);
		expect(out.text()).toContain("Prod/Tx");
		expect(out.text()).toContain("entregable");
		expect(fake.calls.reveal.length).toBe(0);
	});

	test("--json emite la lista", async () => {
		const fake = await fakeSession([{ uid: "AAAAAAAAAAAA", group: "G", title: "T", secret: "valor-secreto" }]);
		const out = memoryWriter();
		await runLs(["--json"], { session: fake.session, stdout: out.writer, stderr: memoryWriter().writer, isTTY: false, cwd: "/tmp" });
		expect(JSON.parse(out.text())[0].uid).toBe("AAAAAAAAAAAA");
	});
});
