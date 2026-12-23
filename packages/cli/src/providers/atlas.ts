import type { AdminCredential, AtlasParams, ProviderAdapter, ProviderOutcome } from "./adapter.ts";
import type { Fetcher } from "../api-client.ts";
import { providerRequest } from "./http.ts";

export const ATLAS_BASE = "https://cloud.mongodb.com";
export const ATLAS_ACCEPT = "application/vnd.atlas.2023-01-01+json";

function userUrl(params: AtlasParams): string {
	const groupId = encodeURIComponent(params.groupId);
	const databaseName = encodeURIComponent(params.databaseName);
	const username = encodeURIComponent(params.username);
	return `${ATLAS_BASE}/api/atlas/v2/groups/${groupId}/databaseUsers/${databaseName}/${username}`;
}

/** El usuario del item admin es el client id de la cuenta de servicio y el valor, su client secret. */
async function getToken(admin: AdminCredential, fetcher: Fetcher): Promise<{ token: string } | { failure: ProviderOutcome }> {
	if (!admin.username) return { failure: { outcome: "rejected", reason: "admin_username_missing" } };
	const basic = Buffer.from(`${admin.username}:${admin.secret}`).toString("base64");
	const { result, response } = await providerRequest(
		fetcher,
		`${ATLAS_BASE}/api/oauth/token`,
		{
			method: "POST",
			headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
			body: "grant_type=client_credentials",
		},
		{ keepBody: true },
	);
	if (result.outcome !== "applied" || !response) return { failure: { ...result, reason: `token_${result.reason}` } };
	try {
		const body: unknown = await response.json();
		const token = typeof body === "object" && body !== null ? (body as { access_token?: unknown }).access_token : undefined;
		if (typeof token === "string" && token.length > 0) return { token };
	} catch {
		// cuerpo ilegible: se informa sólo como código
	}
	return { failure: { outcome: "rejected", reason: "token_invalid" } };
}

export const atlasAdapter: ProviderAdapter<AtlasParams> = {
	id: "atlas",
	label: "MongoDB Atlas",
	async apply({ params, admin, password, fetcher }) {
		const auth = await getToken(admin, fetcher);
		if ("failure" in auth) return auth.failure;
		const { result } = await providerRequest(fetcher, userUrl(params), {
			method: "PATCH",
			headers: { Authorization: `Bearer ${auth.token}`, Accept: ATLAS_ACCEPT, "Content-Type": ATLAS_ACCEPT },
			body: JSON.stringify({ password }),
		});
		return result;
	},
	async check({ params, admin, fetcher }) {
		const auth = await getToken(admin, fetcher);
		if ("failure" in auth) return auth.failure;
		const { result } = await providerRequest(fetcher, userUrl(params), { method: "GET", headers: { Authorization: `Bearer ${auth.token}`, Accept: ATLAS_ACCEPT } });
		return result;
	},
	manualTest: [
		"Abrí una sesión con mongosh usando la URL de conexión de la app y la password nueva (guardada en el vault), sin escribirla en la línea de comandos: mongosh pide la password por prompt.",
		"Confirmá que la conexión con la password nueva funciona y que una consulta simple responde.",
		"Intentá conectarte con la password anterior y confirmá que falla por autenticación.",
	],
};
