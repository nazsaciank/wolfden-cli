/** true si la promesa rechaza con un Error (los tipos de matchers de bun-types no exponen `rejects.toThrow` acá) */
export async function fails(promise: Promise<unknown>): Promise<boolean> {
	try {
		await promise;
		return false;
	} catch (error) {
		return error instanceof Error;
	}
}

/** true si la función síncrona lanza un Error */
export function throws(fn: () => unknown): boolean {
	try {
		fn();
		return false;
	} catch (error) {
		return error instanceof Error;
	}
}
