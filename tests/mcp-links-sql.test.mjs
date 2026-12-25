// 20261223100000_mcp_links against a THROWAWAY local PostgreSQL (unix socket only).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, chownSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = "/usr/lib/postgresql";
const BIN = existsSync(ROOT) ? join(ROOT, readdirSync(ROOT).sort().pop(), "bin") : null;
const asRoot = process.getuid?.() === 0;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PG")));
const run = (cmd, args, input) => spawnSync(asRoot ? "runuser" : cmd, asRoot ? ["-u", "postgres", "--", cmd, ...args] : args, { encoding: "utf8", env, input });
let dir;
const sql = (q) => run(join(BIN, "psql"), ["-h", dir, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-qtA"], q);
const ok = (q) => { const r = sql(q); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const U1 = "11111111-1111-4111-8111-111111111111", U2 = "22222222-2222-4222-8222-222222222222";
const as = (user, q) => `SET ROLE authenticated; SET test.uid='${user}'; ${q}`;

before(() => {
  if (!BIN) return;
  dir = mkdtempSync(join(tmpdir(), "mcp-pg-"));
  if (asRoot) { const id = Number(spawnSync("id", ["-u", "postgres"], { encoding: "utf8" }).stdout); chownSync(dir, id, id); }
  assert.equal(run(join(BIN, "initdb"), ["-D", join(dir, "d"), "-U", "postgres", "-A", "trust"]).status, 0);
  const s = run(join(BIN, "pg_ctl"), ["-D", join(dir, "d"), "-l", join(dir, "log"), "-o", `-k ${dir} -c listen_addresses=''`, "-w", "start"]);
  assert.equal(s.status, 0, s.stderr);
  ok(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE);
    INSERT INTO public.tenants(user_id) VALUES ('${U1}'), ('${U2}');`);
  ok(readFileSync("supabase/migrations/20261223100000_mcp_links.sql", "utf8"));
});
after(() => { if (!dir) return; run(join(BIN, "pg_ctl"), ["-D", join(dir, "d"), "-m", "immediate", "stop"]); rmSync(dir, { recursive: true, force: true }); });

test("owner creates, sees and revokes only their own link; only a hash is stored", { skip: !BIN }, () => {
  const { token } = JSON.parse(ok(as(U1, "SELECT public.mcp_link_create();")));
  assert.match(token, /^milan_mcp_[0-9a-f]{64}$/);
  assert.equal(ok(`SELECT count(*) FROM public.mcp_links WHERE token_hash LIKE '%milan%';`), "0");
  const resolve = `SET ROLE service_role; SELECT public.mcp_link_resolve(encode(sha256(convert_to('${token}','UTF8')),'hex'));`;
  assert.equal(ok(resolve), ok(`SELECT id FROM public.tenants WHERE user_id='${U1}';`));
  assert.equal(JSON.parse(ok(as(U2, "SELECT public.mcp_link_status();"))).active, false);
  ok(as(U2, "SELECT public.mcp_link_revoke();"));
  assert.equal(JSON.parse(ok(as(U1, "SELECT public.mcp_link_status();"))).active, true);
  ok(as(U1, "SELECT public.mcp_link_create();"));
  assert.equal(ok(resolve), "", "a new link replaces the old one");
  ok(as(U1, "SELECT public.mcp_link_revoke();"));
  assert.equal(ok("SELECT count(*) FROM public.mcp_links;"), "0");
});

test("no direct table access, no resolving by customers, nothing for anon; expired links fail", { skip: !BIN }, () => {
  for (const q of [as(U1, "SELECT * FROM public.mcp_links;"), as(U1, `SELECT public.mcp_link_resolve('${"a".repeat(64)}');`),
    as(U1, "SELECT public.mcp_link_tenant();"), "SET ROLE anon; SELECT public.mcp_link_create();",
    as("33333333-3333-4333-8333-333333333333", "SELECT public.mcp_link_create();")])
    assert.notEqual(sql(q).status, 0, q);
  const { token } = JSON.parse(ok(as(U1, "SELECT public.mcp_link_create();")));
  ok("UPDATE public.mcp_links SET expires_at = now() - interval '1 second';");
  assert.equal(ok(`SET ROLE service_role; SELECT public.mcp_link_resolve(encode(sha256(convert_to('${token}','UTF8')),'hex'));`), "");
});

test("rollback removes everything", { skip: !BIN }, () => {
  ok(readFileSync("supabase/rollbacks/20261223100000_mcp_links.rollback.sql", "utf8"));
  assert.equal(ok("SELECT count(*) FROM pg_proc WHERE proname LIKE 'mcp_link%';"), "0");
});
