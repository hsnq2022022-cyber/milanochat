// Per-post comment rules: overlap ranking (pure), Instagram media endpoint handler (fake Graph),
// post picker helpers. No network, no secrets.
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {pickCommentFlow, commentSpecificity, normalizeMetaComments, commentMatches, type CommentTriggerConfig} from "../supabase/functions/milan-api/commentTrigger.ts";
import {listInstagramMedia, mapMedia, graphErrorCode, MEDIA_LIMIT_MAX, CAPTION_MAX} from "../supabase/functions/milan-api/instagramMedia.ts";
import {mediaErrorText, mediaDate, pickedPostId, KEYWORD_RULES_AR} from "../src/flow/postPickerHelpers.ts";

const POST = "17900000000000009";
const cfg = (scope: "all" | "specific", match: "any" | "keyword", kw: string[] = [], post = POST): CommentTriggerConfig =>
  ({target_scope: scope, match_type: match, keywords: match === "keyword" ? kw : [], public_reply_text: "r", ...(scope === "specific" ? {specific_post_id: post} : {})});
const flow = (flowKey: string, config: CommentTriggerConfig) => ({flowKey, plan: {config}});
const c = (text = "كم السعر؟", postId = POST) => ({postId, text});

test("specificity ranks: post+keyword 3 > post+any 2 > all+keyword 1 > all+any 0", () => {
  assert.deepEqual([cfg("specific", "keyword", ["x"]), cfg("specific", "any"), cfg("all", "keyword", ["x"]), cfg("all", "any")].map(commentSpecificity), [3, 2, 1, 0]);
});
test("pickCommentFlow: each tier wins over every lower tier", () => {
  const pk = flow("pk", cfg("specific", "keyword", ["سعر"])), pa = flow("pa", cfg("specific", "any")),
    ak = flow("ak", cfg("all", "keyword", ["سعر"])), aa = flow("aa", cfg("all", "any"));
  const win = (list: typeof pk[]) => { const r = pickCommentFlow(list, c()); return r.status === "match" ? r.flow.flowKey : r.status; };
  assert.equal(win([aa, ak, pa, pk]), "pk");
  assert.equal(win([pk, pa, ak, aa].reverse()), "pk");
  assert.equal(win([aa, ak, pa]), "pa");
  assert.equal(win([aa, ak]), "ak");
  assert.equal(win([aa]), "aa");
});
test("pickCommentFlow: non-matching flows never win; other post falls back to all-posts", () => {
  const pk = flow("pk", cfg("specific", "keyword", ["سعر"])), ak = flow("ak", cfg("all", "keyword", ["سعر"]));
  assert.deepEqual(pickCommentFlow([pk, ak], c("كم السعر؟", "999")), {status: "match", flow: ak});
  assert.deepEqual(pickCommentFlow([pk, ak], c("hello")), {status: "none"});
  assert.deepEqual(pickCommentFlow([], c()), {status: "none"});
});
test("pickCommentFlow: tie at the top rank is ambiguous; lower-rank tie is irrelevant", () => {
  const a = flow("a", cfg("specific", "keyword", ["سعر"])), b = flow("b", cfg("specific", "keyword", ["السعر"]));
  assert.deepEqual(pickCommentFlow([a, b], c()), {status: "ambiguous"});
  const l1 = flow("l1", cfg("all", "any")), l2 = flow("l2", cfg("all", "any"));
  assert.deepEqual(pickCommentFlow([l1, l2], c()), {status: "ambiguous"});
  assert.deepEqual(pickCommentFlow([l1, l2, a], c()), {status: "match", flow: a});
  // the same flow listed twice is not a tie
  assert.deepEqual(pickCommentFlow([a, a], c()), {status: "match", flow: a});
});
test("regression: a single flow behaves exactly like commentMatches", () => {
  for (const config of [cfg("all", "any"), cfg("all", "keyword", ["سعر"]), cfg("specific", "any"), cfg("specific", "keyword", ["سعر"])])
    for (const cm of [c(), c("hello"), c("كم السعر؟", "1")]) {
      const r = pickCommentFlow([flow("only", config)], cm);
      assert.equal(r.status === "match", commentMatches(config, cm));
    }
});

test("id format: IG webhook media.id (digits, no underscore) is what the trigger compares; Graph ids are digit strings", () => {
  const body = {object: "instagram", entry: [{id: "178", changes: [{field: "comments", value: {id: "1801", text: "x", from: {id: "9"}, media: {id: POST}}}]}]};
  const [n] = normalizeMetaComments(body);
  assert.equal(n.postId, POST);
  const items = mapMedia([{id: POST}], 5);
  assert.equal(items[0].id, n.postId);
  assert.equal(commentMatches(cfg("specific", "any", [], items[0].id), n), true);
  // a Facebook-style compound id from Graph is dropped (not an Instagram media id)
  assert.deepEqual(mapMedia([{id: "123_456"}, {id: "abc"}, {id: 5}], 5), []);
});

// ---- media endpoint (fake db + fake Graph) ----
const TA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", TB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACC_A = "11111111-1111-4111-8111-111111111111", ACC_B = "22222222-2222-4222-8222-222222222222";
type Row = Record<string, unknown>;
function fakeDb(rows: Row[]) {
  const seen: Array<Record<string, unknown>> = [];
  return {seen, db: {from: (table: string) => {
    const f: Record<string, unknown> = {table};
    seen.push(f);
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "or"]) chain[m] = (...a: unknown[]) => { f[m + ":" + a[0]] = a[1]; return chain; };
    chain.limit = async () => ({error: null, data: rows.filter(r =>
      (f["eq:tenant_id"] === undefined || r.tenant_id === f["eq:tenant_id"]) &&
      (f["eq:platform"] === undefined || r.platform === f["eq:platform"]) &&
      (f["eq:id"] === undefined || r.id === f["eq:id"]) && r.status !== "disconnected")});
    return chain;
  }}};
}
const SECRET = "IGAAsecret-token-123";
const accounts = (): Row[] => [
  {id: ACC_A, tenant_id: TA, platform: "instagram", external_id: "178", status: "active", access_token_encrypted: "enc:A"},
  {id: ACC_B, tenant_id: TB, platform: "instagram", external_id: "179", status: "active", access_token_encrypted: "enc:B"},
];
const decryptToken = async (s: string) => { if (s === "enc:bad") throw new Error("x"); return s === "enc:A" ? SECRET : s === "enc:FB" ? "EAAB-fb-token" : "IGAAother"; };
const graphOk = (data: unknown[]) => new Response(JSON.stringify({data}), {status: 200});
function setup(rows: Row[], respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{url: string; init: RequestInit}> = [];
  const d = fakeDb(rows);
  return {calls, d, deps: {db: d.db, decryptToken, fetch: async (url: string, init: RequestInit) => { calls.push({url, init}); return respond(url, init); }}};
}
const sample = [{id: POST, caption: "  سطر\n\nثاني  ", media_type: "IMAGE", permalink: "https://www.instagram.com/p/abc/", media_url: "https://scontent.cdninstagram.com/x.jpg", timestamp: "2026-12-01T10:00:00+0000"},
  {id: "17900000000000010", media_type: "VIDEO", thumbnail_url: "https://scontent.cdninstagram.com/t.jpg", media_url: "https://scontent.cdninstagram.com/v.mp4", timestamp: "2026-11-30T10:00:00+0000"}];

test("media: happy path, token only in the Authorization header, never in the URL or output", async () => {
  const s = setup(accounts(), () => graphOk(sample));
  const r = await listInstagramMedia(s.deps, TA, {limit: 5});
  assert.equal(r.ok, true);
  assert.equal(s.calls.length, 1);
  const u = new URL(s.calls[0].url);
  assert.equal(u.origin + u.pathname, "https://graph.instagram.com/v21.0/me/media");
  assert.equal(u.searchParams.get("limit"), "5");
  assert.equal(u.searchParams.get("fields"), "id,caption,media_type,permalink,thumbnail_url,media_url,timestamp");
  assert.equal((s.calls[0].init.headers as Record<string, string>).authorization, `Bearer ${SECRET}`);
  assert.ok(!s.calls[0].url.includes(SECRET) && !s.calls[0].url.includes("access_token"));
  assert.ok(!JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes("enc:A"));
  if (r.ok) {
    assert.equal(r.items[0].caption, "سطر ثاني");
    assert.equal(r.items[0].thumbnailUrl, "https://scontent.cdninstagram.com/x.jpg");
    assert.equal(r.items[1].thumbnailUrl, "https://scontent.cdninstagram.com/t.jpg");
    assert.deepEqual(Object.keys(r.items[0]).sort(), ["caption", "id", "mediaType", "permalink", "thumbnailUrl", "timestamp"]);
  }
});
test("media: limit bound (default 12, 1..25, integers only)", async () => {
  const s = setup(accounts(), () => graphOk([]));
  await listInstagramMedia(s.deps, TA, {});
  assert.equal(new URL(s.calls[0].url).searchParams.get("limit"), "12");
  await listInstagramMedia(s.deps, TA, {limit: MEDIA_LIMIT_MAX});
  assert.equal(new URL(s.calls[1].url).searchParams.get("limit"), "25");
  for (const bad of [0, 26, -1, 1.5, "5", NaN, 1e9]) {
    const r = await listInstagramMedia(s.deps, TA, {limit: bad});
    assert.deepEqual([r.ok, !r.ok && r.error, !r.ok && r.status], [false, "invalid_limit", 400], String(bad));
  }
  assert.equal(s.calls.length, 2, "no Graph call for an invalid limit");
  assert.equal(mapMedia(Array.from({length: 40}, (_, i) => ({id: String(i + 1)})), 25).length, 25);
});
test("media: tenant isolation - the account comes only from the derived tenant; a posted foreign account id yields none", async () => {
  const s = setup(accounts(), () => graphOk([]));
  const r = await listInstagramMedia(s.deps, TA, {accountId: ACC_B});
  assert.deepEqual([r.ok, !r.ok && r.error, !r.ok && r.status], [false, "no_account", 404]);
  assert.equal(s.calls.length, 0, "no token decrypted / Graph call for another tenant's account");
  assert.equal(s.d.seen[0]["eq:tenant_id"], TA);
  const own = await listInstagramMedia(s.deps, TA, {accountId: ACC_A});
  assert.equal(own.ok, true);
  const b = await listInstagramMedia(s.deps, TB, {});
  assert.equal(b.ok, true);
  assert.equal((s.calls[1].init.headers as Record<string, string>).authorization, "Bearer IGAAother");
  const none = await listInstagramMedia(s.deps, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", {});
  assert.equal(!none.ok && none.error, "no_account");
  for (const bad of ["", "not-a-uuid", undefined, null]) assert.equal(!(await listInstagramMedia(s.deps, bad as never, {})).ok, true);
  assert.equal(!(await listInstagramMedia(s.deps, TA, {accountId: "x"})).ok && true, true);
});
test("media: two Instagram accounts without accountId -> account_ambiguous; disconnected ignored; reauth/no token never call Graph", async () => {
  const two = [...accounts(), {id: ACC_B, tenant_id: TA, platform: "instagram", external_id: "5", status: "active", access_token_encrypted: "enc:B"}];
  const s = setup(two, () => graphOk([]));
  assert.equal((await listInstagramMedia(s.deps, TA, {}) as {error: string}).error, "account_ambiguous");
  const s2 = setup([{...accounts()[0], status: "needs_reauth"}], () => graphOk([]));
  assert.equal((await listInstagramMedia(s2.deps, TA, {}) as {error: string}).error, "needs_reauth");
  const s3 = setup([{...accounts()[0], access_token_encrypted: "enc:bad"}], () => graphOk([]));
  assert.equal((await listInstagramMedia(s3.deps, TA, {}) as {error: string}).error, "needs_reauth");
  const s4 = setup([{...accounts()[0], status: "disconnected"}], () => graphOk([]));
  assert.equal((await listInstagramMedia(s4.deps, TA, {}) as {error: string}).error, "no_account");
  assert.equal(s2.calls.length + s3.calls.length + s4.calls.length, 0);
});
test("media: Graph errors map to safe codes with fixed Arabic text; nothing from the provider body is echoed or logged", async () => {
  const logs: unknown[][] = [];
  const w = console.warn; console.warn = (...a: unknown[]) => { logs.push(a); };
  try {
    const cases: Array<[number, unknown, string, number]> = [
      [400, {error: {code: 190, message: `bad token ${SECRET}`}}, "needs_reauth", 409],
      [401, {}, "needs_reauth", 409], [403, {}, "needs_reauth", 409],
      [429, {}, "rate_limited", 429], [400, {error: {code: 4}}, "rate_limited", 429],
      [500, {error: {message: SECRET}}, "graph_error", 502], [400, {error: {code: 100}}, "graph_error", 502],
    ];
    for (const [status, body, error, http] of cases) {
      const s = setup(accounts(), () => new Response(JSON.stringify(body), {status}));
      const r = await listInstagramMedia(s.deps, TA, {});
      assert.deepEqual([r.ok, !r.ok && r.error, !r.ok && r.status], [false, error, http]);
      assert.ok(!JSON.stringify(r).includes(SECRET));
      assert.match((r as {message: string}).message, /[؀-ۿ]/);
    }
    const net = setup(accounts(), () => { throw new Error(`fetch failed ${SECRET} https://graph.instagram.com/x`); });
    const r = await listInstagramMedia(net.deps, TA, {});
    assert.equal(!r.ok && r.error, "graph_error");
    const nonJson = setup(accounts(), () => new Response("<html>", {status: 200}));
    assert.equal((await listInstagramMedia(nonJson.deps, TA, {}) as {error: string}).error, "graph_error");
  } finally { console.warn = w; }
  assert.ok(!JSON.stringify(logs).includes(SECRET));
  assert.ok(!JSON.stringify(logs).includes("://"));
  assert.equal(graphErrorCode(200, undefined), "graph_error");
});
test("media: Facebook-Login token uses the IG-id endpoint, still header-only; hostile Graph fields are dropped", async () => {
  const s = setup([{...accounts()[0], access_token_encrypted: "enc:FB"}], () => graphOk([{id: POST, caption: "x".repeat(500), media_type: "IMAGE",
    permalink: "javascript:alert(1)", media_url: "http://evil.example/x.jpg", timestamp: "nonsense"}]));
  const r = await listInstagramMedia(s.deps, TA, {});
  assert.equal(new URL(s.calls[0].url).origin + new URL(s.calls[0].url).pathname, "https://graph.facebook.com/v21.0/178/media");
  assert.equal((s.calls[0].init.headers as Record<string, string>).authorization, "Bearer EAAB-fb-token");
  assert.ok(!s.calls[0].url.includes("EAAB"));
  if (r.ok) assert.deepEqual([r.items[0].caption.length, r.items[0].permalink, r.items[0].thumbnailUrl, r.items[0].timestamp], [CAPTION_MAX, null, null, null]);
  else assert.fail("expected ok");
});

test("index.ts wiring: instagram_media is a claim action with the JWT tenant derivation, rate gate, strict decrypt, no token logging", () => {
  const src = readFileSync(new URL("../supabase/functions/milan-api/index.ts", import.meta.url), "utf8");
  assert.match(src, /"comment_activity",\s*"instagram_media",\s*\];/);
  assert.match(src, /action === "comment_activity" \|\| action === "instagram_media"\s*\?\s*await commentActivityTenant/);
  const i = src.indexOf('case "instagram_media"');
  const block = src.slice(i, i + 900);
  assert.match(block, /instagramMediaRules/);
  assert.match(block, /decryptToken: decryptAccessTokenStrict/);
  assert.match(block, /String\(tenant\.id\)/);
  assert.ok(!/body\.tenantId|console\./.test(block));
});

test("post picker helpers: safe Arabic errors, id guard, date, exact keyword semantics text", () => {
  assert.match(mediaErrorText("needs_reauth"), /أعد ربط/);
  assert.equal(mediaErrorText("<script>"), mediaErrorText(undefined));
  assert.equal(mediaErrorText("constructor"), mediaErrorText(undefined));
  assert.equal(pickedPostId(POST), POST);
  assert.equal(pickedPostId("123_456"), null);
  assert.equal(pickedPostId(5), null);
  assert.equal(mediaDate("2026-12-01T10:00:00+0000"), "2026-12-01");
  assert.equal(mediaDate("zzz"), "");
  assert.equal(KEYWORD_RULES_AR.length, 4);
  // The documented claims are true of the implementation.
  const m = (kw: string, text: string) => commentMatches(cfg("all", "keyword", [kw]), c(text));
  assert.equal(m("price", "PRICE?"), true);       // case-insensitive
  assert.equal(m("سعر", "كم السعر؟"), true);       // substring, not whole word
  assert.equal(m("اسعار", "أسعاركم"), true);       // alef folding
  assert.equal(m("سعر", "اسعار"), false);          // no stemming
});
