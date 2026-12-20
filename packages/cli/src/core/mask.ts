/**
 * Enmascarado de la salida del hijo de `run`, por bytes.
 * Best-effort: un valor que el programa transforma (hash, substring, otra codificación) se escapa; está documentado.
 */
const encoder = new TextEncoder();
const REPLACEMENT = encoder.encode("***");
const MIN_SECRET_BYTES = 4;
const MIN_LINE_CHARS = 8;

function buildPatterns(secrets: string[]): Uint8Array[] {
	const candidates = new Set<string>();
	for (const secret of secrets) {
		if (encoder.encode(secret).length < MIN_SECRET_BYTES) continue;
		candidates.add(secret);
		candidates.add(encodeURIComponent(secret));
		let binary = "";
		for (const byte of encoder.encode(secret)) binary += String.fromCharCode(byte);
		const padded = btoa(binary);
		const unpadded = padded.replace(/=+$/, "");
		const url = unpadded.replace(/\+/g, "-").replace(/\//g, "_");
		candidates.add(padded);
		candidates.add(unpadded);
		candidates.add(url);
		if (url !== unpadded) candidates.add(padded.replace(/\+/g, "-").replace(/\//g, "_"));
		else candidates.add(padded);
		if (secret.includes("\n")) {
			for (const line of secret.split(/\r?\n/)) {
				if (line.length >= MIN_LINE_CHARS) candidates.add(line);
			}
		}
	}
	return [...candidates]
		.map((value) => encoder.encode(value))
		.filter((bytes) => bytes.length >= MIN_SECRET_BYTES)
		.sort((a, b) => b.length - a.length);
}

function startsWithAt(buffer: Uint8Array, offset: number, pattern: Uint8Array): boolean {
	if (offset + pattern.length > buffer.length) return false;
	for (let i = 0; i < pattern.length; i++) {
		if (buffer[offset + i] !== pattern[i]) return false;
	}
	return true;
}

/** `true` si lo que queda del buffer desde `offset` es un prefijo propio de algún patrón (puede completarse con el próximo chunk). */
function isPartialPrefix(buffer: Uint8Array, offset: number, patterns: Uint8Array[]): boolean {
	const remaining = buffer.length - offset;
	for (const pattern of patterns) {
		if (pattern.length <= remaining) continue;
		let match = true;
		for (let i = 0; i < remaining; i++) {
			if (buffer[offset + i] !== pattern[i]) {
				match = false;
				break;
			}
		}
		if (match) return true;
	}
	return false;
}

export function createMasker(secrets: string[]): { transform(chunk: Uint8Array): Uint8Array; flush(): Uint8Array; hasRetained(): boolean } {
	const patterns = buildPatterns(secrets);
	let retained: Uint8Array = new Uint8Array(0);

	/** Con `hold` retiene el sufijo que aún puede completarse; sin `hold` (flush) reemplaza todo match completo y emite el resto. */
	function scan(buffer: Uint8Array, hold: boolean): { out: Uint8Array; rest: Uint8Array } {
		const out: number[] = [];
		let index = 0;
		let rest: Uint8Array = new Uint8Array(0);
		while (index < buffer.length) {
			if (hold && isPartialPrefix(buffer, index, patterns)) {
				rest = buffer.slice(index);
				break;
			}
			const hit = patterns.find((pattern) => startsWithAt(buffer, index, pattern));
			if (hit) {
				out.push(...REPLACEMENT);
				index += hit.length;
			} else {
				out.push(buffer[index]);
				index += 1;
			}
		}
		return { out: Uint8Array.from(out), rest };
	}

	return {
		transform(chunk) {
			const buffer = new Uint8Array(retained.length + chunk.length);
			buffer.set(retained, 0);
			buffer.set(chunk, retained.length);
			const result = scan(buffer, true);
			retained = result.rest;
			return result.out;
		},
		hasRetained() {
			return retained.length > 0;
		},
		flush() {
			const buffer = retained;
			retained = new Uint8Array(0);
			return scan(buffer, false).out;
		},
	};
}
