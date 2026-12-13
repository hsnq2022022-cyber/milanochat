// comment_activity authentication and tenant isolation, through the REAL milan-api handler.
// Deno.serve is captured and fetch is replaced by an in-memory Supabase that applies the
// eq. filters the handler sends. No network, no secrets. Token validity/expiry is decided by
// Supabase Auth in production; here the fake /auth/v1/user rejects unknown and expired tokens.
// Run: deno test -A --no-lock --node-modules-dir=none tests/milan-comment-activity-auth.test.ts
import assert from "node:assert/strict";

const SUPABASE_URL = "http://supabase.invalid";
const ANON = "anon-key-test";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // unclaimed tenant
const CLAIM_A = "a".repeat(32), CLAIM_U = "0123456789abcdef0123456789abcdef";

const users: Record<string, string> = { "jwt.owner.a": "user-a", "jwt.owner.b": "user-b", "jwt.no.tenant": "user-n" };
const tenants = [
  { id: A, user_id: "user-a", claim_token: CLAIM_A },
  { id: B, user_id: "user-b", claim_token: "b".repeat(32) },
  { id: U, user_id: null, claim_token: CLAIM_U },
];
// INTENTIONAL CHANGE (inbound_comments): the activity list is read from public.inbound_comments.
const row = (n: string, tenant_id: string, text: string) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, tenant_id, channel_account_id: `10000000-0000-4000-8000-00000000000${n}`,
  platform: "instagram", comment_id: `${n}`, post_id: "1790", from_id: "99", from_name: "x", comment_text_encrypted: text,
  commented_at: null, automation_status: "unprocessed", created_at: "2026-11-01T10:00:00Z",
});
const replies = [row("1", A, "comment-of-A"), row("2", B, "comment-of-B"), row("3", U, "comment-of-U")];
let reads: string[] = [];

globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
  const req = new Request(input as Request, init);
  const url = new URL(req.url);
  if (url.origin !== SUPABASE_URL) throw new Error("unexpected outbound host " + url.host);
  const send = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.pathname === "/auth/v1/user") {
    const id = users[(req.headers.get("authorization") ?? "").replace(/^Bearer /, "")];
    return id ? send({ id }) : send({ code: 403, error_code: "bad_jwt", msg: "invalid or expired" }, 403);
  }
  const table = url.pathname.split("/").pop()!;
  const source: Record<string, unknown>[] = table === "tenants" ? tenants : table === "inbound_comments" ? replies : [];
  if (table === "inbound_comments") reads.push(url.search);
  const data = source.filter((r) => [...url.searchParams].every(([k, v]) => !v.startsWith("eq.") || String(r[k]) === v.slice(3)));
  return send(req.headers.get("accept")?.includes("vnd.pgrst.object") ? data[0] ?? null : data);
}) as typeof fetch;

const env: Record<string, string> = { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_ANON_KEY: ANON };
const realEnvGet = Deno.env.get.bind(Deno.env);
Deno.env.get = ((k: string) => k in env ? env[k] : realEnvGet(k)) as typeof Deno.env.get;
let handler: ((r: Request) => Promise<Response>) | null = null;
const realServe = Deno.serve;
(Deno as unknown as { serve: unknown }).serve = ((h: (r: Request) => Promise<Response>) => { handler = h; return {} as never; }) as never;
await import("../supabase/functions/milan-api/index.ts");
(Deno as unknown as { serve: unknown }).serve = realServe;

async function call(o: { auth?: string; claim?: string; tenantId?: string; action?: string }) {
  reads = [];
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (o.auth !== undefined) headers.authorization = o.auth;
  if (o.claim !== undefined) headers["x-tenant-token"] = o.claim;
  const r = await handler!(new Request(`${SUPABASE_URL}/functions/v1/milan-api?action=${o.action ?? "comment_activity"}`,
    { method: "POST", headers, body: JSON.stringify({ tenantId: o.tenantId, limit: 20 }) }));
  const body = await r.json();
  return { status: r.status, body, texts: (body.items ?? []).map((i: { commentText: string }) => i.commentText) };
}
const rejected = async (o: Parameters<typeof call>[0], status: number) => {
  const r = await call(o);
  assert.equal(r.status, status, JSON.stringify(o));
  assert.equal(r.body.items, undefined);
  assert.equal(reads.length, 0, "comment table never read");
};
const bearer = (t: string) => `Bearer ${t}`;

Deno.test("1: an owner reads their own comment activity", async () => {
  for (const [jwt, tenantId, text] of [["jwt.owner.a", A, "comment-of-A"], ["jwt.owner.b", B, "comment-of-B"]]) {
    const r = await call({ auth: bearer(jwt), tenantId });
    assert.equal(r.status, 200);
    assert.deepEqual(r.texts, [text]);
  }
});

Deno.test("2: an owner never reads another tenant, whatever tenantId or claim token is sent", async () => {
  for (const [jwt, other, own] of [["jwt.owner.a", B, "comment-of-A"], ["jwt.owner.b", A, "comment-of-B"], ["jwt.owner.a", U, "comment-of-A"]]) {
    const r = await call({ auth: bearer(jwt), tenantId: other, claim: CLAIM_U });
    assert.deepEqual(r.texts, [own]);
    assert.equal(reads.length, 1);
    assert.ok(!reads[0].includes(`eq.${other}`));
  }
});

Deno.test("3 + 4: an invalid or expired JWT is 401, also with a correct claim token", async () => {
  for (const jwt of ["jwt.forged.x", "jwt.expired.a", "garbage"]) {
    await rejected({ auth: bearer(jwt), tenantId: A }, 401);
    await rejected({ auth: bearer(jwt), tenantId: U, claim: CLAIM_U }, 401);
  }
});

Deno.test("5: a valid claim token still works for an unclaimed account", async () => {
  for (const auth of [bearer(ANON), undefined, bearer("jwt.no.tenant")]) {
    const r = await call({ auth, claim: CLAIM_U, tenantId: U });
    assert.equal(r.status, 200, String(auth));
    assert.deepEqual(r.texts, ["comment-of-U"]);
  }
});

Deno.test("6: a claimed account cannot be read with its claim token", async () => {
  for (const auth of [bearer(ANON), undefined, bearer("jwt.no.tenant")]) {
    await rejected({ auth, claim: CLAIM_A, tenantId: A }, 403);
  }
});

Deno.test("7: missing or malformed authentication is rejected", async () => {
  await rejected({ tenantId: A }, 403);
  await rejected({ auth: bearer(ANON), tenantId: A }, 403);
  await rejected({ auth: bearer(ANON), tenantId: U }, 403);
  await rejected({ auth: bearer(ANON), claim: U, tenantId: U }, 403);
  await rejected({ auth: bearer("jwt.no.tenant"), tenantId: A }, 403);
  for (const auth of ["", "Bearer ", "Basic abc", "jwt.owner.a"]) await rejected({ auth, tenantId: A, claim: CLAIM_U }, 401);
});

Deno.test("other claim actions are unchanged: an owner JWT does not authorize wa_status", async () => {
  assert.equal((await call({ action: "wa_status", auth: bearer("jwt.owner.a"), tenantId: A })).status, 403);
});
