import { existsSync } from "node:fs";

/** Archivos que tienen que existir en el repo público. Los planes de documentación suman los suyos acá. */
export const REQUIRED_FILES = ["LICENSE", "README.md", "AGENTS.md", "SECURITY.md"];

const PATTERNS: { name: string; regex: RegExp }[] = [
	{ name: "id de decisión", regex: /\bD-[0-9]{1,3}\b/ },
	{ name: "referencia de fase", regex: /\b(Phase|Fase) [0-9]/ },
	{ name: "carpeta de planificación", regex: /\.plan[n]ing/ },
	{ name: "id de amenaza", regex: /\bA-IN-[0-9]/ },
	{ name: "id de plan", regex: /\b0?8\.1(\.1)?-[0-9]{2}\b/ },
	{ name: "id de quick", regex: /\bquick[- ]?[0-9]{6}/ },
	{ name: "guía interna", regex: /AGENTS\.md del vault/ },
	{ name: "ruta del repo privado", regex: /wolfden-vault\/(src|scripts|cli|\.plan[n]ing)\// },
];

/** Mail público del dueño: el único con el que se commitea a mano y el autor de los merges hechos en GitHub. */
export const OWNER_COMMIT_EMAIL = "nciancaglini@wolfden.com.ar";

/**
 * Únicos mails que pueden firmar un commit (autor o committer) del repo público: el del dueño, el bot de Actions (autor del PR de hashes de
 * `setup`) y `noreply@github.com` (committer de un merge hecho en GitHub).
 */
export const ALLOWED_COMMIT_EMAILS = [OWNER_COMMIT_EMAIL, "41898282+github-actions[bot]@users.noreply.github.com", "noreply@github.com"];

export type Finding = { path: string; line: number; pattern: string };

/** Marca un commit cuyo autor o committer no usa la identidad pública del repo */
export function findIdentityProblems(authorEmail: string, committerEmail: string, label: string): Finding[] {
	const findings: Finding[] = [];
	if (!ALLOWED_COMMIT_EMAILS.includes(authorEmail)) findings.push({ path: label, line: 0, pattern: "mail de autor no público" });
	if (!ALLOWED_COMMIT_EMAILS.includes(committerEmail)) findings.push({ path: label, line: 0, pattern: "mail de committer no público" });
	return findings;
}

/** Devuelve cada línea de `text` que matchea una referencia interna */
export function findInternalReferences(text: string, path: string): Finding[] {
	const findings: Finding[] = [];
	const lines = text.split("\n");
	for (let index = 0; index < lines.length; index++) {
		for (const { name, regex } of PATTERNS) {
			if (regex.test(lines[index])) findings.push({ path, line: index + 1, pattern: name });
		}
	}
	return findings;
}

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
		if (path === "LICENSE" || !existsSync(path)) continue;
		const content = Bun.spawnSync(["cat", path], { stdout: "pipe" }).stdout.toString();
		findings.push(...findInternalReferences(content, path));
	}
	return findings;
}

function scanHistory(): Finding[] {
	const findings: Finding[] = [];
	if (!hasCommits()) return findings;
	for (const commit of git(["rev-list", "--all"]).split("\n").filter(Boolean)) {
		findings.push(...findInternalReferences(git(["log", "-1", "--format=%B", commit]), `commit ${commit.slice(0, 8)} (mensaje)`));
		const [authorEmail = "", committerEmail = ""] = git(["log", "-1", "--format=%ae%n%ce", commit]).split("\n");
		findings.push(...findIdentityProblems(authorEmail, committerEmail, `commit ${commit.slice(0, 8)}`));
		for (const path of git(["ls-tree", "-r", "--name-only", commit]).split("\n").filter(Boolean)) {
			if (path === "LICENSE") continue;
			const content = Bun.spawnSync(["git", "show", `${commit}:${path}`], { stdout: "pipe", stderr: "pipe", maxBuffer: 50_000_000 }).stdout.toString();
			findings.push(...findInternalReferences(content, `${commit.slice(0, 8)}:${path}`));
		}
	}
	return findings;
}

if (import.meta.main) {
	const history = process.argv.includes("--history");
	const findings = history ? [...scanTree(), ...scanHistory()] : scanTree();
	for (const file of REQUIRED_FILES) {
		if (!existsSync(file)) findings.push({ path: file, line: 0, pattern: "archivo requerido ausente" });
	}
	for (const finding of findings) console.error(`${finding.path}:${finding.line}: ${finding.pattern}`);
	if (findings.length > 0) process.exit(1);
	console.log(`check:public OK${history ? " (árbol e historia)" : ""}`);
}
