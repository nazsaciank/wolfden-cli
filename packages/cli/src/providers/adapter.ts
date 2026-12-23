import type { Fetcher } from "../api-client.ts";

export type AdminCredential = { username: string | null; secret: string };

export type ProviderOutcome = {
	outcome: "applied" | "rejected" | "ambiguous" | "rateLimited";
	/** Código corto (`http_403`, `timeout`, `network`, `redirect`...). Nunca texto ni cuerpo del proveedor. */
	reason: string;
	retryAfterMs?: number;
	attempts?: number;
};

export type AtlasParams = { groupId: string; username: string; databaseName: string };
export type SupabaseParams = { projectRef: string };

export type ProviderAdapter<P> = {
	id: "atlas" | "supabase";
	label: string;
	apply(input: { params: P; admin: AdminCredential; password: string; fetcher: Fetcher }): Promise<ProviderOutcome>;
	check(input: { params: P; admin: AdminCredential; fetcher: Fetcher }): Promise<ProviderOutcome>;
	manualTest: readonly string[];
};
