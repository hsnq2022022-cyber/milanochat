/**
 * MCP server (Streamable HTTP, stateless, JSON replies). Public endpoint: the ONLY credential is
 * the customer's secret link token (last path segment, or Authorization: Bearer). The tenant comes
 * from that token alone, never from the request body. The token and URL are never logged.
 * Tools read the account and create/edit CLOUD DRAFTS only (tools.ts); nothing publishes or activates.
 */
import { TOOLS, callTool, type Store } from "./tools.ts";
import { checkRules, clientIp, hashIp, type Limiter } from "../milan-api/abuseGuards.ts";

export const TOKEN_RE = /^milan_mcp_[0-9a-f]{64}$/;
const MAX_BODY_BYTES = 64 * 1024;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export type Deps = {
  limiter: Limiter;
  salt: string;
  /** Tenant id for an unexpired token hash, else null. Throws on a database error. */
  resolve: (tokenHash: string) => Promise<string | null>;
  /** Data access already bound to one tenant. */
  store: (tenantId: string) => Store;
};

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: {
    ...(body === null ? {} : { "Content-Type": "application/json; charset=utf-8" }),
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra } });
const rpcError = (status: number, code: number, message: string, id: unknown = null, extra?: Record<string, string>) =>
  json(status, { jsonrpc: "2.0", id, error: { code, message } }, extra);

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function tokenOf(req: Request): string | null {
  const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const token = bearer ?? new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? "";
  return TOKEN_RE.test(token) ? token : null;
}

async function readText(req: Request): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(all);
}

export async function handleMcp(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json(405, null, { Allow: "POST" });
  const tooMany = (retry: number) => rpcError(429, -32000, "Too many requests", null, { "Retry-After": String(retry) });
  let tenant: string | null;
  try {
    // Per IP first, so guessing tokens never reaches the link table unthrottled.
    const ip = await hashIp(clientIp(req.headers), deps.salt);
    const byIp = await checkRules(deps.limiter, [{ key: "mcp:ip:" + ip, limit: 120, windowSec: 60, code: "mcp_ip" }]);
    if (byIp) return tooMany(byIp.retryAfter);
    const token = tokenOf(req);
    tenant = token ? await deps.resolve(await sha256Hex(token)) : null;
    // 404 (not 401): a secret link has no sign-in step for the client to start.
    if (!tenant) return rpcError(404, -32001, "Unknown, expired or revoked connection link");
    const byTenant = await checkRules(deps.limiter, [{ key: "mcp:t:" + tenant, limit: 60, windowSec: 60, code: "mcp_tenant" }]);
    if (byTenant) return tooMany(byTenant.retryAfter);
  } catch {
    return rpcError(503, -32000, "Service unavailable");
  }

  const text = await readText(req);
  if (text === null) return rpcError(413, -32600, "Request too large");
  let msg: unknown;
  try { msg = JSON.parse(text); } catch { return rpcError(400, -32700, "Parse error"); }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcError(400, -32600, "Invalid request");
  const { jsonrpc, id, method, params } = msg as Record<string, unknown>;
  if (jsonrpc !== "2.0" || typeof method !== "string") return rpcError(400, -32600, "Invalid request");
  if (id === undefined) return json(202, null); // notification
  if (typeof id !== "string" && typeof id !== "number") return rpcError(400, -32600, "Invalid request");
  const ok = (result: unknown) => json(200, { jsonrpc: "2.0", id, result });

  switch (method) {
    case "initialize": {
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      return ok({ protocolVersion: PROTOCOLS.includes(asked as string) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} }, serverInfo: { name: "idarat-social", version: "0.2.0" } });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      const { name, arguments: args = {} } = (params ?? {}) as { name?: unknown; arguments?: unknown };
      const tool = TOOLS.find(t => t.name === name);
      if (!tool || !args || typeof args !== "object" || Array.isArray(args)) return rpcError(200, -32602, "Invalid tool call", id);
      if (!tool.annotations.readOnlyHint) {
        const blocked = await checkRules(deps.limiter, [{ key: "mcp:w:" + tenant, limit: 10, windowSec: 60, code: "mcp_write" }]);
        if (blocked) return tooMany(blocked.retryAfter);
      }
      return ok(await callTool(tool.name, args as Record<string, unknown>, deps.store(tenant)));
    }
    default: return rpcError(200, -32601, "Method not found", id);
  }
}
