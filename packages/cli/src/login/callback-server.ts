import { timingSafeEqual } from "node:crypto";

const OWNER_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const LOOPBACK = "127.0.0.1";

export type CallbackResult = { ownerKeyId: string };

export type CallbackServer = {
	port: number;
	result: Promise<CallbackResult>;
	waitFor(ms: number): Promise<CallbackResult | null>;
	stop(): void;
};

const respond = (status: number, body: string, headers: Record<string, string> = {}): Response =>
	new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...headers } });

function sameState(received: string, expected: string): boolean {
	const a = Buffer.from(received);
	const b = Buffer.from(expected);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

/** Servidor de un solo uso en loopback (127.0.0.1, puerto efímero) que recibe el aviso de que el navegador autorizó el vínculo. */
export function startCallbackServer(input: { server: string; state: string; machineUid: string }): CallbackServer {
	let consumed = false;
	let resolveResult: (value: CallbackResult) => void = () => {};
	const result = new Promise<CallbackResult>((resolve) => {
		resolveResult = resolve;
	});
	let listener: { port: number | undefined; stop(closeActiveConnections?: boolean): Promise<void> } | null = null;

	const handler = (request: Request): Response => {
		const url = new URL(request.url);
		if (url.pathname !== "/callback") return respond(404, "No encontrado.");
		if (request.method !== "GET") return respond(405, "Método no permitido.", { Allow: "GET" });
		if (request.headers.get("host") !== `${LOOPBACK}:${listener?.port}`) return respond(400, "Solicitud inválida.");
		const state = url.searchParams.get("state");
		const owner = url.searchParams.get("owner");
		if (!state || !owner || !OWNER_PATTERN.test(owner) || !sameState(state, input.state)) return respond(400, "Solicitud inválida.");
		if (consumed) return respond(410, "Este enlace ya se usó.");
		consumed = true;
		const destination = new URL("/link/done", input.server);
		destination.hash = input.machineUid;
		resolveResult({ ownerKeyId: owner });
		return respond(302, "", { Location: destination.toString() });
	};

	listener = Bun.serve({ hostname: LOOPBACK, port: 0, fetch: handler });
	const port = listener.port ?? 0;
	let stopped = false;

	return {
		port,
		result,
		waitFor(ms) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeout = new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), ms);
			});
			return Promise.race([result, timeout]).finally(() => {
				if (timer) clearTimeout(timer);
			});
		},
		stop() {
			if (stopped) return;
			stopped = true;
			void listener?.stop(true);
		},
	};
}
