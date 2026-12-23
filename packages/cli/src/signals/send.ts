import { WEBHOOK_HEADERS, WEBHOOK_TOLERANCE_SECONDS, buildRotationEvent, signWebhook } from "@wolfden-vault/core/protocol/webhook";
import type { Fetcher } from "../api-client.ts";
import { assertSafeSignalUrl, type Resolver } from "./guard.ts";

export const SIGNAL_TIMEOUT_MS = 10_000;
export const SIGNAL_RETRY_DELAYS_MS = [2_000, 6_000] as const;

/** Nunca lleva la URL ni el secreto: `reason` es un código estable. */
export type SignalOutcome = { status: "ok" | "failed"; reason?: string; attempts: number };

type Sleep = (ms: number) => Promise<void>;

type Attempt = { kind: "ok" } | { kind: "fatal"; reason: string } | { kind: "retry"; reason: string };

const defaultSleep: Sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function attemptOnce(fetcher: Fetcher, url: string, init: RequestInit): Promise<Attempt> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"timeout">((resolve) => {
		timer = setTimeout(() => resolve("timeout"), SIGNAL_TIMEOUT_MS);
	});
	const controller = new AbortController();
	try {
		const raced = await Promise.race([fetcher(url, { ...init, redirect: "manual", signal: controller.signal }), timeout]);
		if (raced === "timeout") {
			controller.abort();
			return { kind: "retry", reason: "timeout" };
		}
		void raced.body?.cancel().catch(() => undefined);
		const status = raced.status;
		if (status >= 200 && status < 300) return { kind: "ok" };
		if (status >= 300 && status < 400) return { kind: "fatal", reason: "redirect" };
		if (status === 429 || status >= 500) return { kind: "retry", reason: `http_${status}` };
		return { kind: "fatal", reason: `http_${status}` };
	} catch {
		return { kind: "retry", reason: "network" };
	} finally {
		clearTimeout(timer);
	}
}

async function deliver(input: { url: string; resolver?: Resolver; sleep?: Sleep; fetcher: Fetcher; build: () => Promise<RequestInit> }): Promise<SignalOutcome> {
	const sleep = input.sleep ?? defaultSleep;
	let attempts = 0;
	for (;;) {
		// Se revalida en cada intento: entre reintentos el DNS pudo cambiar. El fetcher no deja fijar la dirección, así que este es el mínimo posible.
		const guard = await assertSafeSignalUrl(input.url, input.resolver ? { resolver: input.resolver } : {});
		if (!guard.ok) return { status: "failed", reason: `guard_${guard.reason}`, attempts };
		attempts += 1;
		const result = await attemptOnce(input.fetcher, guard.url.toString(), await input.build());
		if (result.kind === "ok") return { status: "ok", attempts };
		const planned = SIGNAL_RETRY_DELAYS_MS[attempts - 1];
		if (result.kind === "fatal" || planned === undefined) return { status: "failed", reason: result.reason, attempts };
		await sleep(planned);
	}
}

/** Un POST vacío: el deploy hook no lleva ningún dato. */
export function sendDeployHook(input: { url: string; fetcher: Fetcher; resolver?: Resolver; sleep?: Sleep }): Promise<SignalOutcome> {
	return deliver({ ...input, build: async () => ({ method: "POST" }) });
}

/**
 * El evento se serializa una sola vez y el mismo texto crudo se firma y se manda en cada reintento. Si un reintento cae fuera de la tolerancia
 * del receptor, se vuelve a firmar con un timestamp nuevo.
 */
export function sendWebhook(input: {
	url: string;
	secret: string;
	runUid: string;
	itemUid: string;
	revision: number;
	now?: () => Date;
	fetcher: Fetcher;
	resolver?: Resolver;
	sleep?: Sleep;
}): Promise<SignalOutcome> {
	const now = input.now ?? (() => new Date());
	const { rawBody } = buildRotationEvent({ runUid: input.runUid, itemUid: input.itemUid, revision: input.revision, occurredAt: now() });
	let signedAt = Math.floor(now().getTime() / 1000);
	let signature: Promise<string> | null = null;
	const build = async (): Promise<RequestInit> => {
		const current = Math.floor(now().getTime() / 1000);
		if (signature === null || current - signedAt > WEBHOOK_TOLERANCE_SECONDS / 2) {
			signedAt = current;
			signature = signWebhook(input.secret, signedAt, rawBody);
		}
		return {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				[WEBHOOK_HEADERS.timestamp]: String(signedAt),
				[WEBHOOK_HEADERS.signature]: await signature,
				[WEBHOOK_HEADERS.eventId]: input.runUid,
			},
			body: rawBody,
		};
	};
	return deliver({ url: input.url, fetcher: input.fetcher, build, ...(input.resolver ? { resolver: input.resolver } : {}), ...(input.sleep ? { sleep: input.sleep } : {}) });
}
