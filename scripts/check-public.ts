import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Archivos que tienen que existir en el repo público. Los planes de documentación suman los suyos acá. */
export const REQUIRED_FILES = ["LICENSE", "README.md", "AGENTS.md", "SECURITY.md"];

// Los ejemplos de cada patrón viven en check-public.test.ts, armados por partes: escritos acá, el barrido marcaría su propio código.
const PATTERNS: { name: string; regex: RegExp }[] = [
	{ name: "id de decisión", regex: /\bD-[0-9]{1,3}\b/ },
	{ name: "referencia de fase", regex: /\b(phase|fase)[ _-]?[0-9]/i },
	// Dos dígitos con cero adelante y al menos un punto: ninguna versión semver del repo empieza así.
	{ name: "id de fase", regex: /(?<![\w.])0[0-9](\.[0-9]+)+(?![\w.])/ },
	{ name: "carpeta de planificación", regex: /\.plan[n]ing/ },
	{ name: "id de amenaza", regex: /\bA-IN-[0-9]/ },
	// Un guion, punto o dos puntos alrededor lo descarta: así las fechas ISO y las horas no cuentan como ids.
	{ name: "id de plan", regex: /(?<![\w.:-])[0-9]{2}(\.[0-9]+)*-[0-9]{2}(?![\w.:-])/ },
	{ name: "id de review", regex: /\b([A-Z]-)?(CR|WR|IN|BL)-[0-9]{2}\b/ },
	{ name: "id de quick", regex: /\bquick[- ]?[0-9]{6}|(?<![\w-])[0-9]{6}-[a-z0-9]{3}(?![\w-])/ },
	{ name: "guía interna", regex: /AGENTS\.md del vault/ },
	{ name: "ruta del repo privado", regex: /wolfden-vault\/(src|scripts|cli|\.plan[n]ing)\// },
	{ name: "ruta local de usuario", regex: /[/\\]Users[/\\]/ },
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

let cachedPrivateEmails: readonly string[] | null = null;

/**
 * The owner's private addresses, read at run time from the local global git config (`user.email` plus any `checkpublic.privateEmail`
 * entries) and never stored in this repo: even an unsalted hash of a guessable address would publish it. Allowed commit addresses are
 * never private. Without a global identity (CI) the list is empty and the check only runs on the owner's machine, before pushing.
 */
export function privateEmails(): readonly string[] {
	if (cachedPrivateEmails) return cachedPrivateEmails;
	const read = (key: string) =>
		Bun.spawnSync(["git", "config", "--global", "--get-all", key], { stdout: "pipe", stderr: "pipe" })
			.stdout.toString()
			.split("\n")
			.map((line) => line.trim().toLowerCase())
			.filter(Boolean);
	const allowed = new Set(ALLOWED_COMMIT_EMAILS.map((email) => email.toLowerCase()));
	cachedPrivateEmails = [...new Set([...read("user.email"), ...read("checkpublic.privateEmail")])].filter((email) => !allowed.has(email));
	return cachedPrivateEmails;
}

/** Does the line contain one of `emails` (case-insensitive)? */
export function hasPrivateEmail(line: string, emails: readonly string[] = privateEmails()): boolean {
	for (const match of line.matchAll(EMAIL)) {
		if (emails.includes(match[0].toLowerCase())) return true;
	}
	return false;
}

/** Mail público del dueño: el único con el que se commitea a mano y el autor de los merges hechos en GitHub. */
export const OWNER_COMMIT_EMAIL = "nciancaglini@wolfden.com.ar";

/**
 * Únicos mails que pueden firmar un commit (autor o committer) del repo público: el del dueño, el bot de Actions (autor del PR de hashes de
 * `setup`) y `noreply@github.com` (committer de un merge hecho en GitHub).
 */
export const ALLOWED_COMMIT_EMAILS = [OWNER_COMMIT_EMAIL, "41898282+github-actions[bot]@users.noreply.github.com", "noreply@github.com"];

/** `commit` sólo en los hallazgos de la historia: es lo que permite aceptarlos en `HISTORY_ALLOWLIST_FILE`. */
export type Finding = { path: string; line: number; pattern: string; commit?: string };

/** Marca un commit cuyo autor o committer no usa la identidad pública del repo */
export function findIdentityProblems(authorEmail: string, committerEmail: string, label: string): Finding[] {
	const findings: Finding[] = [];
	if (!ALLOWED_COMMIT_EMAILS.includes(authorEmail)) findings.push({ path: label, line: 0, pattern: "mail de autor no público" });
	if (!ALLOWED_COMMIT_EMAILS.includes(committerEmail)) findings.push({ path: label, line: 0, pattern: "mail de committer no público" });
	return findings;
}

export type TagInfo = { type: string; name: string; taggerEmail: string; message: string };

/** Un tag anotado guarda tagger y mensaje propios, que el barrido de commits no ve. Un tag liviano no tiene ninguno de los dos. */
export function findTagProblems(tag: TagInfo): Finding[] {
	const findings = findInternalPathReferences(`tag ${tag.name}`);
	if (tag.type !== "tag") return findings;
	if (!ALLOWED_COMMIT_EMAILS.includes(tag.taggerEmail)) findings.push({ path: `tag ${tag.name}`, line: 0, pattern: "mail de tagger no público" });
	findings.push(...findInternalReferences(tag.message, `tag ${tag.name} (mensaje)`));
	return findings;
}

/** Devuelve cada línea de `text` que matchea una referencia interna o un mail privado */
export function findInternalReferences(text: string, path: string): Finding[] {
	const findings: Finding[] = [];
	const lines = text.split("\n");
	for (let index = 0; index < lines.length; index++) {
		for (const { name, regex } of PATTERNS) {
			if (regex.test(lines[index])) findings.push({ path, line: index + 1, pattern: name });
		}
		if (hasPrivateEmail(lines[index])) findings.push({ path, line: index + 1, pattern: "mail privado" });
	}
	return findings;
}

/** El nombre de un archivo (con sus carpetas) también se barre: un archivo limpio por dentro puede filtrar algo por su nombre. */
export function findInternalPathReferences(path: string): Finding[] {
	return findInternalReferences(path, path).map((finding) => ({ ...finding, path: `${path} (nombre)`, line: 0 }));
}

/**
 * Hallazgos de la historia ya publicada que se aceptan uno por uno: la historia no se reescribe (hay tags, Releases y provenance que la
 * referencian). Cada entrada fija commit completo, ruta y patrón; como un commit es inmutable, nada nuevo puede entrar por acá.
 */
export const HISTORY_ALLOWLIST_FILE = join(import.meta.dir, "check-public-history.json");

export type AllowlistEntry = { commit: string; path: string; pattern: string };

export function parseHistoryAllowlist(text: string): AllowlistEntry[] {
	const entries = JSON.parse(text) as unknown;
	if (!Array.isArray(entries)) throw new Error("el allowlist de la historia no es una lista");
	for (const entry of entries as Partial<AllowlistEntry>[]) {
		if (!/^[0-9a-f]{40}$/.test(entry?.commit ?? "") || typeof entry.path !== "string" || typeof entry.pattern !== "string") {
			throw new Error(`entrada inválida en el allowlist de la historia: ${JSON.stringify(entry)}`);
		}
	}
	return entries as AllowlistEntry[];
}

/** Descarta los hallazgos de la historia aceptados explícitamente. Los del árbol actual (sin `commit`) nunca se aceptan. */
export function applyHistoryAllowlist(findings: Finding[], allowlist: AllowlistEntry[]): Finding[] {
	const allowed = new Set(allowlist.map((entry) => `${entry.commit}\0${entry.path}\0${entry.pattern}`));
	return findings.filter((finding) => !finding.commit || !allowed.has(`${finding.commit}\0${finding.path}\0${finding.pattern}`));
}

export const formatFinding = (finding: Finding) => `${finding.commit ? `${finding.commit.slice(0, 8)}:` : ""}${finding.path}:${finding.line}: ${finding.pattern}`;

function git(args: string[]): string {
	const result = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "pipe" });
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
	return result.stdout.toString();
}

function hasCommits(): boolean {
	return Bun.spawnSync(["git", "rev-parse", "--verify", "HEAD"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0;
}

function scanTree(): Finding[] {
	const findings: Finding[] = [];
	const tracked = git(["ls-files", "--cached", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
	for (const path of tracked) {
		findings.push(...findInternalPathReferences(path));
		if (!existsSync(path)) continue;
		const content = Bun.spawnSync(["cat", path], { stdout: "pipe" }).stdout.toString();
		findings.push(...findInternalReferences(content, path));
	}
	return findings;
}

function scanHistory(): Finding[] {
	const findings: Finding[] = [];
	if (!hasCommits()) return findings;
	for (const commit of git(["rev-list", "--all"]).split("\n").filter(Boolean)) {
		const inCommit = (list: Finding[]) => list.map((finding) => ({ ...finding, commit }));
		findings.push(...inCommit(findInternalReferences(git(["log", "-1", "--format=%B", commit]), "(mensaje)")));
		const [authorEmail = "", committerEmail = ""] = git(["log", "-1", "--format=%ae%n%ce", commit]).split("\n");
		findings.push(...inCommit(findIdentityProblems(authorEmail, committerEmail, "(identidad)")));
		for (const path of git(["ls-tree", "-r", "--name-only", commit]).split("\n").filter(Boolean)) {
			findings.push(...inCommit(findInternalPathReferences(path)));
			const content = Bun.spawnSync(["git", "show", `${commit}:${path}`], { stdout: "pipe", stderr: "pipe", maxBuffer: 50_000_000 }).stdout.toString();
			findings.push(...inCommit(findInternalReferences(content, path)));
		}
	}
	for (const line of git(["for-each-ref", "refs/tags", "--format=%(objecttype)%00%(refname:short)%00%(taggeremail:trim)%00%(objectname)"]).split("\n").filter(Boolean)) {
		const [type = "", name = "", taggerEmail = "", object = ""] = line.split("\0");
		const message = type === "tag" ? git(["for-each-ref", `refs/tags/${name}`, "--format=%(contents)"]) : "";
		findings.push(...findTagProblems({ type, name: name || object, taggerEmail, message }));
	}
	return findings;
}

if (import.meta.main) {
	const history = process.argv.includes("--history");
	const json = process.argv.includes("--json");
	const allowlist = history ? parseHistoryAllowlist(readFileSync(HISTORY_ALLOWLIST_FILE, "utf8")) : [];
	const findings = history ? [...scanTree(), ...applyHistoryAllowlist(scanHistory(), allowlist)] : scanTree();
	for (const file of REQUIRED_FILES) {
		if (!existsSync(file)) findings.push({ path: file, line: 0, pattern: "archivo requerido ausente" });
	}
	if (json) console.log(JSON.stringify(findings, null, "\t"));
	else for (const finding of findings) console.error(formatFinding(finding));
	if (findings.length > 0) process.exit(1);
	console.log(`check:public OK${history ? " (árbol e historia)" : ""}`);
}
