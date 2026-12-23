import { WEBHOOK_HEADERS, verifyWebhookSignature, type RotationEvent } from "@wolfden-vault/core/protocol/webhook";
import type { Fetcher } from "../api-client.ts";

export type FakeWebhookResponse = number | "network";

export type ReceivedSignal = { method: string; url: string; rawBody: string; event: RotationEvent | null; signatureValid: boolean; eventId: string | null; redirect: RequestRedirect | undefined };

/** Receptor falso: responde en orden (repite la última) y verifica la firma con el secreto del receptor. */
export function createFakeWebhookFetcher(input: { secret: string; responses: FakeWebhookResponse[] }) {
	const received: ReceivedSignal[] = [];
	let index = 0;
	const fetcher: Fetcher = async (url, init) => {
		const headers = new Headers(init.headers);
		const rawBody = typeof init.body === "string" ? init.body : "";
		let event: RotationEvent | null = null;
		try {
			event = rawBody === "" ? null : (JSON.parse(rawBody) as RotationEvent);
		} catch {
			event = null;
		}
		const signatureValid = await verifyWebhookSignature({
			secret: input.secret,
			timestamp: headers.get(WEBHOOK_HEADERS.timestamp),
			signature: headers.get(WEBHOOK_HEADERS.signature),
			rawBody,
		});
		received.push({ method: init.method ?? "GET", url, rawBody, event, signatureValid, eventId: headers.get(WEBHOOK_HEADERS.eventId), redirect: init.redirect });
		const next = input.responses[Math.min(index, input.responses.length - 1)] ?? 200;
		index += 1;
		if (next === "network") throw new TypeError("network");
		return new Response(null, { status: next, headers: next >= 300 && next < 400 ? { location: "https://elsewhere.example/" } : {} });
	};
	return { fetcher, received };
}
