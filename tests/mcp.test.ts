// MCP server: secret-link authentication, limits, handshake and draft-only tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp, sha256Hex, type Deps } from "../supabase/functions/mcp/handler.ts";
import { supabaseStore, type DraftRow, type Store } from "../supabase/functions/mcp/store.ts";
import { importFlow, validateDocument } from "../src/flow/model.ts";

const TOKEN = "milan_mcp_" + "a".repeat(64);
const BASE = "https://x.supabase.co/functions/v1/mcp";
const deps = (o: { allow?: (key: string) => boolean; down?: boolean; seen?: string[]; store?: Store } = {}): Deps => ({
  salt: "s",
  store: () => o.store ?? memory().store,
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
  assert.equal((await b.json()).result.tools.length, 7);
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
  assert.equal((await (await handleMcp(rpc("nope"), deps())).json()).error.code, -32601);
  assert.equal((await (await handleMcp(rpc("tools/call", { params: { name: "publish" } }), deps())).json()).error.code, -32602);
});

function memory() {
  const rows = new Map<string, DraftRow>();
  const store: Store = {
    account: async () => ({ business_name: "متجر", credits_remaining: 5, is_active: true }),
    drafts: async () => [...rows.values()].map(({ document: _d, ...r }) => r),
    liveFlows: async () => [],
    draft: async (k) => rows.get(k) ?? null,
    insertDraft: async (flow_key, name, document) => { rows.set(flow_key, { flow_key, name, document, draft_revision: 1, updated_at: "2026-01-01T00:00:00Z" }); },
    updateDraft: async (k, revision, document) => {
      const r = rows.get(k);
      if (!r || r.draft_revision !== revision) return false;
      rows.set(k, { ...r, document, draft_revision: revision + 1 });
      return true;
    },
    renameDraft: async (k, name) => {
      const r = rows.get(k);
      if (!r) return false;
      rows.set(k, { ...r, name });
      return true;
    },
    stats: async () => ({ flow_runs: 1, messages_sent: 2, comments_received: 3, comment_replies_sent: 4 }),
  };
  return { rows, store };
}
const tool = async (store: Store, name: string, args: Record<string, unknown> = {}) => {
  const body = await (await handleMcp(rpc("tools/call", { params: { name, arguments: args } }), deps({ store }))).json();
  const text = body.result.content[0].text as string;
  return { error: !!body.result.isError, text, data: body.result.isError ? null : JSON.parse(text) };
};
const FLOW = { name: "ترحيب", nodes: [
  { id: "t", type: "trigger", data: { channel: "instagram" } }, { id: "m", type: "message", data: { text: "أهلاً" } }, { id: "e", type: "end" }],
  edges: [{ source: "t", target: "m", sourceHandle: "next" }, { source: "m", target: "e", sourceHandle: "next" }] };

test("create then edit a draft: valid document, revision guard, no invalid writes", async () => {
  const { rows, store } = memory();
  const made = await tool(store, "create_flow_draft", FLOW);
  assert.equal(made.error, false, made.text);
  const key = made.data.flow_key as string;
  const seen = await tool(store, "get_flow", { flow_key: key });
  const message = seen.data.steps.find((s: { kind: string }) => s.kind === "message").ref;
  const ops = [{ op: "insert", id: "n1", kind: "question", title: "الميزانية", text: "كم ميزانيتك؟", input: "text", field: "budget", after: { ref: message, handle: "next" } }];
  const edited = await tool(store, "edit_flow_draft", { flow_key: key, revision: 1, operations: ops });
  assert.equal(edited.error, false, edited.text);
  const doc = importFlow(rows.get(key)!.document)!;
  assert.equal(doc.nodes.length, 4);
  assert.equal(validateDocument(doc).filter(i => i.severity === "error").length, 0);
  assert.equal((await tool(store, "edit_flow_draft", { flow_key: key, revision: 1, operations: ops })).error, true, "stale revision");
  assert.equal((await tool(store, "edit_flow_draft", { flow_key: key, revision: 2, operations: [{ op: "delete", ref: message }] })).error, true);
  assert.equal((await tool(store, "create_flow_draft", { ...FLOW, edges: [] })).error, true);
  assert.equal(rows.size, 1); assert.equal(rows.get(key)!.draft_revision, 2);
});

test("get_flow never returns request URLs or other private step settings", async () => {
  const { store } = memory();
  const made = await tool(store, "create_flow_draft", FLOW);
  const row = (await store.draft(made.data.flow_key))!;
  (row.document as { nodes: Array<{ data: Record<string, unknown> }> }).nodes[1].data.requestUrl = "https://secret.example/hook";
  assert.ok(!(await tool(store, "get_flow", { flow_key: made.data.flow_key })).text.includes("secret.example"));
});

test("writes are limited separately and database details never leak", async () => {
  const res = await handleMcp(rpc("tools/call", { params: { name: "create_flow_draft", arguments: FLOW } }), deps({ allow: k => !k.startsWith("mcp:w:") }));
  assert.equal(res.status, 429);
  const broken = { ...memory().store, account: async () => { throw new Error("relation tenants secret"); } };
  const out = await tool(broken, "get_account");
  assert.ok(out.error && !out.text.includes("relation"));
});

test("every database query is filtered by the link's tenant", async () => {
  const queries: Array<{ table: string; filters: string[]; inserted?: Record<string, unknown> }> = [];
  const client = { from: (table: string) => {
    const q: (typeof queries)[number] = { table, filters: [] };
    queries.push(q);
    const chain: Record<string, unknown> = {
      then: (done: (v: unknown) => unknown) => done({ data: table === "tenants" ? { id: "T" } : null, count: 0, error: null }),
      eq: (c: string, v: unknown) => { q.filters.push(c + "=" + v); return chain; },
      insert: (row: Record<string, unknown>) => { q.inserted = row; return chain; },
    };
    for (const m of ["select", "gte", "order", "limit", "maybeSingle", "update"]) chain[m] = () => chain;
    return chain;
  } };
  const store = supabaseStore(client, "T");
  await store.account(); await store.drafts(); await store.liveFlows(); await store.draft("k");
  await store.insertDraft("k", "n", {}); await store.updateDraft("k", 1, {}); await store.stats("2026-01-01T00:00:00Z");
  assert.equal(queries.length, 10);
  for (const q of queries)
    assert.ok(q.inserted ? q.inserted.tenant_id === "T" : q.filters.includes((q.table === "tenants" ? "id" : "tenant_id") + "=T"), q.table);
});
