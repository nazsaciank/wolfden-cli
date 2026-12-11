import { argon2id } from "hash-wasm";

/** Único punto de entrada de hash-wasm; nunca importarlo desde `src/proxy.ts`. Devuelve 32 bytes. */
export async function argon2idRaw(input: { password: Uint8Array; salt: Uint8Array; m: number; t: number; p: number }): Promise<Uint8Array> {
	return argon2id({
		password: input.password,
		salt: input.salt,
		memorySize: input.m,
		iterations: input.t,
		parallelism: input.p,
		hashLength: 32,
		outputType: "binary",
	});
}
