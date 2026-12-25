/** mcp Edge entry. NOT deployed yet. verify_jwt=false: the handler checks the secret link token. */
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleMcp } from "./handler.ts";
import { supabaseStore } from "./store.ts";
import { createLimiter } from "../milan-api/abuseGuards.ts";

export function serve(req: Request): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL") ?? "", key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) return Promise.resolve(new Response(null, { status: 503 }));
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return handleMcp(req, {
    limiter: createLimiter({ rpc: client }),
    salt: key,
    store: (tenantId) => supabaseStore(client, tenantId),
    resolve: async (hash) => {
      const { data, error } = await client.rpc("mcp_link_resolve", { p_hash: hash });
      if (error) throw new Error("resolve");
      return typeof data === "string" ? data : null;
    },
  });
}

if (import.meta.main) Deno.serve(serve);
