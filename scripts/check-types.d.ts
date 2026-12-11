// Sólo para `typecheck:all`: con los tipos oficiales de Bun el shim del CLI se excluye y esta interfaz repite lo que él declaraba.
interface BunSubprocess {
	stdin?: { write(data: string | Uint8Array): number; end(): number | Promise<number> } | null | undefined;
	stdout?: ReadableStream<Uint8Array> | null | undefined;
	stderr?: ReadableStream<Uint8Array> | null | undefined;
	exited: Promise<number>;
	kill(signal?: number | string): void;
	pid: number;
}
