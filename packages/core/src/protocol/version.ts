const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

type Parsed = { core: [number, number, number]; pre: string | null };

function parse(value: string): Parsed | null {
	const match = SEMVER.exec(value);
	if (!match) return null;
	return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null };
}

/** Compara `major.minor.patch` numéricamente; un pre-release es menor que la versión limpia y una entrada inválida es menor que una válida. */
export function compareSemver(a: string, b: string): number {
	const left = parse(a);
	const right = parse(b);
	if (!left && !right) return 0;
	if (!left) return -1;
	if (!right) return 1;
	for (let i = 0; i < 3; i++) {
		if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
	}
	if (left.pre === right.pre) return 0;
	if (left.pre === null) return 1;
	if (right.pre === null) return -1;
	return left.pre < right.pre ? -1 : 1;
}

/** `"cli/1.2.3"` → `{ client: "cli", version: "1.2.3" }`; cualquier otra forma da `null`. */
export function parseClientHeader(value: string | null): { client: string; version: string } | null {
	if (!value) return null;
	const match = /^([a-z][a-z0-9-]{0,31})\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(value.trim());
	return match ? { client: match[1], version: match[2] } : null;
}
