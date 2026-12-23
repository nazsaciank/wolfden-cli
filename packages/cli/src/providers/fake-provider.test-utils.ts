import type { Fetcher } from "../api-client.ts";

export type FakeProviderRequest = { method: string; url: string; headers: Record<string, string>; body: unknown };

export type FakeProviderRoute = {
	method: string;
	url: RegExp;
	respond: (request: FakeProviderRequest) => Response | "network" | "hang";
};

/** Fetcher falso de proveedor: registra cada pedido (sin el header Authorization) para aserciones. */
export function createFakeProviderFetcher(routes: FakeProviderRoute[]): { fetcher: Fetcher; requests: FakeProviderRequest[] } {
	const requests: FakeProviderRequest[] = [];
	const fetcher: Fetcher = (url, init) => {
		const headers: Record<string, string> = {};
		new Headers(init.headers).forEach((value, key) => {
			if (key.toLowerCase() !== "authorization") headers[key.toLowerCase()] = value;
		});
		const raw = typeof init.body === "string" ? init.body : undefined;
		let body: unknown = raw;
		if (raw !== undefined) {
			try {
				body = JSON.parse(raw);
			} catch {
				body = raw;
			}
		}
		const request: FakeProviderRequest = { method: init.method ?? "GET", url, headers, body };
		requests.push(request);
		const route = routes.find((candidate) => candidate.method === request.method && candidate.url.test(url));
		if (!route) return Promise.reject(new Error("unexpected provider request"));
		const answer = route.respond(request);
		if (answer === "network") return Promise.reject(new Error("network down"));
		if (answer === "hang") return new Promise<Response>(() => undefined);
		return Promise.resolve(answer);
	};
	return { fetcher, requests };
}
