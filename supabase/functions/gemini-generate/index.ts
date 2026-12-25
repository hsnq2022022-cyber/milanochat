/**
 * gemini-generate Edge entry point.
 * NOT deployed automatically; requires explicit owner GO and Supabase Secrets:
 *   - GEMINI_API_KEY (required to enable Gemini calls; absence = graceful 503 fallback)
 *   - GEMINI_MODEL (optional; defaults to gemini-2.5-flash until confirmed with owner)
 *   - GEMINI_GENERATE_ENABLED ("true" to enable; default OFF)
 *
 * Deployed with `--no-verify-jwt`; JWT and tenant ownership are verified inside handler.ts.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { createGeminiCall } from "../generate-flow/gemini.ts";
import { handleGeminiGenerate } from "./handler.ts";

const env = (k: string) => Deno.env.get(k) ?? "";

export function serve(req: Request): Promise<Response> {
  const url = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    return Promise.resolve(new Response(
      JSON.stringify({ ok: false, error: "ai_unavailable", fallback: true }),
      { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
    ));
  }
  const client = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const apiKey = env("GEMINI_API_KEY");
  const model = env("GEMINI_MODEL");
  return handleGeminiGenerate(req, {
    env,
    authUser: async (jwt) => {
      const { data, error } = await client.auth.getUser(jwt);
      return error || !data.user ? null : { id: data.user.id };
    },
    tenantForUser: async (userId) => {
      const { data, error } = await client.from("tenants").select("id,user_id")
        .eq("user_id", userId).maybeSingle();
      if (error) throw new Error("tenant_lookup");
      return data && data.user_id === userId ? { id: String(data.id) } : null;
    },
    llm: apiKey ? createGeminiCall({ apiKey, model }) : null,
  });
}

if (import.meta.main) Deno.serve(serve);
