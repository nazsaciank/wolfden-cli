import type { AtlasParams, ProviderAdapter, SupabaseParams } from "./adapter.ts";
import { atlasAdapter } from "./atlas.ts";
import { supabaseAdapter } from "./supabase.ts";

export const PROVIDERS = { atlas: atlasAdapter, supabase: supabaseAdapter } as const;

export function getProvider(id: "atlas"): ProviderAdapter<AtlasParams>;
export function getProvider(id: "supabase"): ProviderAdapter<SupabaseParams>;
export function getProvider(id: string): ProviderAdapter<AtlasParams> | ProviderAdapter<SupabaseParams> | null;
export function getProvider(id: string): ProviderAdapter<AtlasParams> | ProviderAdapter<SupabaseParams> | null {
	return id === "atlas" || id === "supabase" ? PROVIDERS[id] : null;
}
