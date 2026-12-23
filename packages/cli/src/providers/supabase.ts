import type { ProviderAdapter, SupabaseParams } from "./adapter.ts";
import { providerRequest } from "./http.ts";

export const SUPABASE_BASE = "https://api.supabase.com";

function projectUrl(params: SupabaseParams, path: string): string {
	return `${SUPABASE_BASE}/v1/projects/${encodeURIComponent(params.projectRef)}${path}`;
}

export const supabaseAdapter: ProviderAdapter<SupabaseParams> = {
	id: "supabase",
	label: "Supabase",
	async apply({ params, admin, password, fetcher }) {
		const { result } = await providerRequest(fetcher, projectUrl(params, "/database/password"), {
			method: "PATCH",
			headers: { Authorization: `Bearer ${admin.secret}`, "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ password }),
		});
		return result;
	},
	async check({ params, admin, fetcher }) {
		const { result } = await providerRequest(fetcher, projectUrl(params, "/config/database/postgres"), {
			method: "GET",
			headers: { Authorization: `Bearer ${admin.secret}`, Accept: "application/json" },
		});
		return result;
	},
	manualTest: [
		"Guardá la password nueva en un archivo local fuera del repo, con la línea PGPASSWORD=<password>, y cargalo en tu shell sin escribir la password en la línea de comandos.",
		"Conectate con psql a la base del proyecto y confirmá que la conexión con la password nueva funciona.",
		"Intentá conectarte con la password anterior y confirmá que falla por autenticación.",
	],
};
