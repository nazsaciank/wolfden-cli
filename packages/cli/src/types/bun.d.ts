/**
 * shim mínimo de `Bun` para el build del CLI, que no depende de `@types/bun` (el típeo completo de tests y scripts va por `tsconfig.check.json`).
 * Sólo la superficie que usa el CLI; el guard deja `Bun.secrets` en `keychain.ts`.
 */
interface BunSubprocess {
	stdin: { write(data: string | Uint8Array): number; end(): number | Promise<number> } | null;
	stdout: ReadableStream<Uint8Array> | null;
	stderr: ReadableStream<Uint8Array> | null;
	exited: Promise<number>;
	kill(signal?: number | string): void;
	pid: number;
}

declare const Bun: {
	secrets: {
		get(options: { service: string; name: string }): Promise<string | null>;
		set(options: { service: string; name: string; value: string }): Promise<void>;
		delete(options: { service: string; name: string }): Promise<boolean>;
	};
	spawn(
		cmd: string[],
		options?: { env?: Record<string, string>; stdin?: "inherit" | "pipe" | "ignore"; stdout?: "inherit" | "pipe"; stderr?: "inherit" | "pipe"; cwd?: string },
	): BunSubprocess;
	serve(options: { hostname: string; port: number; fetch(request: Request): Response | Promise<Response> }): { port: number | undefined; stop(closeActiveConnections?: boolean): Promise<void> };
};

interface ImportMeta {
	main: boolean;
}
