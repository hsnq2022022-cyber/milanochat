// MCP stage 1: secret-link authentication, limits and handshake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp, sha256Hex, type Deps } from "../supabase/functions/mcp/handler.ts";

const TOKEN = "milan_mcp_" + "a".repeat(64);
const BASE = "https://x.supabase.co/functions/v1/mcp";
const deps = (o: { allow?: (key: string) => boolean; down?: boolean; seen?: string[] } = {}): Deps => ({
  salt: "s",
  limiter: { hit: async (r: { key: string }) => ({ allowed: o.allow?.(r.key) ?? true, retryAfter: 9, source: "db" }) } as Deps["limiter"],
  resolve: async (hash) => {
    o.seen?.push(hash);
    if (o.down) throw new Error("db");
    return hash === await sha256Hex(TOKEN) ? "tenant-1" : null;
  },
});
const rpc = (method: string, extra: Record<string, unknown> = {}, url = BASE + "/" + TOKEN, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...extra }) });

test("link token in the path or bearer header; only its hash reaches the database", async () => {
  const seen: string[] = [];
  const a = await handleMcp(rpc("initialize", { params: { protocolVersion: "2025-06-18" } }), deps({ seen }));
  assert.equal(a.status, 200);
  assert.equal((await a.json()).result.protocolVersion, "2025-06-18");
  const b = await handleMcp(rpc("tools/list", {}, BASE, { authorization: "Bearer " + TOKEN }), deps({ seen }));
  assert.deepEqual((await b.json()).result.tools, []);
  assert.ok(seen.every(h => /^[0-9a-f]{64}$/.test(h) && !h.includes("milan")));
});

test("missing, malformed or unknown token is refused; database errors fail closed", async () => {
  for (const url of [BASE, BASE + "/milan_mcp_short", BASE + "/milan_mcp_" + "b".repeat(64)])
    assert.equal((await handleMcp(rpc("ping", {}, url), deps())).status, 404);
  assert.equal((await handleMcp(rpc("ping"), deps({ down: true }))).status, 503);
});

test("rate limits: per IP before any lookup, then per tenant", async () => {
  const seen: string[] = [];
  const ip = await handleMcp(rpc("ping"), deps({ seen, allow: k => !k.startsWith("mcp:ip:") }));
  assert.equal(ip.status, 429); assert.equal(seen.length, 0);
  assert.equal((await handleMcp(rpc("ping"), deps({ allow: k => !k.startsWith("mcp:t:") }))).status, 429);
});

test("protocol: POST only, notifications accepted, bad input and oversize refused", async () => {
  const url = BASE + "/" + TOKEN;
  assert.equal((await handleMcp(new Request(url), deps())).status, 405);
  const note = new Request(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  assert.equal((await handleMcp(note, deps())).status, 202);
  assert.equal((await handleMcp(new Request(url, { method: "POST", body: "{" }), deps())).status, 400);
  assert.equal((await handleMcp(new Request(url, { method: "POST", body: "x".repeat(70_000) }), deps())).status, 413);
  assert.equal((await (await handleMcp(rpc("tools/call"), deps())).json()).error.code, -32601);
});
